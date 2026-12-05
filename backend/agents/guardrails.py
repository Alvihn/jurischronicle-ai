"""
Deterministic Guardrails Engine.
Enforces strict mathematical reconciliation, chronological monotonic validation,
and duplicate billing detection without hallucinated figures.
"""

from typing import List, Dict, Any, Optional
from datetime import datetime
from backend.agents.schemas import MedicalRecordEvent, GuardrailAuditReport, GuardrailDiscrepancy

class DeterministicGuardrailsEngine:
    """
    Mathematical and Logical Verification Engine.
    Executes rule-based assertions over extracted legal and medical datasets.
    """

    @staticmethod
    def parse_iso_date(date_str: str) -> Optional[datetime]:
        try:
            # Handle YYYY-MM-DD or standard formatted dates
            clean_str = date_str.split("T")[0].strip()
            return datetime.strptime(clean_str, "%Y-%m-%d")
        except Exception:
            return None

    @classmethod
    def audit_chronology_and_billing(
        cls,
        events: List[MedicalRecordEvent],
        claimed_ledger_total: float,
        date_of_loss_str: str = ""
    ) -> GuardrailAuditReport:
        """
        Executes complete deterministic validation:
        1. Financial Reconciliation: Sum(line items) == claimed_ledger_total
        2. Temporal Verification: All events >= date_of_loss, chronological order
        3. Billing Integrity: Detect duplicate CPT codes on identical service dates
        """
        discrepancies: List[GuardrailDiscrepancy] = []

        # 1. Financial Sum
        total_sum = round(sum(evt.billed_amount for evt in events), 2)
        variance = round(abs(total_sum - round(claimed_ledger_total, 2)), 2)
        
        is_math_verified = variance < 0.01
        if not is_math_verified:
            discrepancies.append(GuardrailDiscrepancy(
                discrepancy_id="DISC-FIN-001",
                rule_name="Financial Ledger Variance",
                severity="CRITICAL",
                affected_event_ids=[e.event_id for e in events],
                description=f"Sum of itemized medical records (${total_sum:,.2f}) does not match claimed billing total (${claimed_ledger_total:,.2f}). Difference: ${variance:,.2f}.",
                expected_value=claimed_ledger_total,
                actual_value=total_sum
            ))

        # 2. Date Monotonicity & Date of Loss Anchor
        dol_dt = cls.parse_iso_date(date_of_loss_str) if date_of_loss_str else None
        prev_dt: Optional[datetime] = None
        date_valid = True

        for idx, evt in enumerate(events):
            current_dt = cls.parse_iso_date(evt.treatment_date)
            if not current_dt:
                discrepancies.append(GuardrailDiscrepancy(
                    discrepancy_id=f"DISC-DATE-INVALID-{evt.event_id}",
                    rule_name="Unparseable Treatment Date",
                    severity="WARNING",
                    affected_event_ids=[evt.event_id],
                    description=f"Treatment date '{evt.treatment_date}' on Page {evt.citation.page_number} could not be validated as ISO-8601.",
                    expected_value="YYYY-MM-DD",
                    actual_value=evt.treatment_date
                ))
                continue

            # Prior to accident check
            if dol_dt and current_dt < dol_dt:
                discrepancies.append(GuardrailDiscrepancy(
                    discrepancy_id=f"DISC-PRE-ACCIDENT-{evt.event_id}",
                    rule_name="Pre-Existing Condition / Date Prior to Loss",
                    severity="WARNING",
                    affected_event_ids=[evt.event_id],
                    description=f"Treatment date {evt.treatment_date} occurs before Date of Loss {date_of_loss_str}. Verify if this is a pre-existing medical record.",
                    expected_value=f">= {date_of_loss_str}",
                    actual_value=evt.treatment_date
                ))

            # Monotonic order check
            if prev_dt and current_dt < prev_dt:
                date_valid = False
                discrepancies.append(GuardrailDiscrepancy(
                    discrepancy_id=f"DISC-DATE-INVERSION-{evt.event_id}",
                    rule_name="Chronological Inversion",
                    severity="CRITICAL",
                    affected_event_ids=[events[idx-1].event_id, evt.event_id],
                    description=f"Date inversion detected: Record '{evt.event_id}' ({evt.treatment_date}) is listed after '{events[idx-1].event_id}' ({events[idx-1].treatment_date}).",
                    expected_value=f">= {events[idx-1].treatment_date}",
                    actual_value=evt.treatment_date
                ))
            prev_dt = current_dt

        # 3. Duplicate Billing Detection (Same Date, Same Provider, Same CPT)
        seen_cpts: Dict[str, str] = {}
        has_duplicates = False

        for evt in events:
            for cpt in evt.cpt_codes:
                key = f"{evt.treatment_date}_{evt.provider_name.lower().strip()}_{cpt.strip()}"
                if key in seen_cpts:
                    has_duplicates = True
                    discrepancies.append(GuardrailDiscrepancy(
                        discrepancy_id=f"DISC-DUP-CPT-{evt.event_id}",
                        rule_name="Suspected Duplicate CPT Billing",
                        severity="WARNING",
                        affected_event_ids=[seen_cpts[key], evt.event_id],
                        description=f"Duplicate billing code CPT {cpt} found for {evt.provider_name} on {evt.treatment_date}. May indicate double billing or separate modifier.",
                        expected_value="Unique daily CPT per provider",
                        actual_value=cpt
                    ))
                else:
                    seen_cpts[key] = evt.event_id

        return GuardrailAuditReport(
            total_line_items_sum=total_sum,
            claimed_specials_total=claimed_ledger_total,
            variance_amount=variance,
            is_mathematically_verified=is_math_verified,
            date_sequence_valid=date_valid,
            duplicate_billing_detected=has_duplicates,
            discrepancies=discrepancies,
            audit_timestamp=datetime.utcnow().isoformat() + "Z"
        )
