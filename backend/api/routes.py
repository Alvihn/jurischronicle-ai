"""
FastAPI Endpoints for Cases, Secure Ingestion, Extraction Polling, Audit, and Legal Export.
Every route requires an API key; the tenant and acting user come from the key, never from the client.
"""

from fastapi import APIRouter, Depends, UploadFile, File, HTTPException, BackgroundTasks, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import BaseModel, Field
from typing import Optional, Dict, Any, List
from datetime import datetime
import os
import re

from backend import cases, firm_profile, tenant_settings
from backend.agents.schemas import (
    ChronologySummary,
    DemandLetterSpec,
    GuardrailAuditReport,
    MedicalRecordEvent
)
from backend.agents.guardrails import DeterministicGuardrailsEngine
from backend.agents.demand_agent import DemandLetterDraftingAgent
from backend.export.docx_builder import LegalDocxBuilder
from backend.ingestion.image_converter import IMAGE_EXTENSIONS, ImageConversionError, image_to_pdf, sniff_kind
from backend.security import Principal, authenticate

router = APIRouter(prefix="/api/v1", dependencies=[Depends(authenticate)])

MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_MB", "100")) * 1024 * 1024
UPLOAD_READ_CHUNK = 1024 * 1024


def pipeline_mode() -> str:
    """'inline' runs jobs in the API process; 'celery' dispatches to a Redis-backed worker."""
    return os.getenv("PIPELINE_MODE", "inline").strip().lower()


def _not_found(exc: cases.NotFound) -> HTTPException:
    return HTTPException(status_code=404, detail="Not found or expired under the 7-day retention window.")


# --- Request models -----------------------------------------------------------

class Plaintiff(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    dob: str = ""
    age: Optional[int] = None
    occupation: str = ""


class Defendant(BaseModel):
    name: str = Field(..., min_length=1, max_length=300)
    carrier: str = ""
    claimNumber: str = ""
    policyLimit: Optional[float] = Field(None, ge=0)


class CaseCreate(BaseModel):
    caseCaption: str = Field(..., min_length=1, max_length=300)
    courtDocket: str = ""
    plaintiff: Plaintiff
    defendant: Defendant
    dateOfLoss: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    claimedSpecialsTotal: Optional[float] = Field(None, ge=0)
    liabilitySummary: str = ""
    narrativeSummary: str = ""
    enablePiiRedaction: bool = True


class AuditPayload(BaseModel):
    actionType: str = Field(..., pattern=r"^[A-Z_]{3,40}$")
    targetEntityId: str = Field("", max_length=200)
    targetDescription: str = Field("", max_length=500)
    summary: str = Field(..., min_length=1, max_length=2000)
    details: Optional[Dict[str, Optional[Any]]] = None


class LLMSettingsPayload(BaseModel):
    provider: str = Field(..., max_length=20)
    apiKey: Optional[str] = Field(None, max_length=500)  # omitted = keep the stored key
    model: str = Field("", max_length=200)
    baseUrl: str = Field("", max_length=500)


class FirmAttorney(BaseModel):
    id: str = Field(..., pattern=r"^[A-Za-z0-9_-]{1,40}$")
    name: str = Field(..., min_length=1, max_length=200)
    title: str = Field("", max_length=200)
    barNumber: str = Field("", max_length=100)
    email: str = Field("", max_length=200)


class FirmProfilePayload(BaseModel):
    firmName: str = Field("", max_length=300)
    tagline: str = Field("", max_length=300)
    address: str = Field("", max_length=1000)
    phone: str = Field("", max_length=60)
    email: str = Field("", max_length=200)
    website: str = Field("", max_length=300)
    attorneys: List[FirmAttorney] = Field(default_factory=list, max_length=50)
    defaultAttorneyId: Optional[str] = Field(None, max_length=40)
    signatureRole: str = Field("", max_length=200)
    defaultEnclosures: str = Field("", max_length=1000)


class CaseUpdate(BaseModel):
    events: Optional[List[MedicalRecordEvent]] = None
    claimedSpecialsTotal: Optional[float] = Field(None, ge=0)
    audit: AuditPayload


# --- Identity -----------------------------------------------------------------

@router.get("/me")
async def whoami(principal: Principal = Depends(authenticate)):
    return {"tenantId": principal.tenant_id, "actor": principal.actor, "pipelineMode": pipeline_mode()}


# --- Tenant AI provider settings (bring your own key) ---------------------------

@router.get("/settings/llm")
async def get_llm_settings(principal: Principal = Depends(authenticate)):
    return tenant_settings.public_view(principal.tenant_id)


@router.put("/settings/llm")
async def put_llm_settings(payload: LLMSettingsPayload, principal: Principal = Depends(authenticate)):
    try:
        return tenant_settings.save_tenant_llm_settings(
            principal.tenant_id, principal.actor, payload.provider, payload.apiKey, payload.model, payload.baseUrl)
    except tenant_settings.SettingsError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/settings/llm")
async def delete_llm_settings(principal: Principal = Depends(authenticate)):
    return tenant_settings.clear_tenant_llm_settings(principal.tenant_id)


# --- Firm profile (letterhead and signing attorneys) ----------------------------

@router.get("/settings/firm")
async def get_firm_profile(principal: Principal = Depends(authenticate)):
    return firm_profile.get_firm_profile(principal.tenant_id)


@router.put("/settings/firm")
async def put_firm_profile(payload: FirmProfilePayload, principal: Principal = Depends(authenticate)):
    try:
        return firm_profile.save_firm_profile(principal.tenant_id, principal.actor, payload.model_dump())
    except firm_profile.ProfileError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# --- Cases --------------------------------------------------------------------

@router.get("/cases")
async def list_cases(principal: Principal = Depends(authenticate)):
    return cases.list_cases(principal)


@router.post("/cases", status_code=status.HTTP_201_CREATED)
async def create_case(body: CaseCreate, principal: Principal = Depends(authenticate)):
    case = cases.create_case(principal, body.model_dump())
    return cases.case_view(principal, case["case_id"])


@router.get("/cases/{case_id}")
async def get_case(case_id: str, principal: Principal = Depends(authenticate)):
    try:
        return cases.case_view(principal, case_id)
    except cases.NotFound as exc:
        raise _not_found(exc)


@router.put("/cases/{case_id}")
async def update_case(case_id: str, body: CaseUpdate, principal: Principal = Depends(authenticate)):
    """Saves the edited chronology and/or claimed specials together with the audit entry describing the change."""
    meta_updates = {"claimedSpecialsTotal": body.claimedSpecialsTotal} if "claimedSpecialsTotal" in body.model_fields_set else None
    try:
        cases.update_case(principal, case_id, body.events, meta_updates, body.audit.model_dump())
        return cases.case_view(principal, case_id)
    except cases.NotFound as exc:
        raise _not_found(exc)


@router.post("/cases/{case_id}/audit", status_code=status.HTTP_201_CREATED)
async def add_audit_entry(case_id: str, body: AuditPayload, principal: Principal = Depends(authenticate)):
    try:
        return cases.append_audit(principal, case_id, body.model_dump())
    except cases.NotFound as exc:
        raise _not_found(exc)


@router.delete("/cases/{case_id}")
async def delete_case(case_id: str, principal: Principal = Depends(authenticate)):
    """Destroys the case, its uploads, and its audit trail. Returns certificates of destruction."""
    try:
        return {"certificates": cases.delete_case(principal, case_id)}
    except cases.NotFound as exc:
        raise _not_found(exc)


# --- Documents ----------------------------------------------------------------

async def _read_limited(file: UploadFile) -> bytes:
    """Reads the upload in chunks so oversized files are rejected without buffering them fully."""
    buffer = bytearray()
    while chunk := await file.read(UPLOAD_READ_CHUNK):
        buffer.extend(chunk)
        if len(buffer) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail=f"Upload exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit.")
    return bytes(buffer)


@router.post("/cases/{case_id}/documents", status_code=status.HTTP_202_ACCEPTED)
async def upload_document(
    case_id: str,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    principal: Principal = Depends(authenticate),
):
    """
    Accepts one PDF or image (PNG, JPEG, HEIC, TIFF, WebP, BMP, GIF) for the case and starts the extraction
    pipeline. Images are converted to PDF pages here and OCR'd locally like scanned PDFs.
    Poll the returned document.
    """
    file_name = re.sub(r"[^\w.\- ()]", "_", os.path.basename(file.filename or "document.pdf"))[:200]
    data = await _read_limited(file)

    # Decide by content, not by the name the client chose
    kind = sniff_kind(data)
    if kind == "heic":
        raise HTTPException(status_code=400, detail="HEIC support is not installed on this server (pillow-heif). "
                                                    "Export the photo as JPEG and upload again.")
    if kind is None:
        allowed = ", ".join(sorted(e.lstrip(".").upper() for e in IMAGE_EXTENSIONS | {".pdf"}))
        raise HTTPException(status_code=400, detail=f"Unsupported file type. Upload a PDF or an image ({allowed}).")

    original = None
    if kind == "image":
        try:
            pdf_bytes = await run_in_threadpool(image_to_pdf, data)
        except ImageConversionError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        original = {"format": "image", "bytes": data}
    else:
        pdf_bytes = data

    try:
        doc = cases.add_document(principal, case_id, file_name, pdf_bytes, original=original)
    except cases.NotFound as exc:
        raise _not_found(exc)
    except Exception:
        raise HTTPException(status_code=400, detail="The document could not be read.")

    if pipeline_mode() == "celery":
        from backend.api.celery_tasks import process_document_task
        process_document_task.delay(doc["docId"])  # only the opaque id goes through the broker
    else:
        background_tasks.add_task(cases.process_document, doc["docId"])
    return doc


@router.get("/cases/{case_id}/documents/{doc_id}")
async def get_document_status(case_id: str, doc_id: str, principal: Principal = Depends(authenticate)):
    try:
        return cases.document_status(principal, case_id, doc_id)
    except cases.NotFound as exc:
        raise _not_found(exc)


@router.post("/cases/{case_id}/documents/{doc_id}/shred")
async def shred_document(case_id: str, doc_id: str, principal: Principal = Depends(authenticate)):
    """Destroys the raw upload immediately; the extracted chronology is kept."""
    try:
        return cases.shred_document(principal, case_id, doc_id)
    except cases.NotFound as exc:
        raise _not_found(exc)


# --- Retention ----------------------------------------------------------------

@router.get("/retention")
async def retention_overview(principal: Principal = Depends(authenticate)):
    return cases.retention_overview(principal)


@router.post("/retention/purge")
async def run_retention_purge(as_of: Optional[datetime] = None, principal: Principal = Depends(authenticate)):
    """
    Purges this tenant's uploads older than the 7-day retention window and returns
    destruction certificates. `as_of` evaluates the window at another point in time.
    """
    return cases.purge_expired_uploads(tenant_id=principal.tenant_id, as_of=as_of)


# --- Stateless tools ----------------------------------------------------------

@router.post("/guardrails/audit", response_model=GuardrailAuditReport)
async def audit_chronology_math(
    events: List[MedicalRecordEvent],
    claimed_total: float,
    date_of_loss: str
):
    """
    Deterministic mathematical guardrail verification endpoint.
    Eliminates hallucinated numbers and ensures zero variance against source ledgers.
    """
    return DeterministicGuardrailsEngine.audit_chronology_and_billing(
        events=events,
        claimed_ledger_total=claimed_total,
        date_of_loss_str=date_of_loss
    )


@router.post("/demand-letter/generate")
async def generate_demand_letter(
    spec: DemandLetterSpec,
    chronology: ChronologySummary
):
    """
    Generates litigation demand letter draft with embedded citations and financial specials.
    """
    draft = DemandLetterDraftingAgent.generate_demand_draft(spec=spec, chronology=chronology)
    return {"draft_markdown": draft, "spec": spec}


@router.post("/demand-letter/docx")
async def export_demand_letter_docx(
    spec: DemandLetterSpec,
    chronology: ChronologySummary
):
    """Drafts the demand letter and returns it as a Word document."""
    draft = DemandLetterDraftingAgent.generate_demand_draft(spec=spec, chronology=chronology)
    docx_bytes = LegalDocxBuilder.build_demand_letter_docx(
        spec=spec.model_dump(),
        chronology_events=[evt.model_dump(mode="json") for evt in chronology.timeline],
        total_specials=chronology.total_medical_specials,
        letter_text=draft,
    )
    safe_case_id = re.sub(r"[^A-Za-z0-9_-]", "_", spec.case_id)[:80]
    return Response(
        content=docx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="demand_{safe_case_id}.docx"'},
    )
