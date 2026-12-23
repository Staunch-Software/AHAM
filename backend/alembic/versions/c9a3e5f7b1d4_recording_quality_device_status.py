"""Voice quality of a recording, and what each Sales Officer's phone last reported about its permissions

Revision ID: c9a3e5f7b1d4
Revises: b8d2f4a6c1e3
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "c9a3e5f7b1d4"
down_revision = "b8d2f4a6c1e3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("recordings", sa.Column("voice_quality", sa.String(10), nullable=True))
    op.create_table(
        "device_status",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("companies.id"), nullable=False, index=True),
        sa.Column("mic", sa.Boolean, nullable=False),
        sa.Column("location", sa.Boolean, nullable=False),
        sa.Column("gps", sa.Boolean, nullable=False),
        sa.Column("notifications", sa.Boolean, nullable=False),
        sa.Column("battery_saver", sa.Boolean, nullable=False),
        sa.Column("unrestricted", sa.Boolean, nullable=False),
        sa.Column("app_version", sa.String(20), nullable=False),
        sa.Column("reported_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("device_status")
    op.drop_column("recordings", "voice_quality")
