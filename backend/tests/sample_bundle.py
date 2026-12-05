"""
Builds a small synthetic medical records bundle (fictional patient) for tests and local smoke runs.
Page 4 is a scanned image with no text layer (exercises local OCR); page 5 is blank.
"""

import io

from fpdf import FPDF
from PIL import Image, ImageDraw, ImageFont

PATIENT_NAME = "Marcus Vance"
PATIENT_SSN = "512-44-9031"

SAMPLE_PAGES = [
    f"""EMERGENCY DEPARTMENT RECORD
Date of Service: 03/14/2024
Provider: Dr. Gregory Vance, MD
Facility: St. Jude Memorial Hospital
Patient: {PATIENT_NAME}   MRN: STJ-0048213   SSN: {PATIENT_SSN}
Chief complaint: rear-end motor vehicle collision, severe neck pain and headache.
Diagnosis (ICD-10): S13.4XXA, S06.0X1A
CPT 99285 Level 5 ED evaluation $4,850.00
CPT 70450 CT head without contrast $2,100.00
Total Billed: $6,950.00""",
    """RADIOLOGY REPORT
Date of Service: 2024-03-21
Provider: Dr. Priya Raman, MD
Facility: Westside Imaging Center
MRI cervical spine shows C5-C6 disc herniation with left foraminal narrowing.
Diagnosis: M50.121
CPT 72141 MRI cervical spine without contrast $3,200.00""",
    """PHYSICAL THERAPY EVALUATION
Date of Service: 2024-04-02
Therapist: Jordan Lee, DPT
Facility: Motion Rehab Clinic
Therapeutic exercise and manual therapy for cervical strain. Contact 555-201-8890.
Diagnosis: S13.4XXA
CPT 97161 PT evaluation $350.00
CPT 97110 Therapeutic exercise $180.00

Date of Service: 2024-04-09
Therapist: Jordan Lee, DPT
Facility: Motion Rehab Clinic
Follow-up session, range of motion improving.
CPT 97110 Therapeutic exercise $180.00""",
]

SCANNED_PAGE_LINES = [
    "ORTHOPEDIC CONSULTATION",
    "Date of Service: 2024-04-16",
    "Provider: Dr. Alan Brooks, MD",
    "Facility: Bayview Orthopedics",
    f"Patient: {PATIENT_NAME}  SSN: {PATIENT_SSN}",
    "Persistent left arm radiculopathy.",
    "CPT 99204 New patient consult $425.00",
]

EXPECTED_TEXT_LAYER_TOTAL = 6950.00 + 3200.00 + 530.00 + 180.00
EXPECTED_TOTAL = EXPECTED_TEXT_LAYER_TOTAL + 425.00


def scanned_page_image() -> Image.Image:
    """The orthopedic consult as a letter-size scan at 200 DPI (no text layer)."""
    image = Image.new("L", (1700, 2200), 255)
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=44)
    for i, line in enumerate(SCANNED_PAGE_LINES):
        draw.text((120, 160 + i * 90), line, fill=0, font=font)
    return image


def _scanned_page_png() -> bytes:
    image = scanned_page_image()
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def build_sample_pdf(include_scanned_page: bool = True) -> bytes:
    pdf = FPDF()
    pdf.set_font("Helvetica", size=11)
    for text in SAMPLE_PAGES:
        pdf.add_page()
        pdf.multi_cell(0, 6, text)
    if include_scanned_page:
        pdf.add_page()
        pdf.image(io.BytesIO(_scanned_page_png()), x=0, y=0, w=pdf.w, h=pdf.h)
    pdf.add_page()  # blank
    return bytes(pdf.output())


if __name__ == "__main__":
    import sys
    out = sys.argv[1] if len(sys.argv) > 1 else "sample_bundle.pdf"
    with open(out, "wb") as f:
        f.write(build_sample_pdf())
    print(f"Wrote {out}")
