"""Summarizes a document's OCR text with Gemini on Vertex AI (reuses the Document AI project/credentials:
no separate API key)."""
from functools import lru_cache

from google import genai

from app.core.config import get_settings

MAX_INPUT_CHARS = 8000


@lru_cache
def _client() -> genai.Client:
    s = get_settings()
    return genai.Client(vertexai=True, project=s.google_cloud_project_id, location=s.vertex_ai_location)


def summarize_text(text: str, category: str) -> str | None:
    s = get_settings()
    prompt = (
        f"This is OCR text extracted from a '{category}' document attached to a loan applicant's file. "
        "In 2-3 sentences, summarize the key facts a loan officer would need (names, ID numbers, amounts, "
        "dates). If the text is too garbled to make sense of, say so briefly instead of guessing.\n\n"
        f"{text[:MAX_INPUT_CHARS]}"
    )
    response = _client().models.generate_content(model=s.document_gemini_model, contents=prompt)
    return (response.text or "").strip() or None
