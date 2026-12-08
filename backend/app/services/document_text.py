"""Extracts an attached document's text with whichever OCR engine OCR_ENGINE selects, then (if
SUMMARIZE_DOCUMENTS is on) summarizes it. Both steps are best-effort: a failure here must never block
an upload, so callers should treat exceptions from extract() as non-fatal.
"""
from app.core.config import get_settings

OCR_MIMES = {"application/pdf", "image/jpeg", "image/png", "image/webp", "image/tiff"}


def extract(content: bytes, mime: str, category: str) -> dict:
    """OCR text plus, when enabled, a short summary. {} for a mime type OCR doesn't apply to."""
    if mime not in OCR_MIMES:
        return {}

    s = get_settings()
    if s.ocr_engine == "google_documentai":
        from app.services.ocr_documentai import read_document
        processor_id = s.google_documentai_id_processor_id if category == "kyc" else None
        result = read_document(content, mime, processor_id=processor_id or None)
    else:
        from app.services.ocr import read_document
        result = read_document(content, mime)

    out = {
        "ocr_text": result["text"],
        "ocr_engine": result["engine"],
        "ocr_confidence": result["mean_confidence"],
    }
    if s.summarize_documents and result["text"].strip():
        from app.services.summarize import summarize_text
        out["summary"] = summarize_text(result["text"], category)
    return out
