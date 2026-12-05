"""
Multi-modal OCR Routing and Text Layer Detection Pipeline.
Handles scanned, messy, or native-digital multi-hundred-page legal and medical PDFs.

OCR runs locally (RapidOCR / ONNX Runtime, models bundled with the package), so page
images never leave this machine. Only the redacted text that comes out of this stage is
ever sent to an external LLM provider.

LOCAL_OCR: rapidocr (default) | off
OCR_DPI:   render resolution for OCR (default 200)
"""

import io
import os
import re
from functools import lru_cache
from typing import Dict, Any, List, Optional
from dataclasses import dataclass


@dataclass
class ExtractedPage:
    page_number: int
    text: str
    confidence: float
    is_scanned: bool
    bounding_boxes: List[Dict[str, Any]]
    metadata: Dict[str, Any]


@lru_cache(maxsize=1)
def _rapidocr_engine():
    from rapidocr_onnxruntime import RapidOCR
    return RapidOCR()


def local_ocr_engine_name() -> Optional[str]:
    engine = os.getenv("LOCAL_OCR", "rapidocr").strip().lower()
    return None if engine in ("off", "none", "") else engine


class OCRRouter:
    """
    Routes PDF pages between fast native text extraction and local computer-vision OCR.
    """

    def __init__(self, ocr_engine: Optional[str] = "auto", dpi: Optional[int] = None):
        self.ocr_engine = local_ocr_engine_name() if ocr_engine == "auto" else ocr_engine
        # 200 DPI keeps every line of typical records at half the cost of 300; 150 starts dropping lines
        self.dpi = dpi or int(os.getenv("OCR_DPI", "200"))
        self.min_native_char_density = 50  # Characters per page to classify as digital

    def assess_page_type(self, raw_page_text: str) -> bool:
        """
        Determines whether a page contains native digital text or is a scanned raster image.
        Returns True if scanned (needs vision OCR), False if digital.
        """
        clean_text = re.sub(r'\s+', '', raw_page_text)
        # If character density is below threshold, treat page as scanned or low-quality
        return len(clean_text) < self.min_native_char_density

    def _ocr_page(self, pdf_bytes: bytes, page_index: int) -> ExtractedPage:
        import pypdfium2 as pdfium

        document = pdfium.PdfDocument(io.BytesIO(pdf_bytes))
        try:
            image = document[page_index].render(scale=self.dpi / 72).to_numpy()
        finally:
            document.close()

        if float(image.std()) < 1.0:  # uniform page: nothing to read
            results = []
        else:
            results, _ = _rapidocr_engine()(image)
            results = results or []
        lines = [text for _box, text, _score in results]
        scores = [float(score) for _box, _text, score in results]
        return ExtractedPage(
            page_number=page_index + 1,
            text="\n".join(lines),
            confidence=round(sum(scores) / len(scores), 3) if scores else 0.0,
            is_scanned=True,
            bounding_boxes=[{"text": text, "bbox": [[round(x), round(y)] for x, y in box]}
                            for box, text, _score in results],
            metadata={"source_layer": "local_ocr", "engine": self.ocr_engine, "dpi": self.dpi},
        )

    def extract_page(self, page_index: int, pdf_bytes: bytes, page_text: Optional[str] = None) -> ExtractedPage:
        """
        Executes hybrid extraction for a single page of `pdf_bytes`.
        """
        if not self.assess_page_type(page_text or ""):
            return ExtractedPage(
                page_number=page_index + 1,
                text=(page_text or "").strip(),
                confidence=0.99,
                is_scanned=False,
                bounding_boxes=[],
                metadata={"source_layer": "pdf_native_text"}
            )

        if not self.ocr_engine:
            return ExtractedPage(
                page_number=page_index + 1,
                text=(page_text or "").strip(),
                confidence=0.0,
                is_scanned=True,
                bounding_boxes=[],
                metadata={"source_layer": "none", "needs_ocr": True, "reason": "No text layer and LOCAL_OCR=off"}
            )

        return self._ocr_page(pdf_bytes, page_index)
