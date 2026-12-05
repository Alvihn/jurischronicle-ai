import json

import pytest

from backend import llm as llm_module
from backend.agents.extraction_agent import MedicalExtractionAgent
from backend.security import decrypt_json, encrypt_json
from backend.store import RedisStore


class StubLLM:
    provider, model = "stub", "stub-model"

    def __init__(self, payload):
        self.payload = payload

    def complete_json(self, system, prompt):
        return "```json\n" + json.dumps(self.payload) + "\n```"


def test_llm_output_is_verified_against_source():
    page = "Date of Service: 2024-03-14\nCPT 99285 Level 5 ED evaluation $4,850.00"
    payload = {"events": [
        {"treatment_date": "2024-03-14", "provider_name": "Dr. A", "facility_name": "ED",
         "category": "Emergency Care", "clinical_narrative": "ED visit", "cpt_codes": ["99285"],
         "billed_amount": 4850.0, "citation": {"page_number": 99, "raw_source_quote": "CPT 99285 Level 5 ED evaluation $4,850.00"}},
        {"treatment_date": "2024-03-14", "provider_name": "Dr. A", "facility_name": "ED",
         "category": "diagnostic imaging", "clinical_narrative": "Invented CT", "cpt_codes": ["70450"],
         "billed_amount": 9999.0, "citation": {"page_number": 1, "raw_source_quote": "CT head $9,999.00"}},
    ]}
    events = MedicalExtractionAgent(llm=StubLLM(payload)).extract_events(7, page, "bundle.pdf")
    assert [e.citation.page_number for e in events] == [7, 7]
    assert events[0].is_disputed_or_flagged is False
    assert events[1].is_disputed_or_flagged is True
    assert "not found verbatim" in events[1].flag_reason and "$9,999.00" in events[1].flag_reason


def test_encryption_is_bound_to_record_name():
    blob = encrypt_json({"a": 1}, "case:1")
    assert decrypt_json(blob, "case:1") == {"a": 1}
    with pytest.raises(Exception):
        decrypt_json(blob, "case:2")  # a ciphertext moved to another record does not decrypt


@pytest.mark.parametrize("env,provider,model", [
    ({"ANTHROPIC_API_KEY": "sk-test"}, "anthropic", "claude-opus-5-5"),
    ({"OPENAI_API_KEY": "sk-test"}, "openai", "gpt-4.1-mini"),
    ({"GEMINI_API_KEY": "g-test"}, "gemini", "gemini-2.5-flash"),
    ({"LLM_PROVIDER": "openai", "LLM_BASE_URL": "http://localhost:11434/v1", "LLM_MODEL": "llama3.1"}, "openai", "llama3.1"),
    ({"LLM_PROVIDER": "anthropic", "LLM_API_KEY": "k", "LLM_MODEL": "claude-sonnet-5-5"}, "anthropic", "claude-sonnet-5-5"),
])
def test_provider_selection(monkeypatch, env, provider, model):
    monkeypatch.delenv("LLM_PROVIDER", raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    llm_module.get_llm_client.cache_clear()
    client = llm_module.get_llm_client()
    assert (client.provider, client.model) == (provider, model)


def test_placeholder_key_is_ignored(monkeypatch):
    monkeypatch.delenv("LLM_PROVIDER", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "MY_GEMINI_API_KEY")
    assert llm_module.resolve_provider() == "none"


def test_missing_key_is_reported(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "anthropic")
    with pytest.raises(ValueError, match="no API key"):
        llm_module.get_llm_client()


REDIS_TEST_URL = "redis://127.0.0.1:6379/3"


def _redis_available() -> bool:
    try:
        import redis
        return redis.Redis.from_url(REDIS_TEST_URL, socket_connect_timeout=0.5).ping()
    except Exception:
        return False


@pytest.mark.skipif(not _redis_available(), reason="Redis not reachable on 127.0.0.1:6379")
def test_redis_store_holds_only_ciphertext():
    import redis
    raw = redis.Redis.from_url(REDIS_TEST_URL)
    store = RedisStore(REDIS_TEST_URL)
    store.put("test:record", {"patient": "Marcus Vance"}, 30)
    try:
        assert store.get("test:record") == {"patient": "Marcus Vance"}
        assert b"Marcus" not in raw.get("jc:test:record")
        assert 0 < raw.ttl("jc:test:record") <= 30
        with store.lock("test:record"):
            pass
    finally:
        store.delete("test:record")


# --- Image uploads -------------------------------------------------------------

def _encode(image, fmt, **kwargs):
    import io as _io
    buffer = _io.BytesIO()
    image.save(buffer, format=fmt, **kwargs)
    return buffer.getvalue()


def _pdf_pages(pdf_bytes):
    import io as _io
    from pypdf import PdfReader
    return [(float(p.mediabox.width), float(p.mediabox.height)) for p in PdfReader(_io.BytesIO(pdf_bytes)).pages]


def test_sniff_kind_uses_content_not_extension():
    from PIL import Image
    from backend.ingestion.image_converter import sniff_kind
    png = _encode(Image.new("L", (10, 10), 255), "PNG")
    assert sniff_kind(png) == "image"
    assert sniff_kind(_encode(Image.new("RGB", (10, 10)), "JPEG")) == "image"
    assert sniff_kind(b"%PDF-1.7 ...") == "pdf"
    assert sniff_kind(b"\x00\x00\x00\x18ftypheic....") == "image"  # pillow-heif installed
    assert sniff_kind(b"MZ\x90\x00 executable") is None


def test_multipage_tiff_becomes_one_pdf_page_per_frame():
    from PIL import Image
    from backend.ingestion.image_converter import image_to_pdf
    frames = [Image.new("L", (1700, 2200), 255), Image.new("L", (1700, 2200), 200)]
    tiff = _encode(frames[0], "TIFF", save_all=True, append_images=frames[1:])
    pages = _pdf_pages(image_to_pdf(tiff))
    assert len(pages) == 2
    assert all(abs(w - 612) < 1 and abs(h - 792) < 1 for w, h in pages)  # US Letter in points


def test_phone_photo_is_rotated_upright_and_transparency_flattened():
    from PIL import Image
    from backend.ingestion.image_converter import image_to_pdf
    upright = Image.new("RGB", (1200, 1600), "white")  # portrait page
    stored = upright.rotate(90, expand=True)            # camera stored it sideways (landscape)
    exif = Image.Exif()
    exif[0x0112] = 6                                    # Orientation: rotate 90 CW to display
    (w, h), = _pdf_pages(image_to_pdf(_encode(stored, "JPEG", exif=exif)))
    assert h > w  # upright again

    rgba = Image.new("RGBA", (800, 1000), (0, 0, 0, 0))
    assert len(_pdf_pages(image_to_pdf(_encode(rgba, "PNG")))) == 1


def test_image_conversion_rejects_bombs_and_corrupt_files():
    import pytest
    from PIL import Image
    from backend.ingestion import image_converter
    from backend.ingestion.image_converter import ImageConversionError, image_to_pdf

    with pytest.raises(ImageConversionError):
        image_to_pdf(b"\x89PNG\r\n\x1a\n" + b"\x00" * 50)  # truncated

    original_limit = image_converter.MAX_IMAGE_PIXELS
    image_converter.MAX_IMAGE_PIXELS = 1000
    try:
        with pytest.raises(ImageConversionError, match="too large"):
            image_to_pdf(_encode(Image.new("L", (2000, 2000), 255), "PNG"))
    finally:
        image_converter.MAX_IMAGE_PIXELS = original_limit


def test_heic_photo_is_converted_upright():
    from PIL import Image
    from backend.ingestion.image_converter import HEIF_SUPPORTED, image_to_pdf
    assert HEIF_SUPPORTED
    stored = Image.new("RGB", (600, 800), "white").rotate(90, expand=True)
    exif = Image.Exif()
    exif[0x0112] = 6
    (w, h), = _pdf_pages(image_to_pdf(_encode(stored, "HEIF", exif=exif.tobytes())))
    assert h > w
