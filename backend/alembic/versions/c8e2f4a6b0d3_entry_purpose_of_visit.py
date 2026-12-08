"""entries: purpose of visit, a one-line subject of the meeting (app 1.6.0 on; older entries have none)

Revision ID: c8e2f4a6b0d3
Revises: 07f8d4f232a9
Create Date: 2026-12-08 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c8e2f4a6b0d3'
down_revision: Union[str, None] = '07f8d4f232a9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('sankalp_entries', sa.Column('purpose', sa.String(length=150), nullable=True))


def downgrade() -> None:
    op.drop_column('sankalp_entries', 'purpose')
