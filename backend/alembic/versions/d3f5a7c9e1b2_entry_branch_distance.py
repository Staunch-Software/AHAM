"""km from the branch office to the meeting point

Revision ID: d3f5a7c9e1b2
Revises: c8e2f4a6b0d3
Create Date: 2026-12-16 12:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

revision: str = 'd3f5a7c9e1b2'
down_revision: Union[str, None] = 'c8e2f4a6b0d3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('sankalp_entries', sa.Column('branch_km', sa.Numeric(7, 2), nullable=True))
    op.add_column('sankalp_entries', sa.Column('branch_km_method', sa.String(length=10), nullable=True))
    op.add_column('sankalp_entries', sa.Column('distance_status', sa.String(length=20), nullable=True))
    op.add_column('sankalp_entries', sa.Column('distance_attempts', sa.Integer(), server_default='0', nullable=False))
    op.create_index('ix_sankalp_entries_distance_status', 'sankalp_entries', ['distance_status'])
    # entries made before this release are worked out by `python -m app.backfill_distance`, once the branch
    # locations are entered (HR & Admin > Organization)


def downgrade() -> None:
    op.drop_index('ix_sankalp_entries_distance_status', table_name='sankalp_entries')
    op.drop_column('sankalp_entries', 'distance_attempts')
    op.drop_column('sankalp_entries', 'distance_status')
    op.drop_column('sankalp_entries', 'branch_km_method')
    op.drop_column('sankalp_entries', 'branch_km')
