"""loan checklist: items, per-entry answers, and whose document a file is

Revision ID: e7a1c3b5d9f2
Revises: d3f5a7c9e1b2
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "e7a1c3b5d9f2"
down_revision = "d3f5a7c9e1b2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("entry_documents", sa.Column("applicant", sa.String(12), nullable=False, server_default="applicant"))
    op.create_table(
        "checklist_items",
        sa.Column("company_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("companies.id"), primary_key=True),
        sa.Column("key", sa.String(40), primary_key=True),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("custom", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("label", sa.String(100)),
        sa.Column("applies", sa.String(12)),
        sa.Column("per_applicant", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("category", sa.String(50)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_table(
        "entry_checklists",
        sa.Column("entry_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("sankalp_entries.id"), primary_key=True),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("companies.id"), nullable=False),
        sa.Column("loan_type", sa.String(40)),
        sa.Column("income", sa.String(20)),
        sa.Column("has_co_applicant", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("imd_paid_on", sa.Date()),
        sa.Column("imd_receipt_no", sa.String(50)),
        sa.Column("imd_amount", sa.Integer()),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True)),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_entry_checklists_company_id", "entry_checklists", ["company_id"])


def downgrade() -> None:
    op.drop_table("entry_checklists")
    op.drop_table("checklist_items")
    op.drop_column("entry_documents", "applicant")
