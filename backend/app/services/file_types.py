"""What an uploaded document really is, read from its first bytes; never the uploader's Content-Type.

An attached document is served back from the app's own domain, so its type must not be the uploader's choice: an HTML
or SVG file, or a script, labelled as anything would otherwise open as part of the site (Checkmarx scan, findings
29 and 30). Only the types below are accepted; only PDFs and the common photo formats are shown in the browser, and
everything else is offered as a download.
"""
import io
import re
import zipfile
from urllib.parse import quote

PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DOC = "application/msword"
XLS = "application/vnd.ms-excel"

# accepted type -> the file name extensions that fit it (the first is used when the name's own does not fit)
EXTENSIONS: dict[str, tuple[str, ...]] = {
    PDF: ("pdf",),
    "image/jpeg": ("jpg", "jpeg", "jfif"),
    "image/png": ("png",),
    "image/webp": ("webp",),
    "image/gif": ("gif",),
    "image/bmp": ("bmp",),
    "image/tiff": ("tif", "tiff"),
    "image/heic": ("heic", "heif"),
    DOCX: ("docx",),
    XLSX: ("xlsx",),
    DOC: ("doc",),
    XLS: ("xls",),
}
# shown in the browser; every other accepted type is sent as a download
INLINE = frozenset({PDF, "image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp"})
ACCEPTED_TEXT = "Upload a PDF, a photo (JPEG, PNG, WebP, HEIC), or a Word or Excel file"

_HEIF_BRANDS = {b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1"}
_OLE2 = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # Word / Excel 97-2003


def _ext(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def sniff_document(content: bytes, filename: str = "") -> str | None:
    """The document's type from its bytes, or None when it is not one of the accepted types."""
    h = content[:16]
    if content.startswith(b"%PDF-"):
        return PDF
    if h.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if h.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if h[:4] == b"RIFF" and h[8:12] == b"WEBP":
        return "image/webp"
    if h[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if h[:2] == b"BM" and h[6:10] == b"\x00\x00\x00\x00":
        return "image/bmp"
    if h[:4] in (b"II*\x00", b"MM\x00*"):
        return "image/tiff"
    if h[4:8] == b"ftyp" and h[8:12] in _HEIF_BRANDS:
        return "image/heic"
    if h.startswith(b"PK\x03\x04"):  # Office Open XML is a zip; only the directory is read, nothing is unpacked
        try:
            names = set(zipfile.ZipFile(io.BytesIO(content)).namelist())
        except (zipfile.BadZipFile, ValueError):
            return None
        if "word/document.xml" in names:
            return DOCX
        if "xl/workbook.xml" in names:
            return XLSX
        return None
    if h.startswith(_OLE2):
        return XLS if _ext(filename) == "xls" else DOC
    return None


def fit_name(name: str, mime: str, limit: int = 200) -> str:
    """The file name with an extension that matches its real type, at most `limit` characters."""
    exts = EXTENSIONS[mime]
    base, ext = (name.rsplit(".", 1) if "." in name else (name, ""))
    if ext.lower() not in exts:
        base = name if not ext else base
        ext = exts[0]
    base = base.strip()[: limit - len(ext) - 1] or "document"
    return f"{base}.{ext}"


def content_disposition(kind: str, name: str) -> str:
    """`inline` or `attachment` with the file name; any name works (an HTTP header itself only carries Latin-1)."""
    ascii_name = re.sub(r"[^A-Za-z0-9._ -]+", "_", name).strip() or "document"
    return f"{kind}; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name, safe='')}"
