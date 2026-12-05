"""
Production FastAPI Application Entry Point.

Run:  uvicorn backend.api.main:app --reload --port 8000   (from the repository root)
"""

import os
from pathlib import Path
from dotenv import load_dotenv

# Load .env.local then .env from the repository root before anything reads the environment
_REPO_ROOT = Path(__file__).resolve().parents[2]
if not os.getenv("JC_DISABLE_DOTENV"):  # set by the test suite
    load_dotenv(_REPO_ROOT / ".env.local")
    load_dotenv(_REPO_ROOT / ".env")

from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
import logging
import os

from backend.api.routes import router, pipeline_mode
from backend.ingestion.ocr_router import local_ocr_engine_name
from backend.llm import describe_llm
from backend.security import validate_configuration
from backend.store import get_store

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    validate_configuration()  # refuse to start without API keys and an encryption key
    if pipeline_mode() == "celery" and get_store().backend != "redis":
        raise RuntimeError("PIPELINE_MODE=celery requires the Redis store (set REDIS_URL).")
    yield


app = FastAPI(
    title="JurisChronicle AI - Legal Medical Chronology Engine",
    description="Deterministic document processing pipeline for law firms.",
    version="2.5.0",
    lifespan=lifespan,
)

# CORS setup for web client (comma-separated origins)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:3000").split(",") if o.strip()],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Authorization", "X-API-Key", "Content-Type"],
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    # Responses carry PHI: never cache them, never sniff or frame them
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Data-Retention-Days"] = "7"
    return response


app.include_router(router)


@app.get("/health")
async def health_check():
    store = get_store()
    try:
        store_ok = store.ping()
    except Exception:
        store_ok = False
    return {
        "status": "healthy" if store_ok else "degraded",
        "service": "JurisChronicle Legal Engine",
        "pipeline_mode": pipeline_mode(),
        "store": {"backend": store.backend, "reachable": store_ok},
        "local_ocr": local_ocr_engine_name(),
        "llm": describe_llm(),
        "retention_window_days": 7,
    }
