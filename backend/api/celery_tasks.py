"""
Asynchronous Celery Worker Tasks & Redis Queue Configuration.
Handles non-blocking processing for 300+ page PDF parsing jobs and the 7-day auto-purge worker.

Used when PIPELINE_MODE=celery. Start a worker (from the repository root) with:
  celery -A backend.api.celery_tasks worker --beat --loglevel=info --pool=solo
The worker and API must share REDIS_URL, DATA_ENCRYPTION_KEY, and UPLOAD_DIR.
"""

import os
from pathlib import Path
from dotenv import load_dotenv

_REPO_ROOT = Path(__file__).resolve().parents[2]
if not os.getenv("JC_DISABLE_DOTENV"):  # set by the test suite
    load_dotenv(_REPO_ROOT / ".env.local")
    load_dotenv(_REPO_ROOT / ".env")

from celery import Celery
import os
import logging

from backend import cases

logger = logging.getLogger("celery_tasks")

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
# Results are written to the encrypted store by the task itself, so Celery keeps no result backend
celery_app = Celery("legal_pipeline", broker=REDIS_URL)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
    task_ignore_result=True,
    task_time_limit=3600,  # 1 hour limit for massive 1000+ page hospital record dumps
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    beat_schedule={
        "hourly-retention-purge": {"task": "tasks.purge_expired_uploads_worker", "schedule": 3600.0},
    },
)

@celery_app.task(name="tasks.process_document")
def process_document_task(doc_id: str):
    """
    Long-running worker job. Receives only the opaque document id; the upload and case
    metadata are read from encrypted storage, so no PHI passes through the broker.
    """
    logger.info(f"Processing document {doc_id}")
    cases.process_document(doc_id)

@celery_app.task(name="tasks.purge_expired_uploads_worker")
def purge_expired_uploads_worker():
    """
    Automated Purge Worker.
    Executes every hour via Celery Beat: permanently deletes encrypted uploads older than 7 days.
    """
    result = cases.purge_expired_uploads()
    logger.info(f"Retention purge removed {result['purged_count']} upload(s)")
    return {"purged_records": result["purged_count"], "retained_records": result["retained_count"]}
