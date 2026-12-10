"""Reads the text of an attached document (a photo or a PDF) with Tesseract, as JSON-ready data.

The output keeps each page's lines with their position and confidence, so a later step can show a value and how sure
the reader was of it. The original file is never changed.
"""
import io
import math
from collections.abc import Iterator

import pypdfium2 as pdfium
import pytesseract
from PIL import Image

from app.core.config import get_settings

ENGINE = "tesseract"
PDF_MIME = "application/pdf"
PDF_DPI = 300
# Limits for one document, so a crafted file cannot fill the server's memory (Checkmarx scan, problem B): only the
# first pages are read (the app's scanner makes at most 15), and no page is drawn larger than an A3 page at 300 DPI.
MAX_PAGES = 15
MAX_PAGE_PIXELS = 18_000_000


class TooLarge(ValueError):
    """The image is too large to read safely; the document is kept without its text."""


def _page_images(content: bytes, mime: str) -> Iterator[Image.Image]:
    """The pages one at a time, so only one is in memory while it is read."""
    if mime == PDF_MIME:
        pdf = pdfium.PdfDocument(content)
        try:
            for i in range(min(len(pdf), MAX_PAGES)):
                page = pdf[i]
                try:
                    w, h = page.get_size()  # points (1/72 inch)
                    scale = min(PDF_DPI / 72, math.sqrt(MAX_PAGE_PIXELS / max(w * h, 1.0)))
                    img = page.render(scale=scale).to_pil().convert("RGB")
                finally:
                    page.close()
                yield img
        finally:
            pdf.close()
        return
    img = Image.open(io.BytesIO(content))  # reads only the header: the size is known before anything is decoded
    if img.width * img.height > MAX_PAGE_PIXELS:
        raise TooLarge(f"image of {img.width}x{img.height} pixels")
    yield img.convert("RGB")


def _lines(img: Image.Image, languages: str) -> list[dict]:
    data = pytesseract.image_to_data(img, lang=languages, output_type=pytesseract.Output.DICT)
    grouped: dict[tuple, list[int]] = {}
    for i, word in enumerate(data["text"]):
        if word.strip() and float(data["conf"][i]) >= 0:
            key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
            grouped.setdefault(key, []).append(i)
    lines = []
    for idxs in grouped.values():
        words = [data["text"][i] for i in idxs]
        confs = [float(data["conf"][i]) for i in idxs]
        left = min(data["left"][i] for i in idxs)
        top = min(data["top"][i] for i in idxs)
        right = max(data["left"][i] + data["width"][i] for i in idxs)
        bottom = max(data["top"][i] + data["height"][i] for i in idxs)
        lines.append({
            "text": " ".join(words),
            "confidence": round(sum(confs) / len(confs), 1),
            "box": [left, top, right - left, bottom - top],
        })
    return lines


def read_document(content: bytes, mime: str, languages: str | None = None) -> dict:
    languages = languages or get_settings().ocr_languages
    pytesseract.pytesseract.tesseract_cmd = get_settings().tesseract_cmd
    pages = []
    for number, img in enumerate(_page_images(content, mime), start=1):
        lines = _lines(img, languages)
        pages.append({"page": number, "width": img.width, "height": img.height, "lines": lines})
    all_lines = [line for page in pages for line in page["lines"]]
    confidences = [line["confidence"] for line in all_lines]
    return {
        "engine": ENGINE,
        "languages": languages,
        "page_count": len(pages),
        "mean_confidence": round(sum(confidences) / len(confidences), 1) if confidences else None,
        "text": "\n".join(line["text"] for line in all_lines),
        "pages": pages,
    }
