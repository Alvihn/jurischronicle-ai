"""
Authentication, Encryption-at-Rest, and Hashing Primitives.

Environment:
  API_KEYS             JSON object mapping API key -> {"tenant": "...", "actor": "..."}
  DATA_ENCRYPTION_KEY  base64-encoded 32-byte key for AES-256-GCM encryption at rest

Run `python -m backend.scripts.init_env` to generate both into .env.local.
"""

import base64
import hashlib
import hmac
import json
import os
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Dict, Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException, Request, status

ENVELOPE_VERSION = b"JC1"
NONCE_BYTES = 12
GENESIS_HASH = "0" * 64


class ConfigurationError(RuntimeError):
    pass


# --- Authentication -----------------------------------------------------------

@dataclass(frozen=True)
class Principal:
    tenant_id: str
    actor: str


@lru_cache(maxsize=1)
def _api_keys() -> Dict[str, Principal]:
    raw = os.getenv("API_KEYS", "").strip()
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return {key: Principal(tenant_id=v["tenant"], actor=v["actor"]) for key, v in parsed.items()}
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise ConfigurationError('API_KEYS must be JSON like {"<key>": {"tenant": "...", "actor": "..."}}') from exc


def reset_security_caches() -> None:
    _api_keys.cache_clear()
    _aesgcm.cache_clear()


def authenticate(request: Request) -> Principal:
    """FastAPI dependency: resolves the caller from `X-API-Key` or `Authorization: Bearer <key>`."""
    presented = request.headers.get("X-API-Key", "")
    auth_header = request.headers.get("Authorization", "")
    if not presented and auth_header.lower().startswith("bearer "):
        presented = auth_header[7:].strip()

    if presented:
        for key, principal in _api_keys().items():
            if hmac.compare_digest(presented.encode(), key.encode()):
                request.state.principal = principal
                return principal
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Missing or invalid API key.",
        headers={"WWW-Authenticate": "Bearer"},
    )


# --- Encryption at rest -------------------------------------------------------

@lru_cache(maxsize=1)
def _aesgcm() -> AESGCM:
    raw = os.getenv("DATA_ENCRYPTION_KEY", "").strip()
    if not raw:
        raise ConfigurationError("DATA_ENCRYPTION_KEY is not set (run `python -m backend.scripts.init_env`).")
    try:
        key = base64.b64decode(raw, validate=True)
    except ValueError as exc:
        raise ConfigurationError("DATA_ENCRYPTION_KEY must be base64.") from exc
    if len(key) != 32:
        raise ConfigurationError("DATA_ENCRYPTION_KEY must decode to exactly 32 bytes (AES-256).")
    return AESGCM(key)


def encrypt_bytes(plaintext: bytes, context: str) -> bytes:
    """AES-256-GCM. `context` is bound as associated data, so a ciphertext only decrypts under its own record name."""
    nonce = os.urandom(NONCE_BYTES)
    return ENVELOPE_VERSION + nonce + _aesgcm().encrypt(nonce, plaintext, context.encode())


def decrypt_bytes(envelope: bytes, context: str) -> bytes:
    if not envelope.startswith(ENVELOPE_VERSION):
        raise ValueError("Unrecognized ciphertext envelope.")
    nonce = envelope[len(ENVELOPE_VERSION):len(ENVELOPE_VERSION) + NONCE_BYTES]
    return _aesgcm().decrypt(nonce, envelope[len(ENVELOPE_VERSION) + NONCE_BYTES:], context.encode())


def encrypt_json(value: Any, context: str) -> bytes:
    return encrypt_bytes(json.dumps(value, separators=(",", ":")).encode(), context)


def decrypt_json(envelope: bytes, context: str) -> Any:
    return json.loads(decrypt_bytes(envelope, context))


def validate_configuration() -> None:
    """Fails fast at startup instead of on the first request."""
    _aesgcm()
    if not _api_keys():
        raise ConfigurationError("API_KEYS is not set; every request would be rejected (run `python -m backend.scripts.init_env`).")


# --- Hashing ------------------------------------------------------------------

def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


AUDIT_HASH_FIELDS = (
    "auditId", "timestamp", "actionType", "actor", "targetEntityId", "targetDescription", "summary",
)
AUDIT_DETAIL_FIELDS = ("fieldName", "previousValue", "newValue", "legalRationale")


def audit_canonical_string(entry: Dict[str, Any], previous_hash: str) -> str:
    """
    Canonical form hashed for the audit chain. Mirrored exactly by
    src/utils/auditTrail.ts so the browser can verify the server's chain.
    """
    details = entry.get("details") or {}
    parts = [previous_hash]
    parts += [str(entry.get(f, "")) for f in AUDIT_HASH_FIELDS]
    parts += [str(details.get(f, "") if details.get(f) is not None else "") for f in AUDIT_DETAIL_FIELDS]
    return "\n".join(parts)


def audit_entry_hash(entry: Dict[str, Any], previous_hash: str) -> str:
    return "sha256:" + sha256_hex(audit_canonical_string(entry, previous_hash).encode("utf-8"))


def verify_audit_chain(entries: list) -> Dict[str, Any]:
    """Recomputes the hash chain (oldest first). Returns the first broken entry, if any."""
    previous = GENESIS_HASH
    for index, entry in enumerate(entries):
        expected = audit_entry_hash(entry, previous)
        if entry.get("previousHash") != previous or entry.get("integrityHash") != expected:
            return {"valid": False, "entries": len(entries), "broken_at": index, "audit_id": entry.get("auditId")}
        previous = expected[len("sha256:"):]
    return {"valid": True, "entries": len(entries), "broken_at": None, "head": previous}
