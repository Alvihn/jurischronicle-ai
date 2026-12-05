import base64
import json
import os

import pytest

os.environ["JC_DISABLE_DOTENV"] = "1"

from backend import llm as llm_module
from backend import security, store

KEY_A = "test-key-tenant-a"
KEY_B = "test-key-tenant-b"
API_KEYS = {KEY_A: {"tenant": "tenant-a", "actor": "Alex Attorney, Esq."},
            KEY_B: {"tenant": "tenant-b", "actor": "Blake Barrister"}}
AUTH_A = {"X-API-Key": KEY_A}
AUTH_B = {"Authorization": f"Bearer {KEY_B}"}


def reset_caches():
    security.reset_security_caches()
    store.get_store.cache_clear()
    llm_module.get_llm_client.cache_clear()


@pytest.fixture(autouse=True)
def isolated_env(monkeypatch, tmp_path):
    for var in list(os.environ):
        if var.startswith(("LLM_", "ANTHROPIC_", "OPENAI_", "GEMINI_", "GOOGLE_API", "REDIS_", "STORE_", "PIPELINE_")):
            monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("API_KEYS", json.dumps(API_KEYS))
    monkeypatch.setenv("DATA_ENCRYPTION_KEY", base64.b64encode(b"k" * 32).decode())
    monkeypatch.setenv("STORE_BACKEND", "memory")
    monkeypatch.setenv("PIPELINE_MODE", "inline")
    monkeypatch.setenv("LLM_PROVIDER", "none")
    monkeypatch.setenv("UPLOAD_DIR", str(tmp_path / "uploads"))
    reset_caches()
    yield
    reset_caches()


@pytest.fixture
def client():
    from fastapi.testclient import TestClient
    from backend.api.main import app
    with TestClient(app) as test_client:
        yield test_client
