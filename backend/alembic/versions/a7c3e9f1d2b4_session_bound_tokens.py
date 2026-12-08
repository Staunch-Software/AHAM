"""sign-in sessions: refresh tokens carry the session they belong to, so sign-out ends its access tokens at once

Revision ID: a7c3e9f1d2b4
Revises: f6a8c2e4b0d1
Create Date: 2026-12-07 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a7c3e9f1d2b4'
down_revision: Union[str, None] = 'f6a8c2e4b0d1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('refresh_tokens', sa.Column('session_id', sa.UUID(), nullable=True))
    # every existing refresh token is its own session (access tokens issued before this have no session and are
    # renewed by the apps on their first 401)
    op.execute('UPDATE refresh_tokens SET session_id = id')
    op.alter_column('refresh_tokens', 'session_id', nullable=False)
    op.create_index('ix_refresh_tokens_session_id', 'refresh_tokens', ['session_id'])


def downgrade() -> None:
    op.drop_index('ix_refresh_tokens_session_id', table_name='refresh_tokens')
    op.drop_column('refresh_tokens', 'session_id')
