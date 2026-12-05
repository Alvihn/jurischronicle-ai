"""
Case Service.
A case holds attorney-entered metadata, any number of uploaded documents, the working
chronology (edited by attorneys), and a SHA-256 hash-chained audit trail. All state lives in
the encrypted store (backend/store.py) and expires with the 7-day retention window.
"""

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from backend.agents.guardrails import DeterministicGuardrailsEngine
from backend.agents.schemas import MedicalRecordEvent
from backend.pipeline import (count_pages, load_encrypted_upload, run_pipeline, save_encrypted_upload,
                              upload_path, upload_root)
from backend.tenant_settings import llm_for_tenant
from backend.security import GENESIS_HASH, Principal, audit_entry_hash, sha256_hex, verify_audit_chain
from backend.store import get_store
from backend.workers.purge_worker import AutomatedDataPurgeEngine

logger = logging.getLogger("cases")

RETENTION = AutomatedDataPurgeEngine.RETENTION_WINDOW
CERTIFICATE_TTL_SECONDS = 365 * 24 * 3600
SYSTEM_ACTOR = "JurisChronicle Pipeline"


class NotFound(Exception):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _parse(iso: str) -> datetime:
    return datetime.fromisoformat(iso.replace("Z", "+00:00"))


def _ttl(record: Dict[str, Any]) -> int:
    return max(1, int((_parse(record["expires_at"]) - _now()).total_seconds()))


def _case_key(case_id: str) -> str:
    return f"case:{case_id}"


def _doc_key(doc_id: str) -> str:
    return f"doc:{doc_id}"


def _index_key(tenant_id: str) -> str:
    return f"tenant:{tenant_id}:cases"


def _certs_key(tenant_id: str) -> str:
    return f"certs:{tenant_id}"


# --- Audit trail --------------------------------------------------------------

def _append_audit(case: Dict[str, Any], actor: str, action_type: str, target_entity_id: str,
                  target_description: str, summary: str, details: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Appends a hash-chained entry. Detail values are stored as strings so both runtimes hash identical bytes."""
    trail = case.setdefault("audit", [])
    previous_hash = trail[-1]["integrityHash"].split(":", 1)[1] if trail else GENESIS_HASH
    entry = {
        "auditId": f"AUD-{uuid.uuid4().hex[:12].upper()}",
        "timestamp": _iso(_now()),
        "actionType": action_type,
        "actor": actor,
        "targetEntityId": target_entity_id,
        "targetDescription": target_description,
        "summary": summary,
        "details": {k: ("" if v is None else str(v)) for k, v in (details or {}).items()
                    if k in ("fieldName", "previousValue", "newValue", "legalRationale")},
        "previousHash": previous_hash,
    }
    entry["integrityHash"] = audit_entry_hash(entry, previous_hash)
    trail.append(entry)
    return entry


# --- Cases --------------------------------------------------------------------

def create_case(principal: Principal, meta: Dict[str, Any]) -> Dict[str, Any]:
    store = get_store()
    created = _now()
    case = {
        "case_id": f"case_{uuid.uuid4().hex[:12]}",
        "tenant_id": principal.tenant_id,
        "created_at": _iso(created),
        "expires_at": _iso(created + RETENTION),
        "meta": meta,
        "document_ids": [],
        "page_count": 0,
        "events": [],
        "audit": [],
    }
    _append_audit(case, principal.actor, "CASE_CREATED", case["case_id"], meta.get("caseCaption", ""),
                  f"Opened matter {meta.get('caseCaption', '')} ({meta.get('courtDocket') or 'no docket'}).",
                  {"fieldName": "CaseStatus", "previousValue": "None", "newValue": "Open"})
    store.put(_case_key(case["case_id"]), case, _ttl(case))
    store.set_add(_index_key(principal.tenant_id), case["case_id"], int(RETENTION.total_seconds()))
    return case


def load_case(principal: Principal, case_id: str) -> Dict[str, Any]:
    case = get_store().get(_case_key(case_id))
    if not case or case["tenant_id"] != principal.tenant_id:
        raise NotFound(case_id)
    return case


def list_cases(principal: Principal) -> List[Dict[str, Any]]:
    store = get_store()
    summaries = []
    for case_id in store.set_members(_index_key(principal.tenant_id)):
        case = store.get(_case_key(case_id))
        if not case:
            store.set_remove(_index_key(principal.tenant_id), case_id)  # expired
            continue
        docs = [store.get(_doc_key(d)) for d in case["document_ids"]]
        summaries.append({
            "id": case["case_id"],
            "caseCaption": case["meta"].get("caseCaption", ""),
            "createdAt": case["created_at"],
            "expiresAt": case["expires_at"],
            "documentCount": len(case["document_ids"]),
            "processingCount": sum(1 for d in docs if d and d["status"] in ("QUEUED", "PROCESSING")),
            "eventCount": len(case["events"]),
        })
    return sorted(summaries, key=lambda c: c["createdAt"], reverse=True)


def _doc_view(doc: Dict[str, Any], include_pages: bool = False) -> Dict[str, Any]:
    view = {
        "docId": doc["doc_id"], "fileName": doc["file_name"], "status": doc["status"],
        "progressPercent": doc["progress"], "currentStage": doc["stage"], "error": doc.get("error"),
        "pageOffset": doc["page_offset"], "pageCount": doc["page_count"], "sizeBytes": doc["size_bytes"],
        "sha256": doc["sha256"], "createdAt": doc["created_at"], "expiresAt": doc["expires_at"],
        "shreddedAt": doc.get("shredded_at"), "stats": doc.get("stats"), "warnings": doc.get("warnings", []),
        "extractionEngine": doc.get("extraction_engine"),
        "sourceFormat": doc.get("source_format", "pdf"), "originalSha256": doc.get("original_sha256"),
    }
    if include_pages:
        view["pages"] = doc.get("pages", [])
    return view


def case_view(principal: Principal, case_id: str) -> Dict[str, Any]:
    store = get_store()
    case = load_case(principal, case_id)
    docs = [d for d in (store.get(_doc_key(doc_id)) for doc_id in case["document_ids"]) if d]
    pages = sorted((p for d in docs for p in d.get("pages", [])), key=lambda p: p["page_number"])

    events = [MedicalRecordEvent(**e) for e in case["events"]]
    meta = case["meta"]
    claimed = meta.get("claimedSpecialsTotal")
    server_audit = DeterministicGuardrailsEngine.audit_chronology_and_billing(
        events=events,
        claimed_ledger_total=claimed if claimed is not None else sum(e.billed_amount for e in events),
        date_of_loss_str=meta.get("dateOfLoss", ""),
    )
    return {
        "id": case["case_id"],
        "createdAt": case["created_at"],
        "expiresAt": case["expires_at"],
        "meta": meta,
        "events": case["events"],
        "pages": pages,
        "documents": [_doc_view(d) for d in docs],
        "auditTrail": case["audit"],
        "auditVerification": verify_audit_chain(case["audit"]),
        "serverAudit": server_audit.model_dump(mode="json"),
    }


def update_case(principal: Principal, case_id: str, events: Optional[List[MedicalRecordEvent]],
                meta_updates: Optional[Dict[str, Any]], audit: Dict[str, Any]) -> None:
    """Replaces the working chronology and/or metadata. Every change must carry an audit entry."""
    store = get_store()
    with store.lock(_case_key(case_id)):
        case = load_case(principal, case_id)
        if events is not None:
            case["events"] = [e.model_dump(mode="json") for e in events]
        if meta_updates:
            case["meta"].update(meta_updates)
        _append_audit(case, principal.actor, audit["actionType"], audit.get("targetEntityId", ""),
                      audit.get("targetDescription", ""), audit["summary"], audit.get("details"))
        store.put(_case_key(case_id), case, _ttl(case))


def append_audit(principal: Principal, case_id: str, audit: Dict[str, Any]) -> Dict[str, Any]:
    store = get_store()
    with store.lock(_case_key(case_id)):
        case = load_case(principal, case_id)
        entry = _append_audit(case, principal.actor, audit["actionType"], audit.get("targetEntityId", ""),
                              audit.get("targetDescription", ""), audit["summary"], audit.get("details"))
        store.put(_case_key(case_id), case, _ttl(case))
    return entry


# --- Documents ----------------------------------------------------------------

def add_document(principal: Principal, case_id: str, file_name: str, pdf_bytes: bytes,
                 original: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """`original` describes an uploaded image that was converted to `pdf_bytes` ({"format", "bytes"})."""
    store = get_store()
    original_sha256 = sha256_hex(original["bytes"]) if original else None
    page_count = count_pages(pdf_bytes)  # raises on malformed PDFs before anything is stored
    doc_id = f"doc_{uuid.uuid4().hex[:12]}"
    with store.lock(_case_key(case_id)):
        case = load_case(principal, case_id)
        doc = {
            "doc_id": doc_id, "case_id": case_id, "tenant_id": principal.tenant_id,
            "file_name": file_name, "size_bytes": len(pdf_bytes), "sha256": sha256_hex(pdf_bytes),
            "page_offset": case["page_count"], "page_count": page_count,
            "status": "QUEUED", "progress": 0, "stage": "Queued", "error": None,
            "created_at": _iso(_now()), "expires_at": case["expires_at"],
            "source_format": original["format"] if original else "pdf",
            "original_sha256": original_sha256,
        }
        save_encrypted_upload(principal.tenant_id, doc_id, pdf_bytes)
        case["document_ids"].append(doc_id)
        case["page_count"] += page_count
        # Chain of custody records the hash of what the user actually uploaded
        summary = (f"Uploaded image {file_name} (original SHA-256 {original_sha256}), converted to a "
                   f"{page_count}-page PDF (SHA-256 {doc['sha256']}) for local OCR."
                   if original else f"Uploaded {file_name} ({page_count} pages, SHA-256 {doc['sha256']}).")
        _append_audit(case, principal.actor, "DOCUMENT_UPLOADED", doc_id, file_name, summary,
                      {"fieldName": "SourceDocument", "previousValue": "None",
                       "newValue": original_sha256 or doc["sha256"]})
        store.put(_doc_key(doc_id), doc, _ttl(case))
        store.put(_case_key(case_id), case, _ttl(case))
    return _doc_view(doc)


def document_status(principal: Principal, case_id: str, doc_id: str) -> Dict[str, Any]:
    doc = get_store().get(_doc_key(doc_id))
    if not doc or doc["tenant_id"] != principal.tenant_id or doc["case_id"] != case_id:
        raise NotFound(doc_id)
    return _doc_view(doc)


def process_document(doc_id: str) -> None:
    """Runs the pipeline for one uploaded document and merges its events into the case."""
    store = get_store()
    doc = store.get(_doc_key(doc_id))
    if not doc:
        logger.warning("Document %s expired before processing", doc_id)
        return
    case = store.get(_case_key(doc["case_id"]))
    if not case:
        return

    def progress(pct: int, stage: str) -> None:
        doc.update(status="PROCESSING", progress=pct, stage=stage)
        store.put(_doc_key(doc_id), doc, _ttl(doc))

    try:
        progress(1, "Decrypting upload")
        pdf_bytes = load_encrypted_upload(doc["tenant_id"], doc_id)
        meta = case["meta"]
        llm = llm_for_tenant(doc["tenant_id"])  # tenant's own key, or the server default
        result = run_pipeline(
            pdf_bytes=pdf_bytes,
            document_name=doc["file_name"],
            known_names=[n for n in [meta.get("plaintiff", {}).get("name")] if n],
            enable_pii_redaction=meta.get("enablePiiRedaction", True),
            page_offset=doc["page_offset"],
            progress=progress,
            llm=llm,
            use_default_llm=False,
        )
    except Exception as exc:
        # Exception text can contain document content, so only the type reaches the client
        logger.exception("Processing failed for %s", doc_id)
        doc.update(status="FAILED", stage="Failed", error=f"Processing failed ({exc.__class__.__name__}).")
        store.put(_doc_key(doc_id), doc, _ttl(doc))
        return

    doc.update(status="COMPLETED", progress=100, stage="Completed", pages=result["pages"],
               stats=result["stats"], warnings=result["warnings"], extraction_engine=result["extraction_engine"])
    with store.lock(_case_key(doc["case_id"])):
        case = store.get(_case_key(doc["case_id"]))
        if not case:
            return
        case["events"].extend(result["events"])
        stats = result["stats"]
        _append_audit(case, SYSTEM_ACTOR, "INITIAL_OCR_INGESTION", doc_id, doc["file_name"],
                      f"Processed {doc['file_name']}: {stats['total_pages']} pages ({stats['ocr_pages']} via local OCR), "
                      f"{len(result['events'])} events extracted by {result['extraction_engine']}, "
                      f"{stats['pii_redactions']} PII redactions.",
                      {"fieldName": "ExtractionStatus", "previousValue": "Raw PDF", "newValue": f"{len(result['events'])} events",
                       "legalRationale": f"Source document SHA-256 {doc['sha256']}"})
        store.put(_doc_key(doc_id), doc, _ttl(doc))
        store.put(_case_key(doc["case_id"]), case, _ttl(case))


# --- Destruction & retention --------------------------------------------------

def _store_certificates(tenant_id: str, certificates: List[Dict[str, Any]]) -> None:
    if not certificates:
        return
    store = get_store()
    with store.lock(_certs_key(tenant_id)):
        existing = store.get(_certs_key(tenant_id)) or []
        store.put(_certs_key(tenant_id), existing + certificates, CERTIFICATE_TTL_SECONDS)


def _shred(tenant_id: str, doc: Dict[str, Any], authorized_by: str) -> Optional[Dict[str, Any]]:
    path = upload_path(tenant_id, doc["doc_id"])
    if not path.exists():
        return None
    cycle = AutomatedDataPurgeEngine.execute_purge_cycle(tenant_id, [{
        "id": doc["doc_id"], "created_at": doc["created_at"].replace("Z", "").split("+")[0],
        "file_path": str(path), "type": "raw_upload_pdf", "sha256": doc["sha256"],
        "force": True, "authorized_by": authorized_by,
    }], _now().replace(tzinfo=None))
    cert = cycle["certificates"][0]
    cert["resource_name"] = doc["file_name"]
    cert["case_id"] = doc["case_id"]
    return cert


def shred_document(principal: Principal, case_id: str, doc_id: str) -> Dict[str, Any]:
    """Destroys the raw upload now. Extracted pages and events stay in the case."""
    store = get_store()
    with store.lock(_case_key(case_id)):
        case = load_case(principal, case_id)
        doc = store.get(_doc_key(doc_id))
        if not doc or doc["case_id"] != case_id:
            raise NotFound(doc_id)
        cert = _shred(principal.tenant_id, doc, f"Manual shred by {principal.actor}")
        if cert is None:
            raise NotFound(f"{doc_id} upload already destroyed")
        doc["shredded_at"] = cert["purged_at"]
        _append_audit(case, principal.actor, "DOCUMENT_SHREDDED", doc_id, doc["file_name"],
                      f"Destroyed raw upload {doc['file_name']} ({cert['certificate_id']}).",
                      {"fieldName": "SourceDocument", "previousValue": doc["sha256"], "newValue": "Destroyed"})
        store.put(_doc_key(doc_id), doc, _ttl(doc))
        store.put(_case_key(case_id), case, _ttl(case))
    _store_certificates(principal.tenant_id, [cert])
    return cert


def delete_case(principal: Principal, case_id: str) -> List[Dict[str, Any]]:
    """Destroys every upload and all stored case state, returning certificates of destruction."""
    store = get_store()
    with store.lock(_case_key(case_id)):
        case = load_case(principal, case_id)
        certificates = []
        for doc_id in case["document_ids"]:
            doc = store.get(_doc_key(doc_id))
            if doc:
                cert = _shred(principal.tenant_id, doc, f"Case deletion by {principal.actor}")
                if cert:
                    certificates.append(cert)
                store.delete(_doc_key(doc_id))
        case_hash = sha256_hex(repr(case).encode())
        certificates.append({
            "certificate_id": f"CERT-PURGE-{case_hash[:16].upper()}",
            "tenant_id": principal.tenant_id, "target_resource_id": case_id, "case_id": case_id,
            "resource_type": "case_record", "resource_name": case["meta"].get("caseCaption", case_id),
            "created_at": case["created_at"], "purged_at": _iso(_now()),
            "ttl_hours": round((_now() - _parse(case["created_at"])).total_seconds() / 3600, 2),
            "cryptographic_shred_method": "Encrypted store record deleted",
            "shredded_file_size_bytes": 0, "final_sha256_verification": case_hash,
            "authorized_by": f"Case deletion by {principal.actor}",
        })
        store.delete(_case_key(case_id))
        store.set_remove(_index_key(principal.tenant_id), case_id)
    _store_certificates(principal.tenant_id, certificates)
    return certificates


def retention_overview(principal: Principal) -> Dict[str, Any]:
    store = get_store()
    artifacts = []
    for summary in list_cases(principal):
        case = store.get(_case_key(summary["id"]))
        for doc_id in case["document_ids"]:
            doc = store.get(_doc_key(doc_id))
            if doc and upload_path(principal.tenant_id, doc_id).exists():
                artifacts.append({"id": doc_id, "caseId": case["case_id"], "name": doc["file_name"],
                                  "type": "raw_pdf", "createdAt": doc["created_at"], "expiresAt": doc["expires_at"],
                                  "sizeBytes": doc["size_bytes"], "tenantId": principal.tenant_id})
        artifacts.append({"id": case["case_id"], "caseId": case["case_id"],
                          "name": f"{case['meta'].get('caseCaption', '')} (chronology & audit trail)",
                          "type": "chronology_json", "createdAt": case["created_at"], "expiresAt": case["expires_at"],
                          "sizeBytes": len(repr(case)), "tenantId": principal.tenant_id})
    return {"artifacts": artifacts, "certificates": store.get(_certs_key(principal.tenant_id)) or []}


def purge_expired_uploads(tenant_id: Optional[str] = None, as_of: Optional[datetime] = None) -> Dict[str, Any]:
    """
    Applies the retention window to encrypted uploads on disk (file mtime = upload time).
    Store records expire on their own TTL; this removes the files they pointed to.
    """
    now = as_of or _now()
    if now.tzinfo:  # naive timestamps are taken as UTC
        now = now.astimezone(timezone.utc).replace(tzinfo=None)
    root = upload_root()
    tenant_dirs = [upload_path(tenant_id, "x").parent] if tenant_id else [p for p in root.glob("*") if p.is_dir()]

    results = {"purged_count": 0, "retained_count": 0, "certificates": []}
    for tenant_dir in tenant_dirs:
        if not tenant_dir.is_dir():
            continue
        records = []
        for path in tenant_dir.glob("*.pdf.enc"):
            stat = path.stat()
            created = datetime.fromtimestamp(stat.st_mtime, timezone.utc).replace(tzinfo=None)
            records.append({"id": path.name.removesuffix(".pdf.enc"), "created_at": created.isoformat(),
                            "file_path": str(path), "type": "raw_upload_pdf", "size_bytes": stat.st_size})
        cycle = AutomatedDataPurgeEngine.execute_purge_cycle(tenant_dir.name, records, now)
        _store_certificates(tenant_dir.name, cycle["certificates"])
        results["purged_count"] += cycle["purged_count"]
        results["retained_count"] += cycle["retained_count"]
        results["certificates"].extend(cycle["certificates"])
    return results
