"""
Deterministic Agentic Extraction Loop (Step 1).
Extracts treatment dates, providers, diagnoses, CPT/ICD codes, costs, and narrative notes
while binding each fact to its exact source page.

Runs against whichever LLM provider is configured (see backend/llm.py). With no provider
configured, falls back to a deterministic rule-based extractor for labelled records.
"""

from typing import List, Dict, Any, Optional
from datetime import datetime
import json
import re
from pydantic import ValidationError
from backend.agents.schemas import MedicalRecordEvent, CitationSource, ServiceCategory
from backend.llm import LLMClient

MONEY_PATTERN = re.compile(r"\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)")
ISO_DATE_PATTERN = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
US_DATE_PATTERN = re.compile(r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b")
CPT_PATTERN = re.compile(r"(?i)\b(?:CPT|HCPCS)(?:\s+code)?\s*[:#]?\s*([A-Z]?\d{4,5}[A-Z]?)\b")
ICD10_PATTERN = re.compile(r"\b([A-TV-Z]\d{2}(?:\.[0-9A-Z]{1,4})?)\b")


def _normalize_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().lower()


def coerce_category(value: Any) -> ServiceCategory:
    """Maps free-text category labels onto the ServiceCategory enum."""
    if isinstance(value, ServiceCategory):
        return value
    label = _normalize_ws(str(value or ""))
    for category in ServiceCategory:
        if label and (label == category.value.lower() or category.value.lower().startswith(label)):
            return category
    return ServiceCategory.OTHER


def _amount_supported_by_page(amount: float, page_text: str) -> bool:
    """True if the amount is printed on the page, or is the sum of consecutively listed charges."""
    cents = [round(float(m.replace(",", "")) * 100) for m in MONEY_PATTERN.findall(page_text)]
    target = round(amount * 100)
    for start in range(len(cents)):
        running = 0
        for value in cents[start:]:
            running += value
            if running == target:
                return True
            if running > target:
                break
    return False


def verify_against_source(event: MedicalRecordEvent, page_text: str) -> MedicalRecordEvent:
    """
    Anti-hallucination check: the cited quote and the billed amount must both appear
    on the cited page. Events that fail are kept but flagged for attorney review.
    """
    reasons = []
    haystack = _normalize_ws(page_text)
    if _normalize_ws(event.citation.raw_source_quote) not in haystack:
        reasons.append("Citation quote not found verbatim on cited page")
    if event.billed_amount > 0 and not _amount_supported_by_page(event.billed_amount, page_text):
        reasons.append(f"Billed amount ${event.billed_amount:,.2f} does not appear on cited page")
    if reasons:
        event.is_disputed_or_flagged = True
        event.flag_reason = "; ".join(reasons)
    return event


class MedicalExtractionAgent:
    """
    Orchestrates LLM inference with strict JSON schemas and citation requirements.
    """

    SYSTEM_PROMPT = """
You are a Board-Certified Forensic Legal Nurse Consultant and Medical Records Auditor.
Your task is to parse unstructured medical and billing records into structured JSON events.

STRICT ACCURACY RULES:
1. Every medical event MUST cite its exact 1-indexed source Page Number and a verbatim source quote.
2. NEVER guess, interpolate, or extrapolate financial dollar figures or dates.
3. If an amount is unclear or not present, set billed_amount to 0.0.
4. Extract all ICD-10 diagnosis codes and CPT procedure codes present in the text.
5. Identify provider credentials (e.g. MD, DO, DC, PT, PA-C) and facility names.
6. Categorize the event into: Emergency Care, Hospital Inpatient, Surgical Procedure,
   Diagnostic Imaging (MRI/CT/X-Ray), Physical Therapy & Rehab, Specialist Consultation,
   Interventional Pain Management, Pharmacy & Medical Devices, or Other.
7. Text such as [SSN_REDACTED] is de-identified on purpose; never try to reconstruct it.
"""

    def __init__(self, llm: Optional[LLMClient] = None):
        self.llm = llm

    @property
    def engine_name(self) -> str:
        return f"{self.llm.provider}:{self.llm.model}" if self.llm else "rule-based"

    def build_extraction_prompt(self, page_number: int, page_content: str) -> str:
        return f"""
Analyze the following medical record from [Page {page_number}]:

--- BEGIN SOURCE DOCUMENT (PAGE {page_number}) ---
{page_content}
--- END SOURCE DOCUMENT ---

Return a JSON object with an "events" array of extracted medical events adhering strictly to the schema.
Return {{"events": []}} if the page contains no medical encounter.
{{
  "events": [
    {{
      "event_id": "EVT-P{page_number}-01",
      "treatment_date": "YYYY-MM-DD",
      "provider_name": "Full Name, Title",
      "facility_name": "Hospital or Clinic",
      "category": "ServiceCategory",
      "clinical_narrative": "Detailed narrative of complaints, objective findings, procedures, and treatment",
      "icd10_codes": ["M54.5", "S06.0X0A"],
      "cpt_codes": ["99285", "70450"],
      "billed_amount": 1450.00,
      "allowed_amount": null,
      "citation": {{
        "page_number": {page_number},
        "document_name": "Source_Medical_Records_Bundle.pdf",
        "line_or_paragraph": "Section 2, Paragraph 1",
        "raw_source_quote": "Exact verbatim excerpt from the document"
      }}
    }}
  ]
}}
"""

    def extract_events(self, page_number: int, page_content: str, document_name: str) -> List[MedicalRecordEvent]:
        """Extracts and source-verifies the events on one page (or page chunk)."""
        if not page_content.strip():
            return []
        if self.llm is None:
            events = RuleBasedExtractor.extract(page_number, page_content, document_name)
        else:
            raw = self.llm.complete_json(self.SYSTEM_PROMPT, self.build_extraction_prompt(page_number, page_content))
            events = self.parse_llm_events(raw, page_number, document_name)
        return [verify_against_source(evt, page_content) for evt in events]

    @staticmethod
    def parse_llm_events(raw: str, page_number: int, document_name: str) -> List[MedicalRecordEvent]:
        """Parses model JSON output, pinning citations to the page actually sent."""
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw.strip())
        payload = json.loads(cleaned)
        items = payload.get("events", []) if isinstance(payload, dict) else payload

        events: List[MedicalRecordEvent] = []
        for idx, item in enumerate(items or [], start=1):
            if not isinstance(item, dict):
                continue
            citation = dict(item.get("citation") or {})
            citation["page_number"] = page_number
            citation["document_name"] = document_name
            citation.setdefault("raw_source_quote", "")
            item["citation"] = citation
            item["event_id"] = item.get("event_id") or f"EVT-P{page_number}-{idx:02d}"
            item["category"] = coerce_category(item.get("category"))
            item["billed_amount"] = item.get("billed_amount") or 0.0
            try:
                events.append(MedicalRecordEvent(**item))
            except ValidationError:
                continue
        return events


class RuleBasedExtractor:
    """
    Deterministic fallback for labelled, digitally generated records
    (e.g. "Date of Service:", "Provider:", "CPT 99285 ... $4,850.00").
    It does not interpret free-form clinical prose; configure an LLM provider for that.
    """

    ENCOUNTER_SPLIT = re.compile(r"(?im)^(?=\s*(?:date\s+of\s+service|admission\s+date)\s*:)")
    FIELD_PATTERNS = {
        "provider": re.compile(r"(?im)^\s*(?:provider|physician|attending|treating\s+provider|therapist)\s*:\s*(.+)$"),
        "facility": re.compile(r"(?im)^\s*(?:facility|hospital|clinic|location)\s*:\s*(.+)$"),
        "total": re.compile(r"(?im)^\s*(?:total\s+billed|total\s+charges|balance\s+billed|total)\s*:?\s*\$\s?([\d,]+(?:\.\d{2})?)"),
    }
    CATEGORY_KEYWORDS = [
        (ServiceCategory.EMERGENCY, ("emergency", "ambulance", " ed ", "trauma")),
        (ServiceCategory.SURGICAL, ("operative", "surgery", "surgical", "fusion", "discectomy")),
        (ServiceCategory.DIAGNOSTIC_IMAGING, ("mri", "ct scan", "x-ray", "radiology", "imaging")),
        (ServiceCategory.PAIN_MANAGEMENT, ("epidural", "injection", "nerve block", "pain management")),
        (ServiceCategory.PHYSICAL_THERAPY, ("physical therapy", "rehab", "therapeutic exercise")),
        (ServiceCategory.HOSPITAL_INPATIENT, ("admission", "inpatient", "discharge summary")),
        (ServiceCategory.PHARMACY_DME, ("pharmacy", "prescription", "durable medical", "brace")),
        (ServiceCategory.SPECIALIST_CONSULT, ("consult", "neurology", "orthopedic", "specialist")),
    ]

    @staticmethod
    def _parse_date(text: str) -> Optional[str]:
        iso = ISO_DATE_PATTERN.search(text)
        us = US_DATE_PATTERN.search(text)
        # Prefer whichever date appears first in the encounter
        if iso and (not us or iso.start() < us.start()):
            return iso.group(0)
        if us:
            month, day, year = (int(g) for g in us.groups())
            try:
                return datetime(year, month, day).strftime("%Y-%m-%d")
            except ValueError:
                return None
        return None

    @classmethod
    def _categorize(cls, text: str) -> ServiceCategory:
        lowered = f" {text.lower()} "
        for category, keywords in cls.CATEGORY_KEYWORDS:
            if any(k in lowered for k in keywords):
                return category
        return ServiceCategory.OTHER

    @classmethod
    def extract(cls, page_number: int, page_text: str, document_name: str) -> List[MedicalRecordEvent]:
        segments = [s for s in cls.ENCOUNTER_SPLIT.split(page_text) if s.strip()]
        events: List[MedicalRecordEvent] = []

        for segment in segments:
            treatment_date = cls._parse_date(segment)
            provider = cls.FIELD_PATTERNS["provider"].search(segment)
            if not treatment_date or not provider:
                continue  # not a labelled encounter (cover sheet, narrative continuation, etc.)
            facility = cls.FIELD_PATTERNS["facility"].search(segment)

            lines = [ln.strip() for ln in segment.splitlines() if ln.strip()]
            cpt_codes = list(dict.fromkeys(CPT_PATTERN.findall(segment)))
            icd_codes: List[str] = []
            for ln in lines:
                if re.search(r"(?i)\b(icd|diagnos|dx)\b", ln):
                    icd_codes.extend(c for c in ICD10_PATTERN.findall(ln) if c not in icd_codes)

            total_match = cls.FIELD_PATTERNS["total"].search(segment)
            if total_match:
                billed = float(total_match.group(1).replace(",", ""))
                quote = total_match.group(0).strip()
            else:
                charge_lines = [ln for ln in lines if CPT_PATTERN.search(ln) and MONEY_PATTERN.search(ln)]
                billed = round(sum(float(MONEY_PATTERN.search(ln).group(1).replace(",", "")) for ln in charge_lines), 2)
                quote = charge_lines[0] if charge_lines else lines[0]

            narrative_lines = [
                ln for ln in lines
                if not any(p.search(ln) for p in cls.FIELD_PATTERNS.values())
                and not re.match(r"(?i)^(date\s+of\s+service|admission\s+date)\s*:", ln)
            ]
            events.append(MedicalRecordEvent(
                event_id=f"EVT-P{page_number}-{len(events) + 1:02d}",
                treatment_date=treatment_date,
                provider_name=provider.group(1).strip(),
                facility_name=facility.group(1).strip() if facility else "Unknown Facility",
                category=cls._categorize(segment),
                clinical_narrative=" ".join(narrative_lines)[:1200],
                icd10_codes=icd_codes,
                cpt_codes=cpt_codes,
                billed_amount=billed,
                citation=CitationSource(
                    page_number=page_number,
                    document_name=document_name,
                    line_or_paragraph=f"Encounter {len(events) + 1}",
                    raw_source_quote=quote,
                ),
            ))
        return events
