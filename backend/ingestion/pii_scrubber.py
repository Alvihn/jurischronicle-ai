"""
HIPAA-Aligned Ingestion PII & PHI Scrubber.
Detects and scrubs high-risk identifiers (SSN, MRN, Insurance Policy IDs, Credit Cards)
before transmission to ephemeral LLM inference.
"""

import re
from typing import Dict, Any, List, Optional, Tuple

class PIIScrubber:
    """
    HIPAA Safe Harbor De-identification and Redaction Engine.
    Detects Direct Identifiers while preserving clinically relevant narrative facts.
    """

    PATTERNS = {
        "SSN": r"\b(?!000|666|9\d{2})\d{3}[- ]?(?!00)\d{2}[- ]?(?!0000)\d{4}\b",
        "PHONE": r"\b(?:\+?1[-. ]?)?\(?([0-9]{3})\)?[-. ]?([0-9]{3})[-. ]?([0-9]{4})\b",
        "EMAIL": r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,7}\b",
        "MRN": r"(?i)\b(?:MRN|Medical Record No|Patient ID)\s*[:#]\s*([A-Z0-9-]{6,14})\b",
        "POLICY_ID": r"(?i)\b(?:Policy|Claim|Member ID)\s*[:#]\s*([A-Z0-9-]{8,18})\b",
        "CREDIT_CARD": r"\b(?:\d{4}[- ]?){3}\d{4}\b",
        "DOB": r"(?i)\b(?:DOB|D\.O\.B\.|Date of Birth|Birth ?date)\s*[:#]?\s*(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})",
        "ADDRESS": r"\b\d{1,6}\s+(?:[A-Z][a-z]+\s){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Court|Ct|Way|Place|Pl|Terrace|Circle)\b\.?"
    }

    @staticmethod
    def name_patterns(full_name: str) -> List[str]:
        """Regexes for a known person's name as "First Last", "First M. Last", and "Last, First"."""
        parts = [p for p in re.split(r"\s+", full_name.strip()) if p]
        if len(parts) < 2:
            return [rf"(?i)\b{re.escape(parts[0])}\b"] if parts else []
        first, last = re.escape(parts[0]), re.escape(parts[-1])
        return [
            rf"(?i)\b{last},\s*{first}(?:\s+(?-i:[A-Z][a-z]*\.?))?(?![\w])",
            rf"(?i)\b{first}(?:\s+(?-i:[A-Z][a-z]*\.?))?\s+{last}\b",
        ]

    @classmethod
    def scan_for_pii(cls, text: str) -> List[Dict[str, Any]]:
        """
        Scans text and returns detected PII occurrences without altering the text.
        """
        findings = []
        for pii_type, pattern in cls.PATTERNS.items():
            for match in re.finditer(pattern, text):
                findings.append({
                    "type": pii_type,
                    "matched_text": match.group(0),
                    "start": match.start(),
                    "end": match.end(),
                    "snippet": text[max(0, match.start() - 20): min(len(text), match.end() + 20)]
                })
        return findings

    @classmethod
    def redact(cls, text: str, placeholder_style: str = "bracketed", known_names: Optional[List[str]] = None) -> Tuple[str, int]:
        """
        Redacts detected PII tokens with safe placeholders like [SSN_REDACTED].
        `known_names` (e.g. the patient) are redacted wherever they appear.
        """
        redacted = text
        total_redactions = 0
        for name in known_names or []:
            placeholder = "[NAME_REDACTED]" if placeholder_style == "bracketed" else "██████"
            for pattern in cls.name_patterns(name):
                redacted, count = re.subn(pattern, placeholder, redacted)
                total_redactions += count
        for pii_type, pattern in cls.PATTERNS.items():
            placeholder = f"[{pii_type}_REDACTED]" if placeholder_style == "bracketed" else "██████"
            new_text, count = re.subn(pattern, placeholder, redacted)
            redacted = new_text
            total_redactions += count
        return redacted, total_redactions
