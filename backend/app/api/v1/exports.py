"""Excel copies of the tables on screen: the browser sends the rows it shows (CSV files are made in the browser)."""
import asyncio
import io
import re
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, model_validator

from app.api.deps import current_user
from app.models import User

router = APIRouter(prefix="/exports", tags=["exports"])

# Limits that keep one request from tying up the server (Checkmarx scan, finding 59). The largest table on screen,
# the disbursement register, is far below them. Excel itself holds at most 32,767 characters in a cell.
MAX_COLUMNS = 80
MAX_ROWS = 100_000
MAX_CELLS = 2_000_000
Text = Annotated[str, Field(max_length=32_767)]
Cell = Text | int | float | bool | None
# workbooks are built off the request loop, two at a time
_BUILD_SLOTS = asyncio.Semaphore(2)


class TableIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    header: list[Annotated[str, Field(max_length=200)]] = Field(min_length=1, max_length=MAX_COLUMNS)
    rows: list[Annotated[list[Cell], Field(max_length=MAX_COLUMNS)]] = Field(max_length=MAX_ROWS)

    @model_validator(mode="after")
    def _not_too_many_cells(self):
        if sum(len(r) for r in self.rows) > MAX_CELLS:
            raise ValueError(f"The table is too large to export: at most {MAX_CELLS:,} cells. Filter it first")
        return self


def _text(v: Cell) -> Cell:
    """A value Excel would run as a formula is kept as text."""
    return f"'{v}" if isinstance(v, str) and v[:1] in ("=", "+", "-", "@") else v


@router.post("/xlsx")
async def table_to_xlsx(body: TableIn, user: User = Depends(current_user)):
    async with _BUILD_SLOTS:
        data = await asyncio.to_thread(_workbook, body)
    name = re.sub(r"[^\w-]+", "_", body.name).strip("_") or "export"
    return StreamingResponse(iter([data]), headers={"Content-Disposition": f'attachment; filename="{name}.xlsx"'},
                             media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


def _workbook(body: TableIn) -> bytes:
    from openpyxl import Workbook  # noqa: PLC0415 - only needed here
    from openpyxl.styles import Font

    wb = Workbook(write_only=True)
    ws = wb.create_sheet(re.sub(r"[\[\]:*?/\\]", " ", body.name)[:31])
    ws.freeze_panes = "A2"
    widths = [len(h) for h in body.header]
    for row in body.rows[:2000]:
        for i, v in enumerate(row[:len(widths)]):
            widths[i] = max(widths[i], len(str(v or "")))
    for i, w in enumerate(widths):
        ws.column_dimensions[chr(65 + i) if i < 26 else "A" + chr(65 + i - 26)].width = min(max(w + 2, 8), 60)
    bold = Font(bold=True)
    ws.append([_cell(ws, _text(h), bold) for h in body.header])
    for row in body.rows:
        ws.append([_text(v) for v in row])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _cell(ws, value, font):
    from openpyxl.cell import WriteOnlyCell  # noqa: PLC0415

    c = WriteOnlyCell(ws, value=value)
    c.font = font
    return c
