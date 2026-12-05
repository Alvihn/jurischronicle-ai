"""
Encrypted Key-Value Store for Case State.
Every value is AES-256-GCM encrypted (backend/security.py) before it reaches memory or Redis,
and every record carries a TTL so the 7-day retention window is enforced by expiry.

STORE_BACKEND: memory | redis  (default: redis when REDIS_URL is set, otherwise memory)
"""

import os
import threading
import time
from contextlib import contextmanager
from functools import lru_cache
from typing import Any, Dict, Iterator, Optional, Set, Tuple

from backend.security import decrypt_json, encrypt_json

KEY_PREFIX = "jc:"


class MemoryStore:
    """Single-process store for development and tests. Data is lost on restart."""

    backend = "memory"

    def __init__(self):
        self._values: Dict[str, Tuple[bytes, float]] = {}
        self._sets: Dict[str, Tuple[Set[str], float]] = {}
        self._locks: Dict[str, threading.RLock] = {}
        self._guard = threading.Lock()

    def _alive(self, expires_at: float) -> bool:
        return expires_at > time.time()

    def get(self, key: str) -> Optional[Any]:
        with self._guard:
            item = self._values.get(key)
            if not item or not self._alive(item[1]):
                self._values.pop(key, None)
                return None
            blob = item[0]
        return decrypt_json(blob, key)

    def put(self, key: str, value: Any, ttl_seconds: int) -> None:
        blob = encrypt_json(value, key)
        with self._guard:
            self._values[key] = (blob, time.time() + max(1, ttl_seconds))

    def delete(self, key: str) -> None:
        with self._guard:
            self._values.pop(key, None)

    def set_add(self, key: str, member: str, ttl_seconds: int) -> None:
        with self._guard:
            members, _ = self._sets.get(key, (set(), 0))
            members.add(member)
            self._sets[key] = (members, time.time() + max(1, ttl_seconds))

    def set_remove(self, key: str, member: str) -> None:
        with self._guard:
            if key in self._sets:
                self._sets[key][0].discard(member)

    def set_members(self, key: str) -> Set[str]:
        with self._guard:
            item = self._sets.get(key)
            return set(item[0]) if item and self._alive(item[1]) else set()

    @contextmanager
    def lock(self, name: str) -> Iterator[None]:
        with self._guard:
            lock = self._locks.setdefault(name, threading.RLock())
        with lock:
            yield

    def ping(self) -> bool:
        return True


class RedisStore:
    """Shared store for the API and Celery workers. Values are ciphertext; set members are opaque ids."""

    backend = "redis"

    def __init__(self, url: str):
        import redis
        self._redis = redis.Redis.from_url(url)

    def get(self, key: str) -> Optional[Any]:
        blob = self._redis.get(KEY_PREFIX + key)
        return decrypt_json(blob, key) if blob is not None else None

    def put(self, key: str, value: Any, ttl_seconds: int) -> None:
        self._redis.set(KEY_PREFIX + key, encrypt_json(value, key), ex=max(1, ttl_seconds))

    def delete(self, key: str) -> None:
        self._redis.delete(KEY_PREFIX + key)

    def set_add(self, key: str, member: str, ttl_seconds: int) -> None:
        pipe = self._redis.pipeline()
        pipe.sadd(KEY_PREFIX + key, member)
        pipe.expire(KEY_PREFIX + key, max(1, ttl_seconds))
        pipe.execute()

    def set_remove(self, key: str, member: str) -> None:
        self._redis.srem(KEY_PREFIX + key, member)

    def set_members(self, key: str) -> Set[str]:
        return {m.decode() for m in self._redis.smembers(KEY_PREFIX + key)}

    @contextmanager
    def lock(self, name: str) -> Iterator[None]:
        with self._redis.lock(KEY_PREFIX + "lock:" + name, timeout=120, blocking_timeout=60):
            yield

    def ping(self) -> bool:
        return bool(self._redis.ping())


def store_backend_name() -> str:
    configured = os.getenv("STORE_BACKEND", "").strip().lower()
    if configured:
        return configured
    return "redis" if os.getenv("REDIS_URL", "").strip() else "memory"


@lru_cache(maxsize=1)
def get_store():
    backend = store_backend_name()
    if backend == "redis":
        url = os.getenv("REDIS_URL", "").strip()
        if not url:
            raise RuntimeError("STORE_BACKEND=redis requires REDIS_URL.")
        return RedisStore(url)
    if backend == "memory":
        return MemoryStore()
    raise RuntimeError(f"Unknown STORE_BACKEND '{backend}' (use memory or redis).")
