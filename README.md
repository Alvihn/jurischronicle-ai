<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# JurisChronicle AI

[![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![Celery + Redis](https://img.shields.io/badge/Celery%20%2B%20Redis-DC382D?logo=redis&logoColor=white)](https://docs.celeryq.dev/)
[![Encryption: AES-256-GCM](https://img.shields.io/badge/encryption-AES--256--GCM-2E7D32)](#security-model)
[![LLM: Gemini | Claude | OpenAI](https://img.shields.io/badge/LLM-Gemini%20%7C%20Claude%20%7C%20OpenAI-8A2BE2)](#ai-provider)

**AI-assisted medical chronologies and demand letters for personal-injury firms.** Upload medical records (PDFs or phone photos), and JurisChronicle OCRs them locally, redacts PHI before anything reaches an AI model, extracts a source-cited treatment and billing chronology, verifies every quote against its page, and drafts a demand letter on your firm's letterhead. Uploads are encrypted at rest, every edit lands in a tamper-evident audit trail, and records are shredded automatically after 7 days with a destruction certificate.

View your app in AI Studio: https://ai.studio/apps/d92d5849-4143-4cba-9790-1dd5e5c7573d

## Quick start

**Prerequisites:** Node.js, Python 3.10+, Redis (optional; Docker works)

```bash
npm install
python -m venv .venv
.venv/Scripts/activate                 # Windows (macOS/Linux: source .venv/bin/activate)
pip install -r backend/requirements-dev.txt
python -m backend.scripts.init_env     # generates API keys, encryption key, Redis password into .env.local
docker compose up -d redis             # or point REDIS_URL at an existing Redis
```

Then, in separate terminals:

```bash
npm run api       # FastAPI on http://localhost:8000 (docs at /docs)
npm run worker    # Celery worker (only when PIPELINE_MODE=celery)
npm run beat      # Celery beat: hourly 7-day purge (only when PIPELINE_MODE=celery)
npm run dev       # UI on http://127.0.0.1:3000
```

Tests: `npm test` (frontend utilities) and `npm run test:api` (backend end-to-end; needs no API key or Redis).

On Windows the worker runs with `--pool=solo`, and beat must be its own process (Celery's `-B` flag is not supported there).

## Data flow

1. **Upload.** PDFs and images (PNG, JPEG, HEIC/HEIF from iPhones, TIFF incl. multi-page, WebP, BMP, GIF) are accepted; the type is checked from the file's bytes, not its name. Images are converted to PDF pages on the server (rotated upright from EXIF, one page per frame) and the audit trail records the original image's SHA-256. The file is encrypted with AES-256-GCM and written to `UPLOAD_DIR`. Only the document ID goes through the queue.
2. **Text.** Pages with a text layer are read directly. Scanned pages are OCR'd **locally** with RapidOCR on the API/worker host, so page images are never sent to an AI provider.
3. **Redaction.** The plaintiff's name (from the case), DOB, SSN, MRN, phone, email and street addresses are replaced with placeholders. This happens **before** extraction.
4. **Extraction.** Only redacted text goes to the configured LLM (or to the built-in rule-based extractor).
5. **Source verification.** Every event's quote and amount is checked against its cited page. Mismatches are flagged for review. Pages whose OCR confidence is below 80% (typical of phone photos or faint faxes) get a warning.
6. **Retention.** Case records live in the store with a 7-day TTL. Uploads are shredded by the hourly purge, and each destruction gets a certificate carrying the SHA-256 of the destroyed content.

"Locally" means on the machine running the backend. When you host the app, uploaded records are stored on, and processed by, your server.

## Security model

- Every `/api/v1` route requires an API key (`X-API-Key` or `Authorization: Bearer`). Keys are defined in `API_KEYS` and each maps to a tenant and an actor. Tenant and actor are never read from client input.
- The dev proxy (`vite.config.ts`) attaches `API_KEY` on the server side and binds to `127.0.0.1`, so the key is never sent to the browser. For production, put a real identity layer (SSO/OIDC gateway) in front that maps users to keys, and terminate TLS there.
- Case data in Redis and uploads on disk are ciphertext. The record ID is bound as associated data, so a ciphertext copied to another record fails to decrypt.
- The audit trail is a SHA-256 hash chain issued by the server. The UI recomputes the chain in the browser and flags any entry that does not verify.
- No rate limiting is built in. Add it at the gateway.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/me` | Tenant and actor for the key |
| GET/POST | `/api/v1/cases` | List / create cases |
| GET/PUT/DELETE | `/api/v1/cases/{id}` | Read, edit (requires an audit entry), delete with certificates |
| POST | `/api/v1/cases/{id}/audit` | Add an audit note |
| POST | `/api/v1/cases/{id}/documents` | Upload a PDF or image (multipart `file`) |
| GET | `/api/v1/cases/{id}/documents/{doc}` | Processing status |
| POST | `/api/v1/cases/{id}/documents/{doc}/shred` | Shred the upload now |
| GET | `/api/v1/retention` | Retained artifacts and certificates |
| POST | `/api/v1/retention/purge` | Run the 7-day purge for this tenant |
| GET/PUT/DELETE | `/api/v1/settings/llm` | Workspace AI provider and key (bring your own key) |
| GET/PUT | `/api/v1/settings/firm` | Firm profile: letterhead, attorneys and bar numbers, default signer |
| POST | `/api/v1/demand-letter/generate`, `/docx` | Demand letter text / Word |

`GET /health` (no auth) reports the store, local OCR engine and LLM provider.

## AI provider

Set in `.env.local`:

| Provider | Settings |
|---|---|
| Google Gemini | `LLM_PROVIDER=gemini`, `GEMINI_API_KEY=...` |
| Anthropic Claude | `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=...` |
| OpenAI | `LLM_PROVIDER=openai`, `OPENAI_API_KEY=...` |
| OpenAI-compatible (Ollama, Groq, OpenRouter, vLLM, Azure...) | `LLM_PROVIDER=openai`, `LLM_BASE_URL=...`, `LLM_MODEL=...`, `LLM_API_KEY=...` (key optional for local servers) |
| None | `LLM_PROVIDER=none`: rule-based extraction of labelled records |

`LLM_API_KEY` and `LLM_MODEL` work with any provider. With `LLM_PROVIDER` empty, the first provider key found is used. This is the server default.

**Bring your own key.** Each workspace (tenant) can pick its own provider, key and model from the **AI:** button in the header (`GET/PUT/DELETE /api/v1/settings/llm`). The key is stored encrypted, is never returned by the API (only its last four characters are shown), and is used for that workspace's new uploads. Removing it reverts to the server default. `ALLOW_TENANT_LLM_KEYS=false` turns the feature off. Custom endpoints (`LLM_BASE_URL` per workspace) require `ALLOW_TENANT_LLM_BASE_URL=true`, must use https (http only for localhost), and are off by default because they let a user direct the server's outbound requests. For PHI, use a provider you have a BAA with, or a local model through `LLM_BASE_URL`.
