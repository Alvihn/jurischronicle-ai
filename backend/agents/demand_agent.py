"""
Demand Letter Drafting Agent (Step 3).
Synthesizes liability facts, injury progression chronology, and itemized medical specials
into a professionally structured, persuasive legal demand letter draft.
"""

from typing import Dict, Any, List
from datetime import date
from backend.agents.schemas import ChronologySummary, DemandLetterSpec

class DemandLetterDraftingAgent:
    """
    Constructs comprehensive legal settlement demand packages adhering to standard litigation practice.
    """

    @classmethod
    def generate_demand_draft(
        cls,
        spec: DemandLetterSpec,
        chronology: ChronologySummary
    ) -> str:
        """
        Drafts the formatted legal demand letter text with integrated citations and financial tables.
        """
        itemized_table_rows = []
        for evt in chronology.timeline:
            itemized_table_rows.append(
                f"| {evt.treatment_date} | {evt.provider_name} ({evt.facility_name}) | {evt.clinical_narrative[:80]}... | ${evt.billed_amount:,.2f} | Page {evt.citation.page_number} |"
            )
        
        table_markdown = "\n".join(itemized_table_rows)

        letter_template = f"""
CONFIDENTIAL SETTLEMENT COMMUNICATION
PROTECTED BY FRE 408 / STATE EVIDENCE CODES

Date: {date.today().strftime("%B %d, %Y")}

TO:
{spec.insurance_carrier}
Attn: Senior Claims Adjuster
RE: 
  Claim Number: {spec.claim_number}
  Our Client / Plaintiff: {spec.plaintiff_name}
  Insured / Defendant: {spec.defendant_name}
  Date of Loss: {spec.date_of_loss}
  SUBJECT: FORMAL DEMAND FOR POLICY LIMIT SETTLEMENT

Dear Adjuster:

Please be advised that this office represents {spec.plaintiff_name} in connection with the catastrophic injuries sustained on {spec.date_of_loss} due solely to the reckless and negligent conduct of your insured, {spec.defendant_name}.

I. STATEMENT OF LIABILITY
{spec.liability_statement}

II. SUMMARY OF INJURIES & MEDICAL CHRONOLOGY
As documented in the attached certified medical records and verified chronological timeline:
{spec.injury_and_treatment_summary}

Below is the verified summary of medical treatment incurred to date:

| Date of Service | Provider / Facility | Treatment & Diagnostic Findings | Billed Special | Source Citation |
| :--- | :--- | :--- | :--- | :--- |
{table_markdown}

III. SUMMARY OF DAMAGES
A. Past Economic Damages (Medical Specials): ${chronology.total_medical_specials:,.2f}
B. Future Medical & Economic Care: ${spec.total_economic_damages - chronology.total_medical_specials:,.2f}
C. General Damages (Physical Pain, Suffering, Loss of Life Enjoyment): ${chronology.total_medical_specials * spec.general_damages_multiplier:,.2f}

TOTAL ASSESSED DAMAGES: ${spec.total_settlement_demand:,.2f}

IV. POLICY LIMIT SETTLEMENT DEMAND
In light of the clear liability and severe, permanent damages documented above, our client hereby demands the full applicable policy limit of ${spec.policy_limit_demand:,.2f} in full and final satisfaction of all claims.

This offer shall remain open for {spec.settlement_deadline_days} days from receipt of this correspondence.

Sincerely,

SENIOR TRIAL COUNSEL
Litigation Practice Group
Enclosures: Certified Medical Records & Itemized Chronology
"""
        return letter_template.strip()
