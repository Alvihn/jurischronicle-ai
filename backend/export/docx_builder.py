"""
Legal Word (.docx) Document Publishing Engine.
Formats Demand Letters and Medical Chronologies with 1-inch margins, a legal caption
block, and a styled chronology table.
"""

from typing import Dict, Any, List, Optional
import io
from docx import Document
from docx.shared import Inches, Pt
from docx.enum.text import WD_ALIGN_PARAGRAPH


class LegalDocxBuilder:
    """
    Builds clean, professional .docx files with 1-inch margins,
    single line spacing, legal caption blocks, and styled chronology tables.
    """

    CHRONOLOGY_HEADERS = ["Date of Service", "Provider / Facility", "Treatment & Findings", "Billed", "Source"]

    @classmethod
    def build_demand_letter_docx(
        cls,
        spec: Dict[str, Any],
        chronology_events: List[Dict[str, Any]],
        total_specials: float,
        letter_text: Optional[str] = None
    ) -> bytes:
        """
        Generates binary bytes for a .docx demand letter. The drafted letter body (minus its
        markdown table) is followed by an itemized chronology table appendix.
        """
        document = Document()
        for section in document.sections:
            section.top_margin = section.bottom_margin = Inches(1)
            section.left_margin = section.right_margin = Inches(1)

        normal = document.styles["Normal"]
        normal.font.name = "Times New Roman"
        normal.font.size = Pt(12)

        title = document.add_paragraph()
        title.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = title.add_run(f"LEGAL DEMAND PACKAGE - {spec.get('case_id', 'CASE')}")
        run.bold = True

        # Markdown table rows are rendered as a real table below instead
        for line in (letter_text or "").splitlines():
            if line.strip().startswith("|"):
                continue
            document.add_paragraph(line)

        document.add_page_break()
        document.add_heading("Appendix A - Itemized Medical Chronology", level=2)
        table = document.add_table(rows=1, cols=len(cls.CHRONOLOGY_HEADERS))
        table.style = "Table Grid"
        for cell, header in zip(table.rows[0].cells, cls.CHRONOLOGY_HEADERS):
            cell.text = header
            cell.paragraphs[0].runs[0].bold = True

        for evt in chronology_events:
            citation = evt.get("citation") or {}
            row = table.add_row().cells
            row[0].text = str(evt.get("treatment_date", ""))
            row[1].text = f"{evt.get('provider_name', '')}\n{evt.get('facility_name', '')}"
            row[2].text = str(evt.get("clinical_narrative", ""))[:500]
            row[3].text = f"${float(evt.get('billed_amount') or 0):,.2f}"
            row[4].text = f"{citation.get('document_name', '')} p.{citation.get('page_number', '')}"

        total_row = table.add_row().cells
        total_row[2].text = "TOTAL MEDICAL SPECIALS"
        total_row[3].text = f"${total_specials:,.2f}"
        for cell in (total_row[2], total_row[3]):
            cell.paragraphs[0].runs[0].bold = True

        buffer = io.BytesIO()
        document.save(buffer)
        return buffer.getvalue()
