"""
Document Processing Pipeline.
PDF -> page text / local OCR -> PII redaction -> chunking -> extraction -> source verification.

Ordering guarantee: nothing leaves this process until it has been redacted. Scanned pages are
OCR'd locally, redacted, and only then passed to the (possibly external) extraction model.
"""

import io
import logging
import os
import tempfile
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from pypdf import PdfReader

from backend.agents.extraction_agent import MedicalExtractionAgent
from backend.agents.schemas import MedicalRecordEvent
from backend.ingestion.chunker import LegalMedicalChunker
from backend.ingestion.ocr_router import OCRRouter
from backend.ingestion.pii_scrubber import PIIScrubber
from backend.llm import LLMClient, get_llm_client
from backend.security import decrypt_bytes, encrypt_bytes, sha256_hex

logger = logging.getLogger("pipeline")

ProgressCallback = Callable[[int, str], None]

# Average RapidOCR score below which a page is flagged for manual review (photos, faint faxes)
LOW_OCR_CONFIDENCE = 0.80


# --- Encrypted upload storage -------------------------------------------------

def upload_root() -> Path:
    return Path(os.getenv("UPLOAD_DIR") or Path(tempfile.gettempdir()) / "jurischronicle_uploads")


def _safe(segment: str) -> str:
    return "".join(c for c in segment if c.isalnum() or c in "-_") or "default"


def upload_path(tenant_id: str, doc_id: str) -> Path:
    return upload_root() / _safe(tenant_id) / f"{_safe(doc_id)}.pdf.enc"


def save_encrypted_upload(tenant_id: str, doc_id: str, pdf_bytes: bytes) -> Path:
    path = upload_path(tenant_id, doc_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encrypt_bytes(pdf_bytes, f"upload:{doc_id}"))
    return path


def load_encrypted_upload(tenant_id: str, doc_id: str) -> bytes:
    return decrypt_bytes(upload_path(tenant_id, doc_id).read_bytes(), f"upload:{doc_id}")


def count_pages(pdf_bytes: bytes) -> int:
    return len(PdfReader(io.BytesIO(pdf_bytes)).pages)


# --- Pipeline -----------------------------------------------------------------

def _dedupe_key(evt: MedicalRecordEvent) -> tuple:
    return (evt.citation.page_number, evt.treatment_date, evt.provider_name.lower(),
            tuple(sorted(evt.cpt_codes)), round(evt.billed_amount, 2))


def run_pipeline(
    pdf_bytes: bytes,
    document_name: str,
    known_names: Optional[List[str]] = None,
    enable_pii_redaction: bool = True,
    page_offset: int = 0,
    progress: Optional[ProgressCallback] = None,
    llm: Optional[LLMClient] = None,
    use_default_llm: bool = True,
) -> Dict[str, Any]:
    """
    Processes one document. Page numbers in the output are bundle page numbers
    (`page_offset` + page within this document) so citations are unique across a case.
    """
    report = progress or (lambda pct, stage: None)
    warnings: List[str] = []

    if llm is None and use_default_llm:
        llm = get_llm_client()
    router = OCRRouter()
    chunker = LegalMedicalChunker()
    extractor = MedicalExtractionAgent(llm=llm)

    reader = PdfReader(io.BytesIO(pdf_bytes))
    total_pages = len(reader.pages)
    if total_pages == 0:
        raise ValueError("The PDF contains no pages.")

    pages: List[Dict[str, Any]] = []
    events: List[MedicalRecordEvent] = []
    seen = set()
    stats = {"total_pages": total_pages, "native_text_pages": 0, "ocr_pages": 0, "blank_pages": [],
             "pages_needing_ocr": [], "pii_redactions": 0, "chunks": 0}

    for index in range(total_pages):
        doc_page = index + 1
        bundle_page = page_offset + doc_page
        report(5 + int(85 * index / total_pages), f"Page {doc_page} of {total_pages}: reading text")

        native_text = reader.pages[index].extract_text() or ""
        try:
            page = router.extract_page(index, pdf_bytes, native_text)
        except Exception as exc:
            logger.exception("Local OCR failed on page %s", doc_page)
            warnings.append(f"Page {doc_page}: local OCR failed ({exc.__class__.__name__}).")
            continue

        if not page.text.strip() and not page.metadata.get("needs_ocr"):
            stats["blank_pages"].append(doc_page)
        elif page.metadata.get("needs_ocr"):
            stats["pages_needing_ocr"].append(doc_page)
        elif page.is_scanned:
            stats["ocr_pages"] += 1
            if page.confidence < LOW_OCR_CONFIDENCE:
                warnings.append(f"Page {doc_page}: low OCR confidence ({page.confidence:.0%}); "
                                "check the extracted text against the original.")
        else:
            stats["native_text_pages"] += 1

        # Redaction happens here, before any text can reach the extraction model
        text = page.text
        if enable_pii_redaction:
            text, redactions = PIIScrubber.redact(text, known_names=known_names)
            stats["pii_redactions"] += redactions

        pages.append({
            "page_number": bundle_page,
            "document_page": doc_page,
            "document_name": document_name,
            "text": text,
            "source_layer": page.metadata.get("source_layer"),
            "ocr_confidence": page.confidence,
            "sha256": sha256_hex(text.encode("utf-8")),
        })

        report(5 + int(85 * (index + 0.5) / total_pages), f"Page {doc_page} of {total_pages}: extracting events")
        page_event_count = 0
        for chunk in chunker.chunk_document_page(document_name, bundle_page, text):
            stats["chunks"] += 1
            try:
                chunk_events = extractor.extract_events(bundle_page, chunk.content, document_name)
            except Exception as exc:
                logger.exception("Extraction failed on page %s", doc_page)
                warnings.append(f"Page {doc_page}: {extractor.engine_name} extraction failed "
                                f"({exc.__class__.__name__}); page skipped.")
                continue
            for evt in chunk_events:
                key = _dedupe_key(evt)
                if key in seen:  # identical event repeated by chunk overlap on the same page
                    continue
                seen.add(key)
                page_event_count += 1
                evt.event_id = f"EVT-{bundle_page:03d}-{page_event_count:02d}"
                evt.citation.line_or_paragraph = f"{document_name}, p.{doc_page}" + (
                    f" ({evt.citation.line_or_paragraph})" if evt.citation.line_or_paragraph else "")
                events.append(evt)

    if stats["pages_needing_ocr"]:
        warnings.append(f"Pages {stats['pages_needing_ocr']} have no text layer and local OCR is disabled (LOCAL_OCR=off).")

    flagged = [e.event_id for e in events if e.is_disputed_or_flagged]
    if flagged:
        warnings.append(f"{len(flagged)} event(s) failed source verification and need review: {', '.join(flagged)}.")

    report(100, "Completed")
    return {
        "pages": pages,
        "events": [e.model_dump(mode="json") for e in events],
        "stats": stats,
        "warnings": warnings,
        "extraction_engine": extractor.engine_name,
    }
