"""merge document OCR and voice recordings branches

Revision ID: 07f8d4f232a9
Revises: a7c3e9f1d2b4, f4a1c8d35e92
Create Date: 2026-12-08 11:42:57.063060

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '07f8d4f232a9'
down_revision: Union[str, None] = ('a7c3e9f1d2b4', 'f4a1c8d35e92')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
