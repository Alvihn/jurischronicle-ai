"""
Provider-Agnostic LLM Access Layer.
Selects Gemini, Anthropic (Claude), or any OpenAI-compatible endpoint from environment
configuration, and exposes the two operations the pipeline needs: JSON extraction and
scanned-page transcription.

Environment:
  LLM_PROVIDER   gemini | anthropic | openai | none   (default: auto-detect from keys)
  LLM_API_KEY    key for the selected provider (overrides the provider-specific vars)
  LLM_MODEL      model id (default depends on provider, see DEFAULT_MODELS)
  LLM_BASE_URL   custom endpoint, e.g. Ollama / Groq / OpenRouter / Azure / a proxy
  LLM_EFFORT     Claude effort level (low | medium | high | xhigh | max)

Provider-specific key fallbacks: GEMINI_API_KEY / GOOGLE_API_KEY, ANTHROPIC_API_KEY,
OPENAI_API_KEY.
"""

import os
from functools import lru_cache
from typing import Optional, Protocol

DEFAULT_MODELS = {
    "gemini": "gemini-2.5-flash",
    "anthropic": "claude-opus-5-5",
    "openai": "gpt-4.1-mini",
}

PROVIDER_KEY_VARS = {
    "anthropic": ("ANTHROPIC_API_KEY",),
    "openai": ("OPENAI_API_KEY",),
    "gemini": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
}

# Claude models that accept server-side refusal fallbacks (`fallbacks: "default"`)
CLAUDE_SERVER_FALLBACK_MODELS = {"claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-sonnet-5-5"}
# Claude models whose effort default should be set explicitly
CLAUDE_EFFORT_MODELS = CLAUDE_SERVER_FALLBACK_MODELS | {"claude-haiku-5-5", "claude-fable-5", "claude-sonnet-5"}

PLACEHOLDER_KEYS = {"", "MY_GEMINI_API_KEY", "MY_API_KEY"}


class LLMError(RuntimeError):
    """Raised when a provider returns no usable output (refusal, truncation, empty)."""


class LLMClient(Protocol):
    provider: str
    model: str

    def complete_json(self, system: str, prompt: str) -> str: ...



class GeminiClient:
    provider = "gemini"

    def __init__(self, api_key: str, model: str, base_url: Optional[str] = None):
        from google import genai
        from google.genai import types

        self._types = types
        http_options = types.HttpOptions(base_url=base_url) if base_url else None
        self._client = genai.Client(api_key=api_key, http_options=http_options)
        self.model = model

    def _generate(self, contents, system: Optional[str], json_mode: bool) -> str:
        config = self._types.GenerateContentConfig(
            system_instruction=system,
            response_mime_type="application/json" if json_mode else None,
            temperature=0,
        )
        response = self._client.models.generate_content(model=self.model, contents=contents, config=config)
        if not response.text:
            raise LLMError("Gemini returned an empty response.")
        return response.text

    def complete_json(self, system: str, prompt: str) -> str:
        return self._generate(prompt, system, json_mode=True)



class AnthropicClient:
    provider = "anthropic"

    def __init__(self, api_key: str, model: str, base_url: Optional[str] = None):
        import anthropic

        self._client = anthropic.Anthropic(api_key=api_key, base_url=base_url)
        self._uses_first_party_api = base_url is None
        self.model = model

    def _create(self, system: Optional[str], content) -> str:
        kwargs = {
            "model": self.model,
            "max_tokens": 16000,
            "messages": [{"role": "user", "content": content}],
        }
        if system:
            kwargs["system"] = system
        effort = os.getenv("LLM_EFFORT") or ("medium" if self.model in CLAUDE_EFFORT_MODELS else None)
        if effort:
            kwargs["output_config"] = {"effort": effort}

        if self.model in CLAUDE_SERVER_FALLBACK_MODELS and self._uses_first_party_api:
            response = self._client.beta.messages.create(
                betas=["server-side-fallback-2026-07-01"], fallbacks="default", **kwargs
            )
        else:
            response = self._client.messages.create(**kwargs)

        if response.stop_reason == "refusal":
            raise LLMError(f"Claude declined the request (request_id={response._request_id}).")
        if response.stop_reason == "max_tokens":
            raise LLMError("Claude output was truncated at max_tokens.")
        text = "".join(block.text for block in response.content if block.type == "text")
        if not text.strip():
            raise LLMError("Claude returned no text content.")
        return text

    def complete_json(self, system: str, prompt: str) -> str:
        return self._create(system, prompt)



class OpenAICompatibleClient:
    """OpenAI, or any server speaking the OpenAI Chat Completions API (Ollama, Groq, OpenRouter, vLLM...)."""

    provider = "openai"

    def __init__(self, api_key: str, model: str, base_url: Optional[str] = None):
        import openai

        self._openai = openai
        self._client = openai.OpenAI(api_key=api_key or "not-needed", base_url=base_url)
        self.model = model

    def _create(self, messages, json_mode: bool) -> str:
        kwargs = {"model": self.model, "messages": messages, "temperature": 0}
        if json_mode:
            try:
                response = self._client.chat.completions.create(response_format={"type": "json_object"}, **kwargs)
            except self._openai.BadRequestError:
                # Some OpenAI-compatible servers do not implement JSON mode
                response = self._client.chat.completions.create(**kwargs)
        else:
            response = self._client.chat.completions.create(**kwargs)

        choice = response.choices[0]
        if choice.finish_reason == "length":
            raise LLMError("Model output was truncated (finish_reason=length).")
        if not choice.message.content:
            raise LLMError("Model returned an empty response.")
        return choice.message.content

    def complete_json(self, system: str, prompt: str) -> str:
        messages = [{"role": "system", "content": system}, {"role": "user", "content": prompt}]
        return self._create(messages, json_mode=True)


CLIENT_CLASSES = {
    "gemini": GeminiClient,
    "anthropic": AnthropicClient,
    "openai": OpenAICompatibleClient,
}


def _env_key(provider: str) -> str:
    explicit = os.getenv("LLM_API_KEY", "").strip()
    if explicit not in PLACEHOLDER_KEYS:
        return explicit
    for var in PROVIDER_KEY_VARS[provider]:
        value = os.getenv(var, "").strip()
        if value not in PLACEHOLDER_KEYS:
            return value
    return ""


def resolve_provider() -> str:
    """Returns the configured provider name, or 'none' for the deterministic rule-based extractor."""
    provider = os.getenv("LLM_PROVIDER", "").strip().lower()
    if provider in ("none", "rules", "rule-based", "off"):
        return "none"
    if provider:
        if provider not in CLIENT_CLASSES:
            raise ValueError(f"Unknown LLM_PROVIDER '{provider}'. Use one of: {', '.join(CLIENT_CLASSES)}, none.")
        return provider
    for candidate in ("anthropic", "openai", "gemini"):
        if _env_key(candidate):
            return candidate
    return "none"


def build_llm_client(provider: str, api_key: str = "", model: str = "",
                     base_url: Optional[str] = None) -> Optional[LLMClient]:
    """Builds a client from explicit settings (server env or a tenant's own key)."""
    provider = (provider or "").strip().lower()
    if provider in ("", "none"):
        return None
    if provider not in CLIENT_CLASSES:
        raise ValueError(f"Unknown LLM provider '{provider}'. Use one of: {', '.join(CLIENT_CLASSES)}, none.")
    # Local OpenAI-compatible servers (e.g. Ollama) need no key; hosted providers do
    if not api_key and not (provider == "openai" and base_url):
        raise ValueError(f"LLM provider {provider} needs an API key.")
    return CLIENT_CLASSES[provider](api_key=api_key, model=model.strip() or DEFAULT_MODELS[provider],
                                    base_url=base_url or None)


@lru_cache(maxsize=1)
def get_llm_client() -> Optional[LLMClient]:
    """Builds the server's default client once per process. Returns None when no provider is configured."""
    provider = resolve_provider()
    if provider == "none":
        return None
    api_key = _env_key(provider)
    base_url = os.getenv("LLM_BASE_URL", "").strip() or None
    if not api_key and not (provider == "openai" and base_url):
        raise ValueError(f"LLM_PROVIDER={provider} but no API key found (set LLM_API_KEY or {PROVIDER_KEY_VARS[provider][0]}).")
    return build_llm_client(provider, api_key, os.getenv("LLM_MODEL", ""), base_url)


def describe_llm() -> dict:
    try:
        client = get_llm_client()
    except ValueError as exc:
        return {"provider": os.getenv("LLM_PROVIDER"), "model": None, "mode": "misconfigured", "error": str(exc)}
    if client is None:
        return {"provider": "none", "model": None, "mode": "rule-based extraction"}
    return {"provider": client.provider, "model": client.model, "mode": "llm extraction"}
