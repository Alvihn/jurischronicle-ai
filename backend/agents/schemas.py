"""
Pydantic V2 Data Models for Legal Medical Extraction and Chronology Synthesis.
Enforces deterministic schemas, citation mapping, and guardrail auditing.
"""

from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field, field_validator
from datetime import date
from enum import Enum

class CitationSource(BaseModel):
    page_number: int = Field(..., description="Exact 1-indexed PDF page where record was discovered")
    document_name: str = Field(..., description="Original filename or bundle label")
    line_or_paragraph: Optional[str] = Field(None, description="Line/paragraph citation anchor")
    raw_source_quote: str = Field(..., description="Verbatim text quote from source document for verification")
    bounding_box: Optional[List[float]] = Field(None, description="[x, y, w, h] normalized coordinate")

class ServiceCategory(str, Enum):
    EMERGENCY = "Emergency Care"
    HOSPITAL_INPATIENT = "Hospital Inpatient"
    SURGICAL = "Surgical Procedure"
    DIAGNOSTIC_IMAGING = "Diagnostic Imaging (MRI/CT/X-Ray)"
    PHYSICAL_THERAPY = "Physical Therapy & Rehab"
    SPECIALIST_CONSULT = "Specialist Consultation"
    PAIN_MANAGEMENT = "Interventional Pain Management"
    PHARMACY_DME = "Pharmacy & Medical Devices"
    OTHER = "Other"

class MedicalRecordEvent(BaseModel):
    event_id: str = Field(..., description="Unique deterministic identifier (e.g. EVT-001)")
    treatment_date: str = Field(..., description="ISO date YYYY-MM-DD or range")
    provider_name: str = Field(..., description="Physician, surgeon, or therapist name")
    facility_name: str = Field(..., description="Hospital or clinic name")
    category: ServiceCategory = Field(default=ServiceCategory.OTHER)
    clinical_narrative: str = Field(..., description="Objective findings, complaints, procedures, treatment provided")
    icd10_codes: List[str] = Field(default_factory=list, description="Extracted ICD-10 diagnosis codes")
    cpt_codes: List[str] = Field(default_factory=list, description="Extracted CPT billing procedure codes")
    billed_amount: float = Field(default=0.0, ge=0.0, description="Amount billed in USD")
    allowed_amount: Optional[float] = Field(None, ge=0.0, description="Insurance allowed / lien amount")
    citation: CitationSource = Field(..., description="Source verification citation")
    is_disputed_or_flagged: bool = Field(default=False)
    flag_reason: Optional[str] = None

class ChronologySummary(BaseModel):
    case_caption: str = Field(..., description="e.g. Jane Doe v. Acme Logistics LLC")
    patient_name: str = Field(...)
    date_of_incident: str = Field(...)
    total_medical_specials: float = Field(..., ge=0.0)
    total_events_extracted: int = Field(..., ge=0)
    primary_diagnoses: List[str] = Field(default_factory=list)
    key_providers: List[str] = Field(default_factory=list)
    timeline: List[MedicalRecordEvent] = Field(default_factory=list)

class GuardrailDiscrepancy(BaseModel):
    discrepancy_id: str
    rule_name: str = Field(..., description="e.g. Ledger Sum Discrepancy, Chronology Date Inversion, Duplicate CPT")
    severity: str = Field(..., description="CRITICAL, WARNING, or INFO")
    affected_event_ids: List[str]
    description: str
    source_citation: Optional[str] = None
    expected_value: Any
    actual_value: Any
    is_resolved: bool = False
    resolution_notes: Optional[str] = None

class GuardrailAuditReport(BaseModel):
    total_line_items_sum: float
    claimed_specials_total: float
    variance_amount: float
    is_mathematically_verified: bool
    date_sequence_valid: bool
    duplicate_billing_detected: bool
    discrepancies: List[GuardrailDiscrepancy] = Field(default_factory=list)
    audit_timestamp: str

class DemandLetterSpec(BaseModel):
    case_id: str
    plaintiff_name: str
    defendant_name: str
    insurance_carrier: str
    claim_number: str
    date_of_loss: str
    policy_limit_demand: float
    total_economic_damages: float
    general_damages_multiplier: float
    total_settlement_demand: float
    liability_statement: str
    injury_and_treatment_summary: str
    permanency_and_prognosis: str
    settlement_deadline_days: int = 30
