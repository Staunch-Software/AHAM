"""repeat mobile numbers: link to the earlier entry, and refused entries an admin can accept

Revision ID: b8d2f4a6c1e3
Revises: e7a1c3b5d9f2
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "b8d2f4a6c1e3"
down_revision = "e7a1c3b5d9f2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    uid = postgresql.UUID(as_uuid=True)
    ts = sa.DateTime(timezone=True)
    op.add_column("sankalp_entries", sa.Column("repeat_of_id", uid, sa.ForeignKey("sankalp_entries.id")))
    # entries already saved: each repeat is linked to the entry of the same number just before it
    op.execute("""
        UPDATE sankalp_entries e SET repeat_of_id = p.previous
        FROM (SELECT id, lag(id) OVER (PARTITION BY company_id, phone ORDER BY submitted_at_device, id) AS previous
              FROM sankalp_entries) p
        WHERE e.id = p.id AND p.previous IS NOT NULL""")
    op.create_table(
        "refused_entries",
        sa.Column("id", uid, primary_key=True),
        sa.Column("company_id", uid, sa.ForeignKey("companies.id"), nullable=False),
        sa.Column("so_user_id", uid, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("idempotency_key", sa.String(100), nullable=False),
        sa.Column("body", postgresql.JSONB, nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("phone", sa.String(10), nullable=False),
        sa.Column("existing_entry_id", uid, sa.ForeignKey("sankalp_entries.id"), nullable=False),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),  # refused | requested | accepted | rejected
        sa.Column("request_note", sa.String(500)),
        sa.Column("requested_at", ts),
        sa.Column("decided_by", uid, sa.ForeignKey("users.id")),
        sa.Column("decided_at", ts),
        sa.Column("decision_note", sa.String(500)),
        sa.Column("entry_id", uid, sa.ForeignKey("sankalp_entries.id")),
        sa.Column("created_at", ts, server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("company_id", "idempotency_key", name="uq_refused_idempotency"),
    )
    op.create_index("ix_refused_company_status", "refused_entries", ["company_id", "status"])
    op.create_index("ix_refused_so", "refused_entries", ["so_user_id", "created_at"])


def downgrade() -> None:
    op.drop_table("refused_entries")
    op.drop_column("sankalp_entries", "repeat_of_id")
