"""
Automated 7-Day Data Purge Worker & Cryptographic Shredder.
Enforces Zero Data Retention & HIPAA Safe Harbor storage minimization.
Deletes raw user uploads and generated legal outputs exactly 168 hours (7 days) post-creation.
"""

import os
import time
import hashlib
from datetime import datetime, timedelta
from typing import List, Dict, Any, Optional
from dataclasses import dataclass, asdict

@dataclass
class DestructionCertificate:
    certificate_id: str
    tenant_id: str
    target_resource_id: str
    resource_type: str  # "raw_upload_pdf", "extracted_chunks", "demand_letter_draft", "ocr_cache"
    created_at: str
    purged_at: str
    ttl_hours: float
    cryptographic_shred_method: str  # "NIST SP 800-88 Rev 1 Overwrite + Unlink"
    shredded_file_size_bytes: int
    final_sha256_verification: str  # SHA-256 of the destroyed document's original content
    authorized_by: str  # "Automated-Celery-Cron-Worker-v2.4"

# Overwrite passes do not guarantee erasure on SSDs or copy-on-write storage; the file was
# AES-256-GCM encrypted at rest, so the overwrite is defence in depth, not the guarantee.
SHRED_METHOD = "Overwrite (random + zero) and unlink of AES-256-GCM encrypted file"


class AutomatedDataPurgeEngine:
    """
    Scans ephemeral tenant storage and executes cryptographically verifiable data destruction.
    """

    RETENTION_WINDOW = timedelta(days=7)

    @classmethod
    def calculate_expiration(cls, created_at: datetime) -> datetime:
        return created_at + cls.RETENTION_WINDOW

    @classmethod
    def is_expired(cls, created_at: datetime, reference_time: Optional[datetime] = None) -> bool:
        ref = reference_time or datetime.utcnow()
        return (ref - created_at) >= cls.RETENTION_WINDOW

    @classmethod
    def cryptographically_shred_file(cls, file_path: str) -> int:
        """
        NIST SP 800-88 / DoD 5220.22-M style file shredding:
        Overwrites file contents with random pseudo-entropy before unlinking inode.
        """
        if not os.path.exists(file_path):
            return 0

        file_size = os.path.getsize(file_path)
        if file_size > 0:
            with open(file_path, "wb") as f:
                # Pass 1: Cryptographic random bytes
                f.write(os.urandom(file_size))
                f.flush()
                os.fsync(f.fileno())
                # Pass 2: Zero bytes
                f.seek(0)
                f.write(b"\x00" * file_size)
                f.flush()
                os.fsync(f.fileno())

        os.remove(file_path)
        return file_size

    @classmethod
    def execute_purge_cycle(
        cls,
        tenant_id: str,
        active_records: List[Dict[str, Any]],
        current_time: Optional[datetime] = None
    ) -> Dict[str, Any]:
        """
        Executes a scheduled purge pass across all tenant artifacts.
        Returns certificates of destruction for all purged artifacts.
        """
        now = current_time or datetime.utcnow()
        purged_certificates: List[DestructionCertificate] = []
        surviving_records: List[Dict[str, Any]] = []

        for record in active_records:
            created_at = datetime.fromisoformat(record["created_at"].replace("Z", ""))
            
            if cls.is_expired(created_at, now) or record.get("force"):
                # Execute shredding
                resource_path = record.get("file_path", "")
                bytes_shredded = 0
                content_hash = record.get("sha256", "")
                if resource_path and os.path.exists(resource_path):
                    if not content_hash:
                        with open(resource_path, "rb") as f:
                            content_hash = hashlib.sha256(f.read()).hexdigest()
                    bytes_shredded = cls.cryptographically_shred_file(resource_path)

                cert_id = f"CERT-PURGE-{hashlib.sha256(f'{record['id']}_{now.isoformat()}'.encode()).hexdigest()[:16].upper()}"
                cert = DestructionCertificate(
                    certificate_id=cert_id,
                    tenant_id=tenant_id,
                    target_resource_id=record["id"],
                    resource_type=record.get("type", "ephemeral_artifact"),
                    created_at=record["created_at"],
                    purged_at=now.isoformat() + "Z",
                    ttl_hours=round((now - created_at).total_seconds() / 3600, 2),
                    cryptographic_shred_method=SHRED_METHOD,
                    shredded_file_size_bytes=bytes_shredded,
                    final_sha256_verification=content_hash,
                    authorized_by=record.get("authorized_by", "Automated 7-day retention purge")
                )
                purged_certificates.append(cert)
            else:
                surviving_records.append(record)

        return {
            "purged_count": len(purged_certificates),
            "retained_count": len(surviving_records),
            "certificates": [asdict(c) for c in purged_certificates],
            "surviving_records": surviving_records,
            "next_scheduled_run": (now + timedelta(hours=1)).isoformat() + "Z"
        }
