"""Devices the household leaves out of SPIRA from the App (APP-17, spec §12.2): later orders plan nothing on them.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-01
"""
from alembic import context, op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def _kb_target() -> bool:
    return context.get_x_argument(as_dictionary=True).get("db") == "kb"


def upgrade() -> None:
    if _kb_target():
        return
    op.execute("ALTER TABLE households ADD COLUMN excluded_devices text[] NOT NULL DEFAULT '{}'")


def downgrade() -> None:
    if _kb_target():
        return
    op.execute("ALTER TABLE households DROP COLUMN excluded_devices")
