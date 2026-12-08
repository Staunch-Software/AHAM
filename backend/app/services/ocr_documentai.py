"""Reads a document's text with Google Document AI, in the same shape read_document (Tesseract) returns:
engine, page_count, mean_confidence, text and per-page lines with a box and a confidence.

Needs GOOGLE_CLOUD_PROJECT_ID, GOOGLE_DOCUMENTAI_LOCATION and GOOGLE_DOCUMENTAI_PROCESSOR_ID configured, plus
GOOGLE_APPLICATION_CREDENTIALS pointing at a service-account key with the Document AI API User role.
"""
from functools import lru_cache

from google.cloud import documentai_v1 as documentai

from app.core.config import get_settings

ENGINE = "google_documentai"


@lru_cache
def _client(location: str) -> documentai.DocumentProcessorServiceClient:
    return documentai.DocumentProcessorServiceClient(
        client_options={"api_endpoint": f"{location}-documentai.googleapis.com"}
    )


def _layout_text(full_text: str, layout: documentai.Document.Page.Layout) -> str:
    segments = layout.text_anchor.text_segments
    return "".join(full_text[int(s.start_index or 0):int(s.end_index)] for s in segments).strip()


def _layout_box(layout: documentai.Document.Page.Layout, width: float, height: float) -> list[int]:
    verts = layout.bounding_poly.normalized_vertices
    if not verts:
        return [0, 0, 0, 0]
    xs = [v.x * width for v in verts]
    ys = [v.y * height for v in verts]
    left, top = min(xs), min(ys)
    return [round(left), round(top), round(max(xs) - left), round(max(ys) - top)]


def read_document(content: bytes, mime: str, processor_id: str | None = None) -> dict:
    s = get_settings()
    processor_id = processor_id or s.google_documentai_processor_id
    name = f"projects/{s.google_cloud_project_id}/locations/{s.google_documentai_location}/processors/{processor_id}"
    request = documentai.ProcessRequest(
        name=name,
        raw_document=documentai.RawDocument(content=content, mime_type=mime),
    )
    document = _client(s.google_documentai_location).process_document(request=request).document

    pages = []
    for page in document.pages:
        width, height = page.dimension.width, page.dimension.height
        lines = [
            {
                "text": _layout_text(document.text, line.layout),
                "confidence": round((line.layout.confidence or 0) * 100, 1),
                "box": _layout_box(line.layout, width, height),
            }
            for line in page.lines
        ]
        pages.append({"page": page.page_number, "width": round(width), "height": round(height), "lines": lines})

    confidences = [line["confidence"] for page in pages for line in page["lines"]]
    return {
        "engine": ENGINE,
        "languages": None,
        "page_count": len(pages),
        "mean_confidence": round(sum(confidences) / len(confidences), 1) if confidences else None,
        "text": document.text,
        "pages": pages,
    }
