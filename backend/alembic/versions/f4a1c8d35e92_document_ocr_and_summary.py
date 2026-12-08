"""entry_documents: OCR text, confidence and summary columns

Revision ID: f4a1c8d35e92
Revises: e5f7b1d3a9c8
Create Date: 2026-12-05 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'f4a1c8d35e92'
down_revision: Union[str, None] = 'e5f7b1d3a9c8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('entry_documents', sa.Column('ocr_text', sa.Text(), nullable=True))
    op.add_column('entry_documents', sa.Column('ocr_engine', sa.String(30), nullable=True))
    op.add_column('entry_documents', sa.Column('ocr_confidence', sa.Float(), nullable=True))
    op.add_column('entry_documents', sa.Column('ocr_processed_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('entry_documents', sa.Column('summary', sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column('entry_documents', 'summary')
    op.drop_column('entry_documents', 'ocr_processed_at')
    op.drop_column('entry_documents', 'ocr_confidence')
    op.drop_column('entry_documents', 'ocr_engine')
    op.drop_column('entry_documents', 'ocr_text')
