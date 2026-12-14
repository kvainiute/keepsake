"""agent step payloads

Revision ID: e77151c9f34a
Revises: d756616dc84a
Create Date: 2026-12-14 22:16:55.005915

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e77151c9f34a"
down_revision: str | Sequence[str] | None = "d756616dc84a"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("agent_runs") as batch:
        batch.add_column(sa.Column("step_count", sa.Integer(), server_default="0", nullable=False))
    with op.batch_alter_table("agent_steps") as batch:
        batch.add_column(sa.Column("request", sa.JSON(), nullable=True))
        batch.add_column(sa.Column("response", sa.JSON(), nullable=True))
        batch.add_column(sa.Column("stop_reason", sa.String(length=32), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("agent_steps") as batch:
        batch.drop_column("stop_reason")
        batch.drop_column("response")
        batch.drop_column("request")
    with op.batch_alter_table("agent_runs") as batch:
        batch.drop_column("step_count")
