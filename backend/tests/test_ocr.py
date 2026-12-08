"""The Tesseract reader: text, lines, confidence and PDF pages. Skipped when the tesseract program is not installed."""
import io
import json
import shutil

import pytest
from PIL import Image, ImageDraw, ImageFont

from app.core.config import get_settings
from app.services.ocr import read_document

pytestmark = pytest.mark.skipif(shutil.which(get_settings().tesseract_cmd) is None, reason="tesseract is not installed")

LINES = ["Salary Slip October 2026", "Employee ID: AHFL90001", "Net Pay: 45,230 INR"]


def _page_png() -> bytes:
    img = Image.new("RGB", (1200, 330), "white")
    draw = ImageDraw.Draw(img)
    font = ImageFont.load_default(size=56)
    for i, text in enumerate(LINES):
        draw.text((40, 40 + 95 * i), text, font=font, fill="black")
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def test_photo_is_read_into_lines_with_confidence():
    out = read_document(_page_png(), "image/png", languages="eng")
    assert out["engine"] == "tesseract"
    assert out["page_count"] == 1
    texts = [line["text"] for line in out["pages"][0]["lines"]]
    assert "Net Pay: 45,230 INR" in texts
    assert out["mean_confidence"] is not None and out["mean_confidence"] > 60
    for line in out["pages"][0]["lines"]:
        assert len(line["box"]) == 4 and line["confidence"] >= 0


def test_pdf_pages_are_rendered_and_read():
    buf = io.BytesIO()
    Image.open(io.BytesIO(_page_png())).save(buf, "PDF")
    out = read_document(buf.getvalue(), "application/pdf", languages="eng")
    assert out["page_count"] == 1
    assert "Employee ID: AHFL90001" in out["text"]


def test_output_is_json_serialisable():
    out = read_document(_page_png(), "image/png", languages="eng")
    assert json.loads(json.dumps(out, ensure_ascii=False))["text"] == out["text"]
