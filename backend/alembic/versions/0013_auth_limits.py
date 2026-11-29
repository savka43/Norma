"""Shared fixed-window authentication counters."""

import sqlalchemy as sa

from alembic import op

revision = "0013_auth_limits"
down_revision = "0012_editor_image_upload"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auth_limits",
        sa.Column("window", sa.BigInteger(), primary_key=True),
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("auth_limits")
