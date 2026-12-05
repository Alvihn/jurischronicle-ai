"""
Per-tenant AI provider settings ("bring your own key").

A tenant may store its own provider, API key, model and (if the operator allows it) endpoint.
The key is encrypted at rest like every other store value and is never returned by the API;
only its last four characters are shown. Tenants without settings use the server default.

Operator switches:
  ALLOW_TENANT_LLM_KEYS=false       disables bring-your-own-key entirely (default: enabled)
  ALLOW_TENANT_LLM_BASE_URL=true    lets tenants set a custom endpoint (default: disabled, because it
                                    makes the server send redacted page text to a host the tenant chooses)
"""

import logging
import os
from datetime import datetime, timezone
from typing import Any, Dict, Optional
from urllib.parse import urlparse

from backend.llm import CLIENT_CLASSES, DEFAULT_MODELS, LLMClient, build_llm_client, describe_llm, get_llm_client
from backend.store import get_store

logger = logging.getLogger("tenant_settings")

SETTINGS_TTL_SECONDS = 365 * 24 * 3600  # refreshed on every save


class SettingsError(ValueError):
    pass


def _flag(name: str, default: bool) -> bool:
    value = os.getenv(name, "").strip().lower()
    return default if not value else value in ("1", "true", "yes", "on")


def byok_enabled() -> bool:
    return _flag("ALLOW_TENANT_LLM_KEYS", True)


def custom_base_url_enabled() -> bool:
    return _flag("ALLOW_TENANT_LLM_BASE_URL", False)


def _key(tenant_id: str) -> str:
    return f"settings:llm:{tenant_id}"


def _validate_base_url(url: str) -> str:
    url = url.strip()
    if not url:
        return ""
    if not custom_base_url_enabled():
        raise SettingsError("Custom endpoints are disabled on this server (ALLOW_TENANT_LLM_BASE_URL).")
    parsed = urlparse(url)
    loopback = parsed.hostname in ("localhost", "127.0.0.1", "::1")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and loopback):
        raise SettingsError("The endpoint must use https (plain http is allowed only for localhost).")
    if not parsed.hostname:
        raise SettingsError("The endpoint URL is not valid.")
    return url


def get_tenant_llm_settings(tenant_id: str) -> Optional[Dict[str, Any]]:
    return get_store().get(_key(tenant_id))


def save_tenant_llm_settings(tenant_id: str, actor: str, provider: str, api_key: Optional[str],
                             model: str = "", base_url: str = "") -> Dict[str, Any]:
    """`api_key=None` keeps the stored key (so the UI can change the model without re-entering it)."""
    if not byok_enabled():
        raise SettingsError("Bring-your-own-key is disabled on this server (ALLOW_TENANT_LLM_KEYS).")
    provider = provider.strip().lower()
    if provider not in (*CLIENT_CLASSES, "none"):
        raise SettingsError(f"Unknown provider '{provider}'. Use one of: {', '.join(CLIENT_CLASSES)}, none.")

    existing = get_tenant_llm_settings(tenant_id) or {}
    if api_key is None:
        # Reuse the stored key only for the same provider; a Gemini key is no use to Anthropic
        api_key = existing.get("api_key", "") if existing.get("provider") == provider else ""
    api_key = api_key.strip()
    base_url = _validate_base_url(base_url) if provider == "openai" else ""
    if base_url and base_url != existing.get("base_url") and api_key == existing.get("api_key"):
        # A stored key must not be redirected to a new host by someone who never saw it
        api_key = ""

    try:
        build_llm_client(provider, api_key, model, base_url)  # validates the combination without a network call
    except ValueError as exc:
        raise SettingsError(str(exc)) from exc

    record = {
        "provider": provider,
        "api_key": api_key,
        "model": model.strip(),
        "base_url": base_url,
        "updated_at": datetime.now(timezone.utc).replace(tzinfo=None).isoformat(),
        "updated_by": actor,
    }
    get_store().put(_key(tenant_id), record, SETTINGS_TTL_SECONDS)
    logger.info("LLM settings for tenant %s set to provider=%s by %s", tenant_id, provider, actor)
    return public_view(tenant_id)


def clear_tenant_llm_settings(tenant_id: str) -> Dict[str, Any]:
    get_store().delete(_key(tenant_id))
    return public_view(tenant_id)


def llm_for_tenant(tenant_id: str) -> Optional[LLMClient]:
    """The tenant's own client if configured, otherwise the server default."""
    settings = get_tenant_llm_settings(tenant_id) if byok_enabled() else None
    if not settings:
        return get_llm_client()
    base_url = settings.get("base_url") if custom_base_url_enabled() else ""
    return build_llm_client(settings["provider"], settings.get("api_key", ""), settings.get("model", ""), base_url)


def public_view(tenant_id: str) -> Dict[str, Any]:
    settings = get_tenant_llm_settings(tenant_id) if byok_enabled() else None
    key = (settings or {}).get("api_key", "")
    return {
        "source": "tenant" if settings else "server",
        "provider": settings["provider"] if settings else None,
        "model": (settings.get("model") or DEFAULT_MODELS.get(settings["provider"])) if settings else None,
        "baseUrl": (settings or {}).get("base_url") or None,
        "hasKey": bool(key),
        "keyHint": f"…{key[-4:]}" if len(key) >= 8 else ("set" if key else None),
        "updatedAt": (settings or {}).get("updated_at"),
        "updatedBy": (settings or {}).get("updated_by"),
        "serverDefault": describe_llm(),
        "byokEnabled": byok_enabled(),
        "customBaseUrlEnabled": custom_base_url_enabled(),
        "providers": sorted(CLIENT_CLASSES) + ["none"],
        "defaultModels": DEFAULT_MODELS,
    }
