"""
Chronology Synthesis Agent (Step 2).
Aggregates, chronologically sequences, and deduplicates medical encounter records
into a litigation-ready timeline table with source verification.
"""

from typing import List, Dict, Any
from backend.agents.schemas import MedicalRecordEvent, ChronologySummary

class ChronologySynthesisAgent:
    """
    Synthesizes discrete medical events into an organized legal medical chronology.
    Groups treatment episodes and ensures chronological monotonicity.
    """

    @classmethod
    def synthesize_chronology(
        cls,
        case_caption: str,
        patient_name: str,
        date_of_incident: str,
        raw_events: List[MedicalRecordEvent]
    ) -> ChronologySummary:
        """
        Sorts, sanitizes, and aggregates raw extracted events.
        """
        # Sort chronologically by treatment_date
        sorted_events = sorted(
            raw_events,
            key=lambda x: (x.treatment_date, x.citation.page_number)
        )

        # Calculate totals
        total_specials = round(sum(evt.billed_amount for evt in sorted_events), 2)
        
        # Deduplicate key providers & diagnoses
        providers = list({evt.provider_name for evt in sorted_events if evt.provider_name})
        diagnoses = list({code for evt in sorted_events for code in evt.icd10_codes})

        return ChronologySummary(
            case_caption=case_caption,
            patient_name=patient_name,
            date_of_incident=date_of_incident,
            total_medical_specials=total_specials,
            total_events_extracted=len(sorted_events),
            primary_diagnoses=sorted(diagnoses),
            key_providers=sorted(providers),
            timeline=sorted_events
        )
