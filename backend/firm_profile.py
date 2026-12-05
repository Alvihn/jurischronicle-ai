"""
Per-tenant firm profile: letterhead details and the attorneys who sign demand letters.
Stored encrypted like every other store value; it holds no PHI, so it outlives the 7-day case window.
"""

from datetime import datetime, timezone
from typing import Any, Dict

from backend.store import get_store

PROFILE_TTL_SECONDS = 5 * 365 * 24 * 3600  # refreshed on every save

EMPTY_PROFILE: Dict[str, Any] = {
    "firmName": "",
    "tagline": "Attorneys at Law",
    "address": "",
    "phone": "",
    "email": "",
    "website": "",
    "attorneys": [],
    "defaultAttorneyId": None,
    "signatureRole": "Counsel for Plaintiff",
    "defaultEnclosures": "",
    "updatedAt": None,
    "updatedBy": None,
}


class ProfileError(ValueError):
    pass


def _key(tenant_id: str) -> str:
    return f"settings:firm:{tenant_id}"


def get_firm_profile(tenant_id: str) -> Dict[str, Any]:
    return {**EMPTY_PROFILE, **(get_store().get(_key(tenant_id)) or {})}


def save_firm_profile(tenant_id: str, actor: str, profile: Dict[str, Any]) -> Dict[str, Any]:
    attorney_ids = [a["id"] for a in profile.get("attorneys", [])]
    if len(set(attorney_ids)) != len(attorney_ids):
        raise ProfileError("Each attorney needs a unique id.")
    default_id = profile.get("defaultAttorneyId")
    if default_id and default_id not in attorney_ids:
        raise ProfileError("The default attorney must be one of the listed attorneys.")
    if not default_id and attorney_ids:
        profile["defaultAttorneyId"] = attorney_ids[0]

    record = {
        **EMPTY_PROFILE,
        **profile,
        "updatedAt": datetime.now(timezone.utc).replace(tzinfo=None).isoformat(),
        "updatedBy": actor,
    }
    get_store().put(_key(tenant_id), record, PROFILE_TTL_SECONDS)
    return record
