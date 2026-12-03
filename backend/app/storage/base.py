import hashlib
import hmac
import time
import uuid
from functools import lru_cache
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings


class StorageBackend(Protocol):
    """Replaceable photo storage. Local filesystem now; an S3 backend can implement this later."""

    def part_size(self, upload_id: str) -> int: ...
    def append_part(self, upload_id: str, offset: int, data: bytes) -> int: ...
    def read_part(self, upload_id: str) -> bytes: ...
    def part_sha256(self, upload_id: str) -> tuple[str, int]: ...
    def finalize(self, upload_id: str, key: str) -> None: ...
    def put(self, key: str, data: bytes) -> None: ...
    def read(self, key: str) -> bytes: ...
    def exists(self, key: str) -> bool: ...
    def delete(self, key: str) -> None: ...
    def discard_part(self, upload_id: str) -> None: ...


@lru_cache
def get_storage() -> StorageBackend:
    s = get_settings()
    if s.storage_backend == "local":
        from app.storage.local import LocalFileStorage

        return LocalFileStorage(s.storage_root)
    if s.storage_backend == "s3":
        from app.storage.s3 import S3Storage

        return S3Storage(s)
    raise RuntimeError(f"Unsupported STORAGE_BACKEND: {s.storage_backend}")


def _sig(photo_id: str, variant: str, exp: int) -> str:
    key = get_settings().file_url_secret.encode()
    return hmac.new(key, f"{photo_id}.{variant}.{exp}".encode(), hashlib.sha256).hexdigest()


def sign_file_url(photo_id: str, variant: str = "original") -> str:
    """Short-lived URL. Minted only after the caller was authorized for the photo."""
    exp = int(time.time()) + get_settings().file_url_ttl_seconds
    return f"/api/v1/files/{photo_id}?variant={variant}&exp={exp}&sig={_sig(photo_id, variant, exp)}"


def verify_file_sig(photo_id: str, variant: str, exp: int, sig: str) -> bool:
    return exp >= time.time() and hmac.compare_digest(sig, _sig(photo_id, variant, exp))


def sign_document_url(doc_id: str) -> str:
    """Short-lived signed URL for an attached document or certificate."""
    exp = int(time.time()) + get_settings().file_url_ttl_seconds
    key = get_settings().file_url_secret.encode()
    sig = hmac.new(key, f"doc.{doc_id}.{exp}".encode(), hashlib.sha256).hexdigest()
    return f"/api/v1/documents/{doc_id}/view?exp={exp}&sig={sig}"


def verify_document_sig(doc_id: str, exp: int, sig: str) -> bool:
    if exp < time.time():
        return False
    key = get_settings().file_url_secret.encode()
    expected = hmac.new(key, f"doc.{doc_id}.{exp}".encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)


def _safe_segment(v: str) -> str:
    return "".join(c for c in v if c.isalnum() or c in "-_") or "unknown"


async def region_branch_segments(s: AsyncSession, branch_id: uuid.UUID | None) -> tuple[str, str]:
    """(region_code, branch_code) path segments for a storage key, "unassigned" when either is missing."""
    from app.models import Branch, Region  # local import: avoids a storage -> models -> storage cycle

    branch = await s.get(Branch, branch_id) if branch_id else None
    if branch is None:
        return "unassigned", "unassigned"
    region = await s.get(Region, branch.region_id) if branch.region_id else None
    return _safe_segment(region.code) if region else "unassigned", _safe_segment(branch.code)


def key_prefix(year: int, region_code: str, branch_code: str, month: int) -> str:
    """bucket > year > region > branch > month, the shared prefix every object key is built under."""
    return f"{year:04d}/{region_code}/{branch_code}/{month:02d}"


def attach_to_entry(key: str, entry_ref: str) -> str:
    """A photo's upload-time key has an '_unattached' folder where the Entry ID goes once it has one;
    swap that folder for the real Entry ID, keeping the file name."""
    prefix, sep, rest = key.rpartition("/_unattached/")
    if not sep:
        raise ValueError(f"key has no _unattached segment to replace: {key}")
    return f"{prefix}/{entry_ref}/{rest}"


def move(key: str, new_key: str) -> None:
    """Relocate an object within the active storage backend (read + put + delete; no backend has a native rename)."""
    store = get_storage()
    store.put(new_key, store.read(key))
    store.delete(key)
