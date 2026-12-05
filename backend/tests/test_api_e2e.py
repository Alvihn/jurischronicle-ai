"""
End-to-end API tests: case -> upload (incl. a scanned page via local OCR) -> chronology ->
attorney edits with hash-chained audit -> shredding, deletion, and retention purge.
"""

import io
import json
from datetime import datetime, timedelta, timezone

import pytest
from docx import Document

from backend import pipeline, security, tenant_settings
from backend.store import get_store
from backend.tests.conftest import AUTH_A, AUTH_B, reset_caches
from backend.tests.sample_bundle import (EXPECTED_TEXT_LAYER_TOTAL, EXPECTED_TOTAL, PATIENT_NAME, PATIENT_SSN,
                                         build_sample_pdf)

CASE = {
    "caseCaption": "Marcus Vance v. Apex Freight Systems",
    "courtDocket": "Case No. 2024-CV-08914",
    "plaintiff": {"name": PATIENT_NAME, "dob": "1984-06-12", "occupation": "Electrician"},
    "defendant": {"name": "Apex Freight Systems", "carrier": "Example Mutual", "claimNumber": "CLM-1", "policyLimit": 1000000},
    "dateOfLoss": "2024-03-14",
    "claimedSpecialsTotal": EXPECTED_TOTAL,
}


def create_case(client, headers=AUTH_A, **overrides):
    response = client.post("/api/v1/cases", json={**CASE, **overrides}, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def upload(client, case_id, pdf=None, headers=AUTH_A, name="bundle.pdf"):
    files = {"file": (name, pdf or build_sample_pdf(include_scanned_page=False), "application/pdf")}
    response = client.post(f"/api/v1/cases/{case_id}/documents", files=files, headers=headers)
    assert response.status_code == 202, response.text
    return response.json()


@pytest.fixture(scope="module")
def ocr_bundle():
    return build_sample_pdf(include_scanned_page=True)


def test_requires_api_key(client):
    assert client.get("/api/v1/cases").status_code == 401
    assert client.get("/api/v1/cases", headers={"X-API-Key": "wrong"}).status_code == 401
    assert client.get("/api/v1/me", headers=AUTH_A).json()["actor"] == "Alex Attorney, Esq."
    assert client.get("/health").status_code == 200  # health stays public


def test_security_headers_and_no_false_claims(client):
    response = client.get("/api/v1/me", headers=AUTH_A)
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert "X-Encryption-Standard" not in response.headers


def test_full_case_flow_with_local_ocr(client, ocr_bundle):
    case = create_case(client)
    doc = upload(client, case["id"], ocr_bundle)

    status = client.get(f"/api/v1/cases/{case['id']}/documents/{doc['docId']}", headers=AUTH_A).json()
    assert status["status"] == "COMPLETED", status
    assert status["stats"]["ocr_pages"] == 1
    assert status["stats"]["blank_pages"] == [5]

    view = client.get(f"/api/v1/cases/{case['id']}", headers=AUTH_A).json()
    events = view["events"]
    assert [e["treatment_date"] for e in events] == ["2024-03-14", "2024-03-21", "2024-04-02", "2024-04-09", "2024-04-16"]
    assert sum(e["billed_amount"] for e in events) == pytest.approx(EXPECTED_TOTAL)
    assert events[-1]["citation"]["page_number"] == 4  # the OCR'd page
    assert view["serverAudit"]["is_mathematically_verified"] is True
    assert len(view["pages"]) == 5 and all(len(p["sha256"]) == 64 for p in view["pages"])

    page_text = json.dumps(view["pages"]) + json.dumps(events)
    assert PATIENT_SSN not in page_text and "STJ-0048213" not in page_text
    assert PATIENT_NAME not in page_text and "[NAME_REDACTED]" in page_text
    assert "Dr. Gregory Vance" in page_text  # provider sharing the patient's surname is kept

    trail = view["auditTrail"]
    assert [e["actionType"] for e in trail] == ["CASE_CREATED", "DOCUMENT_UPLOADED", "INITIAL_OCR_INGESTION"]
    assert view["auditVerification"]["valid"] is True


def test_multiple_documents_get_unique_bundle_pages(client):
    case = create_case(client, claimedSpecialsTotal=None)
    upload(client, case["id"], name="first.pdf")
    upload(client, case["id"], name="second.pdf")
    view = client.get(f"/api/v1/cases/{case['id']}", headers=AUTH_A).json()
    assert [p["page_number"] for p in view["pages"]] == list(range(1, 9))
    assert {e["citation"]["document_name"] for e in view["events"] if e["citation"]["page_number"] > 4} == {"second.pdf"}
    assert sum(e["billed_amount"] for e in view["events"]) == pytest.approx(2 * EXPECTED_TEXT_LAYER_TOTAL)


def test_edits_are_saved_with_chained_audit(client):
    case = create_case(client)
    upload(client, case["id"])
    events = client.get(f"/api/v1/cases/{case['id']}", headers=AUTH_A).json()["events"]
    events[0]["billed_amount"] = 7000.0

    response = client.put(f"/api/v1/cases/{case['id']}", headers=AUTH_A, json={
        "events": events, "claimedSpecialsTotal": 11000.0,
        "audit": {"actionType": "MANUAL_EDIT", "targetEntityId": events[0]["event_id"], "summary": "Corrected ED bill",
                  "details": {"fieldName": "billedAmount", "previousValue": 6950, "newValue": 7000}},
    })
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["events"][0]["billed_amount"] == 7000.0
    assert updated["meta"]["claimedSpecialsTotal"] == 11000.0
    last = updated["auditTrail"][-1]
    assert last["actor"] == "Alex Attorney, Esq."  # from the API key, not the request
    assert last["details"]["previousValue"] == "6950"
    assert updated["auditVerification"]["valid"] is True

    tampered = json.loads(json.dumps(updated["auditTrail"]))
    tampered[1]["summary"] = "Something else"
    assert security.verify_audit_chain(tampered) == {"valid": False, "entries": len(tampered), "broken_at": 1,
                                                    "audit_id": tampered[1]["auditId"]}


def test_tenants_are_isolated(client):
    case = create_case(client)
    assert client.get(f"/api/v1/cases/{case['id']}", headers=AUTH_B).status_code == 404
    assert client.get("/api/v1/cases", headers=AUTH_B).json() == []
    assert [c["id"] for c in client.get("/api/v1/cases", headers=AUTH_A).json()] == [case["id"]]


def test_data_is_encrypted_at_rest(client):
    case = create_case(client)
    doc = upload(client, case["id"])
    raw_store = b"".join(blob for blob, _exp in get_store()._values.values())
    assert PATIENT_NAME.encode() not in raw_store and b"Apex Freight" not in raw_store
    on_disk = pipeline.upload_path("tenant-a", doc["docId"]).read_bytes()
    assert not on_disk.startswith(b"%PDF") and PATIENT_SSN.encode() not in on_disk


def test_shred_document_and_delete_case(client):
    case = create_case(client)
    doc = upload(client, case["id"])

    cert = client.post(f"/api/v1/cases/{case['id']}/documents/{doc['docId']}/shred", headers=AUTH_A).json()
    assert cert["final_sha256_verification"] == doc["sha256"]
    assert not pipeline.upload_path("tenant-a", doc["docId"]).exists()
    assert client.post(f"/api/v1/cases/{case['id']}/documents/{doc['docId']}/shred", headers=AUTH_A).status_code == 404

    view = client.get(f"/api/v1/cases/{case['id']}", headers=AUTH_A).json()
    assert len(view["events"]) == 4  # chronology survives shredding of the raw upload
    assert view["auditTrail"][-1]["actionType"] == "DOCUMENT_SHREDDED"

    deleted = client.delete(f"/api/v1/cases/{case['id']}", headers=AUTH_A).json()
    assert deleted["certificates"][-1]["resource_type"] == "case_record"
    assert client.get(f"/api/v1/cases/{case['id']}", headers=AUTH_A).status_code == 404
    assert len(client.get("/api/v1/retention", headers=AUTH_A).json()["certificates"]) == 2


def test_retention_purge(client):
    case = create_case(client)
    doc = upload(client, case["id"])
    assert client.post("/api/v1/retention/purge", headers=AUTH_A).json()["purged_count"] == 0
    later = (datetime.now(timezone.utc) + timedelta(days=8)).isoformat()
    purged = client.post("/api/v1/retention/purge", params={"as_of": later}, headers=AUTH_A).json()
    assert purged["purged_count"] == 1
    assert not pipeline.upload_path("tenant-a", doc["docId"]).exists()


def test_rejects_bad_uploads(client):
    case = create_case(client)
    files = {"file": ("bundle.pdf", b"not a pdf", "application/pdf")}
    assert client.post(f"/api/v1/cases/{case['id']}/documents", files=files, headers=AUTH_A).status_code == 400
    files = {"file": ("bundle.exe", b"%PDF-1.4", "application/pdf")}
    assert client.post(f"/api/v1/cases/{case['id']}/documents", files=files, headers=AUTH_A).status_code == 400


class RecordingLLM:
    provider, model = "stub", "stub-model"

    def __init__(self):
        self.prompts = []

    def complete_json(self, system, prompt):
        self.prompts.append(prompt)
        return json.dumps({"events": []})


def test_llm_only_receives_redacted_text(client, monkeypatch, ocr_bundle):
    recorder = RecordingLLM()
    monkeypatch.setattr(tenant_settings, "get_llm_client", lambda: recorder)
    case = create_case(client)
    upload(client, case["id"], ocr_bundle)

    sent = "\n".join(recorder.prompts)
    assert "ORTHOPEDIC CONSULTATION" in sent  # the locally OCR'd page reached extraction...
    assert PATIENT_SSN not in sent and PATIENT_NAME not in sent and "STJ-0048213" not in sent  # ...redacted


def test_demand_letter_docx_sanitizes_filename(client):
    spec = {
        "case_id": 'x"\r\nSet-Cookie: a=b', "plaintiff_name": "Marcus Vance", "defendant_name": "Apex",
        "insurance_carrier": "Example Mutual", "claim_number": "CLM-1", "date_of_loss": "2024-03-14",
        "policy_limit_demand": 100000, "total_economic_damages": 15000, "general_damages_multiplier": 3,
        "total_settlement_demand": 100000, "liability_statement": "Rear-end collision.",
        "injury_and_treatment_summary": "Cervical herniation.", "permanency_and_prognosis": "Guarded.",
    }
    chronology = {"case_caption": "x", "patient_name": "x", "date_of_incident": "2024-03-14",
                  "total_medical_specials": 0, "total_events_extracted": 0, "timeline": []}
    response = client.post("/api/v1/demand-letter/docx", json={"spec": spec, "chronology": chronology}, headers=AUTH_A)
    assert response.status_code == 200
    assert "set-cookie" not in response.headers and "\r" not in response.headers["Content-Disposition"]
    assert Document(io.BytesIO(response.content)).tables


def test_startup_refuses_missing_secrets(monkeypatch):
    monkeypatch.delenv("DATA_ENCRYPTION_KEY")
    reset_caches()
    with pytest.raises(security.ConfigurationError):
        security.validate_configuration()


def test_tenant_can_bring_their_own_llm_key(client, monkeypatch):
    built = []

    def fake_build(provider, api_key="", model="", base_url=None):
        if provider == "none":
            return None
        built.append((provider, api_key, model, base_url))
        stub = RecordingLLM()
        stub.provider, stub.model = provider, model or "default-model"
        return stub

    monkeypatch.setattr(tenant_settings, "build_llm_client", fake_build)
    secret = "sk-ant-tenant-a-secret-1234"

    # Default: the server's configuration applies
    assert client.get("/api/v1/settings/llm", headers=AUTH_A).json()["source"] == "server"

    response = client.put("/api/v1/settings/llm", headers=AUTH_A,
                          json={"provider": "anthropic", "apiKey": secret, "model": "claude-opus-5-5"})
    assert response.status_code == 200, response.text
    view = response.json()
    assert view["source"] == "tenant" and view["hasKey"] and view["keyHint"] == "…1234"
    assert secret not in json.dumps(view)  # the key is never returned...
    assert secret not in json.dumps(client.get("/api/v1/settings/llm", headers=AUTH_A).json())
    assert all(secret.encode() not in blob for blob, _ in get_store()._values.values())  # encrypted at rest

    # ...and documents for this tenant are extracted with it
    case = create_case(client)
    doc = upload(client, case["id"])
    status = client.get(f"/api/v1/cases/{case['id']}/documents/{doc['docId']}", headers=AUTH_A).json()
    assert status["extractionEngine"] == "anthropic:claude-opus-5-5"
    assert built[-1][:2] == ("anthropic", secret)

    # Changing only the model keeps the stored key
    client.put("/api/v1/settings/llm", headers=AUTH_A, json={"provider": "anthropic", "model": "claude-sonnet-5-5"})
    assert built[-1][1] == secret

    # Other tenants are unaffected
    assert client.get("/api/v1/settings/llm", headers=AUTH_B).json()["source"] == "server"

    # Reverting to the server default
    assert client.delete("/api/v1/settings/llm", headers=AUTH_A).json()["source"] == "server"


def test_byok_rejects_unsafe_settings(client, monkeypatch):
    bad = client.put("/api/v1/settings/llm", headers=AUTH_A,
                     json={"provider": "openai", "apiKey": "k" * 20, "baseUrl": "http://169.254.169.254/v1"})
    assert bad.status_code == 400 and "disabled" in bad.json()["detail"]  # custom endpoints are opt-in

    monkeypatch.setenv("ALLOW_TENANT_LLM_BASE_URL", "true")
    insecure = client.put("/api/v1/settings/llm", headers=AUTH_A,
                          json={"provider": "openai", "apiKey": "k" * 20, "baseUrl": "http://example.com/v1"})
    assert insecure.status_code == 400 and "https" in insecure.json()["detail"]

    assert client.put("/api/v1/settings/llm", headers=AUTH_A, json={"provider": "anthropic"}).status_code == 400  # no key
    assert client.put("/api/v1/settings/llm", headers=AUTH_A, json={"provider": "bogus", "apiKey": "x"}).status_code == 400

    monkeypatch.setenv("ALLOW_TENANT_LLM_KEYS", "false")
    off = client.put("/api/v1/settings/llm", headers=AUTH_A, json={"provider": "anthropic", "apiKey": "k" * 20})
    assert off.status_code == 400


def test_firm_profile_round_trip_and_isolation(client):
    empty = client.get("/api/v1/settings/firm", headers=AUTH_A).json()
    assert empty["firmName"] == "" and empty["attorneys"] == []

    profile = {
        "firmName": "Example & Partners LLP", "tagline": "Personal Injury Attorneys",
        "address": "1 Main St\nSpringfield", "phone": "555-0100",
        "attorneys": [{"id": "a1", "name": "Jordan Lee", "title": "Partner", "barNumber": "CA 123456"},
                      {"id": "a2", "name": "Sam Cruz", "barNumber": "CA 654321"}],
        "defaultAttorneyId": "a2", "signatureRole": "Trial Counsel for Plaintiff",
    }
    saved = client.put("/api/v1/settings/firm", json=profile, headers=AUTH_A)
    assert saved.status_code == 200, saved.text
    body = client.get("/api/v1/settings/firm", headers=AUTH_A).json()
    assert body["firmName"] == "Example & Partners LLP" and body["defaultAttorneyId"] == "a2"
    assert body["updatedBy"] == "Alex Attorney, Esq."  # stamped from the key, not the client
    assert client.get("/api/v1/settings/firm", headers=AUTH_B).json()["firmName"] == ""  # per tenant

    bad = client.put("/api/v1/settings/firm", headers=AUTH_A, json={**profile, "defaultAttorneyId": "zz"})
    assert bad.status_code == 400
    dup = client.put("/api/v1/settings/firm", headers=AUTH_A,
                     json={**profile, "attorneys": [profile["attorneys"][0]] * 2, "defaultAttorneyId": "a1"})
    assert dup.status_code == 400


def test_photo_upload_is_ocrd_locally_redacted_and_extracted(client):
    from PIL import Image
    from backend.tests.sample_bundle import scanned_page_image

    # A sideways phone photo of the orthopedic consult, saved as JPEG with an EXIF orientation tag
    stored = scanned_page_image().convert("RGB").rotate(90, expand=True)
    exif = Image.Exif()
    exif[0x0112] = 6
    buffer = io.BytesIO()
    stored.save(buffer, format="JPEG", quality=92, exif=exif)
    photo = buffer.getvalue()

    case = create_case(client)
    response = client.post(f"/api/v1/cases/{case['id']}/documents", headers=AUTH_A,
                           files={"file": ("consult photo.jpg", photo, "image/jpeg")})
    assert response.status_code == 202, response.text
    doc = response.json()
    assert doc["sourceFormat"] == "image" and doc["pageCount"] == 1
    assert doc["originalSha256"] == security.sha256_hex(photo)

    view = client.get(f"/api/v1/cases/{case['id']}", headers=AUTH_A).json()
    assert view["documents"][0]["status"] == "COMPLETED", view["documents"][0]
    assert view["documents"][0]["stats"]["ocr_pages"] == 1
    assert [e["billed_amount"] for e in view["events"]] == [425.0]
    page_text = view["pages"][0]["text"]
    assert "ORTHOPEDIC CONSULTATION" in page_text
    assert PATIENT_NAME not in page_text and PATIENT_SSN not in page_text
    upload_entry = next(e for e in view["auditTrail"] if e["actionType"] == "DOCUMENT_UPLOADED")
    assert security.sha256_hex(photo) in upload_entry["summary"]


def test_unsupported_and_corrupt_uploads_are_rejected(client):
    case = create_case(client)
    for name, data, expected in [
        ("photo.heic", b"\x00\x00\x00\x18ftypheic" + b"\x00" * 64, "could not be read"),  # corrupt HEIC
        ("notes.pdf", b"MZ\x90\x00 not really a pdf", "Unsupported file type"),
        ("scan.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 50, "could not be read"),
    ]:
        response = client.post(f"/api/v1/cases/{case['id']}/documents", headers=AUTH_A,
                               files={"file": (name, data, "application/octet-stream")})
        assert response.status_code == 400 and expected in response.json()["detail"], (name, response.text)


def test_heic_iphone_photo_is_processed(client):
    from backend.tests.sample_bundle import scanned_page_image
    buffer = io.BytesIO()
    scanned_page_image().convert("RGB").save(buffer, format="HEIF", quality=90)
    heic = buffer.getvalue()

    case = create_case(client)
    response = client.post(f"/api/v1/cases/{case['id']}/documents", headers=AUTH_A,
                           files={"file": ("IMG_0412.HEIC", heic, "image/heic")})
    assert response.status_code == 202, response.text
    view = client.get(f"/api/v1/cases/{case['id']}", headers=AUTH_A).json()
    assert view["documents"][0]["status"] == "COMPLETED"
    assert [e["billed_amount"] for e in view["events"]] == [425.0]
    assert PATIENT_NAME not in view["pages"][0]["text"]
