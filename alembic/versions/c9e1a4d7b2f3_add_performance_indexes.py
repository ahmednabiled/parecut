"""add composite performance indexes

Revision ID: c9e1a4d7b2f3
Revises: b8d4f2e6a1c9
Create Date: 2026-12-25 16:28:00.000000

"""
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c9e1a4d7b2f3"
down_revision: Union[str, Sequence[str], None] = "b8d4f2e6a1c9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create composite indexes covering hot web-app queries."""
    op.create_index(
        "ix_users_oauth_provider_sub",
        "users",
        ["oauth_provider", "oauth_sub"],
        unique=False,
    )
    op.create_index(
        "ix_jobs_user_parent_created",
        "jobs",
        ["user_id", "parent_job_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_jobs_parent_created",
        "jobs",
        ["parent_job_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_credit_ledger_user_created",
        "credit_ledger",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_job_artifacts_job_created",
        "job_artifacts",
        ["job_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    """Drop composite performance indexes."""
    op.drop_index("ix_job_artifacts_job_created", table_name="job_artifacts")
    op.drop_index("ix_credit_ledger_user_created", table_name="credit_ledger")
    op.drop_index("ix_jobs_parent_created", table_name="jobs")
    op.drop_index("ix_jobs_user_parent_created", table_name="jobs")
    op.drop_index("ix_users_oauth_provider_sub", table_name="users")
