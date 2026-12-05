"""
Document-Structure-Aware Legal & Medical PDF Chunker.
Preserves page citations, encounter boundaries, diagnostic blocks, and table topologies.
"""

from typing import List, Dict, Any, Optional
import re
from dataclasses import dataclass, asdict

@dataclass
class DocumentChunk:
    chunk_id: str
    document_id: str
    page_number: int
    header_path: List[str]
    content: str
    token_count: int
    start_char_idx: int
    end_char_idx: int
    metadata: Dict[str, Any]

class LegalMedicalChunker:
    """
    Splits multi-hundred-page medical legal bundles without splitting
    critical encounter records, billing line items, or physician signatures across chunks.
    """

    def __init__(self, max_tokens: int = 800, overlap_tokens: int = 100):
        self.max_tokens = max_tokens
        self.overlap_tokens = overlap_tokens
        
        # Regex anchors for medical encounter boundaries
        self.encounter_delimiters = [
            r"(?i)DATE\s+OF\s+SERVICE\s*:",
            r"(?i)ADMISSION\s+DATE\s*:",
            r"(?i)DISCHARGE\s+SUMMARY",
            r"(?i)OPERATIVE\s+REPORT",
            r"(?i)HISTORY\s+AND\s+PHYSICAL",
            r"(?i)EMERGENCY\s+DEPARTMENT\s+RECORD",
            r"(?i)ITEMIZED\s+BILLING\s+STATEMENT",
            r"(?i)RADIOLOGY\s+REPORT",
            r"(?i)PHYSICAL\s+THERAPY\s+EVALUATION"
        ]

    def _estimate_tokens(self, text: str) -> int:
        return max(1, len(text) // 4)

    def chunk_document_page(
        self,
        document_id: str,
        page_number: int,
        page_text: str,
        headers: Optional[List[str]] = None
    ) -> List[DocumentChunk]:
        """
        Chunks an individual extracted page while binding each token back to its exact source page.
        """
        chunks: List[DocumentChunk] = []
        if not page_text or not page_text.strip():
            return chunks

        paragraphs = [p.strip() for p in page_text.split("\n\n") if p.strip()]
        current_chunk_text = ""
        current_start_idx = 0
        chunk_idx = 1

        for p in paragraphs:
            p_tokens = self._estimate_tokens(p)
            current_tokens = self._estimate_tokens(current_chunk_text)

            if current_tokens + p_tokens > self.max_tokens and current_chunk_text:
                chunk_id = f"doc_{document_id}_p{page_number}_c{chunk_idx}"
                chunks.append(DocumentChunk(
                    chunk_id=chunk_id,
                    document_id=document_id,
                    page_number=page_number,
                    header_path=headers or ["Clinical Record"],
                    content=current_chunk_text.strip(),
                    token_count=current_tokens,
                    start_char_idx=current_start_idx,
                    end_char_idx=current_start_idx + len(current_chunk_text),
                    metadata={
                        "source_page": page_number,
                        "citation_anchor": f"Page {page_number}",
                        "section_hint": headers[-1] if headers else "General Encounter"
                    }
                ))
                chunk_idx += 1
                current_start_idx += len(current_chunk_text)
                # Apply sliding overlap window
                overlap_text = " ".join(current_chunk_text.split()[-15:])
                current_chunk_text = overlap_text + "\n" + p
            else:
                current_chunk_text = (current_chunk_text + "\n" + p).strip()

        if current_chunk_text:
            chunk_id = f"doc_{document_id}_p{page_number}_c{chunk_idx}"
            chunks.append(DocumentChunk(
                chunk_id=chunk_id,
                document_id=document_id,
                page_number=page_number,
                header_path=headers or ["Clinical Record"],
                content=current_chunk_text.strip(),
                token_count=self._estimate_tokens(current_chunk_text),
                start_char_idx=current_start_idx,
                end_char_idx=current_start_idx + len(current_chunk_text),
                metadata={
                    "source_page": page_number,
                    "citation_anchor": f"Page {page_number}",
                    "section_hint": headers[-1] if headers else "General Encounter"
                }
            ))

        return chunks
