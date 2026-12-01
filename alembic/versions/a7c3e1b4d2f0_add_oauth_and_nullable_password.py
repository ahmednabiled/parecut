"""add oauth and nullable password

Revision ID: a7c3e1b4d2f0
Revises: 9f2b7c4d1a6e
Create Date: 2026-12-01
"""

import sqlalchemy as sa
from alembic import op

revision = "a7c3e1b4d2f0"
down_revision = "9f2b7c4d1a6e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.alter_column(
            "hashed_password",
            existing_type=sa.String(),
            nullable=True,
        )
        batch_op.add_column(sa.Column("oauth_provider", sa.String(), nullable=True))
        batch_op.add_column(sa.Column("oauth_sub", sa.String(), nullable=True))
        batch_op.create_index("ix_users_oauth_provider", ["oauth_provider"], unique=False)
        batch_op.create_index("ix_users_oauth_sub", ["oauth_sub"], unique=False)


def downgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_index("ix_users_oauth_sub")
        batch_op.drop_index("ix_users_oauth_provider")
        batch_op.drop_column("oauth_sub")
        batch_op.drop_column("oauth_provider")
        batch_op.alter_column(
            "hashed_password",
            existing_type=sa.String(),
            nullable=False,
        )
