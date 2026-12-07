"""voice recordings: customer consent, recordings and their processing job, region checks

Revision ID: f6a8c2e4b0d1
Revises: e5f7b1d3a9c8
Create Date: 2026-12-04 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'f6a8c2e4b0d1'
down_revision: Union[str, None] = 'e5f7b1d3a9c8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'recording_consents',
        sa.Column('id', sa.UUID(), primary_key=True),
        sa.Column('company_id', sa.UUID(), sa.ForeignKey('companies.id'), nullable=False),
        sa.Column('so_user_id', sa.UUID(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('draft_id', sa.String(64), nullable=False),
        sa.Column('decision', sa.String(10), nullable=False),
        sa.Column('purpose', sa.String(200), nullable=False),
        sa.Column('notice_version', sa.String(40), nullable=False),
        sa.Column('decided_at_device', sa.DateTime(timezone=True), nullable=False),
        sa.Column('received_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_recording_consents_company_id', 'recording_consents', ['company_id'])
    op.create_index('ix_recording_consents_so_user_id', 'recording_consents', ['so_user_id'])
    op.create_index('ix_recording_consents_draft_id', 'recording_consents', ['draft_id'])

    op.create_table(
        'recordings',
        sa.Column('id', sa.UUID(), primary_key=True),
        sa.Column('company_id', sa.UUID(), sa.ForeignKey('companies.id'), nullable=False),
        sa.Column('so_user_id', sa.UUID(), sa.ForeignKey('users.id'), nullable=False),
        sa.Column('draft_id', sa.String(64), nullable=False),
        sa.Column('entry_id', sa.UUID(), sa.ForeignKey('sankalp_entries.id'), nullable=True),
        sa.Column('mode', sa.String(20), nullable=False),
        sa.Column('language', sa.String(10), nullable=False),
        sa.Column('form_version', sa.String(40), nullable=False),
        sa.Column('consent_id', sa.UUID(), sa.ForeignKey('recording_consents.id'), nullable=True),
        sa.Column('mime_type', sa.String(40), nullable=False),
        sa.Column('size_bytes', sa.BigInteger(), nullable=False),
        sa.Column('sha256', sa.String(64), nullable=False),
        sa.Column('duration_ms', sa.Integer(), nullable=False),
        sa.Column('storage_key', sa.String(500), nullable=True),
        sa.Column('status', sa.String(20), nullable=False, server_default='uploading'),
        sa.Column('attempts', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('next_attempt_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('lease_until', sa.DateTime(timezone=True), nullable=True),
        sa.Column('lease_token', sa.UUID(), nullable=True),
        sa.Column('error_code', sa.String(40), nullable=True),
        sa.Column('transcript', sa.Text(), nullable=True),
        sa.Column('suggestions', postgresql.JSONB(), nullable=True),
        sa.Column('processing', postgresql.JSONB(), nullable=True),
        sa.Column('processed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('audio_deleted_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_recordings_company_id', 'recordings', ['company_id'])
    op.create_index('ix_recordings_so_user_id', 'recordings', ['so_user_id'])
    op.create_index('ix_recordings_draft_id', 'recordings', ['draft_id'])
    op.create_index('ix_recordings_entry_id', 'recordings', ['entry_id'])
    op.create_index('ix_recordings_status', 'recordings', ['status'])

    op.create_table(
        'speech_checks',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('speech_location', sa.String(40), nullable=False),
        sa.Column('speech_model', sa.String(40), nullable=False),
        sa.Column('gemini_location', sa.String(40), nullable=False),
        sa.Column('gemini_model', sa.String(80), nullable=False),
        sa.Column('locales', postgresql.JSONB(), nullable=False),
        sa.Column('checked_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table('speech_checks')
    for ix in ('status', 'entry_id', 'draft_id', 'so_user_id', 'company_id'):
        op.drop_index(f'ix_recordings_{ix}', table_name='recordings')
    op.drop_table('recordings')
    for ix in ('draft_id', 'so_user_id', 'company_id'):
        op.drop_index(f'ix_recording_consents_{ix}', table_name='recording_consents')
    op.drop_table('recording_consents')
