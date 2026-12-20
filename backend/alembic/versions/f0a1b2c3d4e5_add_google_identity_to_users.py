"""Add stable Google identity to users.

Revision ID: f0a1b2c3d4e5
Revises: b4d8e2a6c931
Create Date: 2026-12-20
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "f0a1b2c3d4e5"
down_revision: str | Sequence[str] | None = "b4d8e2a6c931"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    columns = {column["name"] for column in inspector.get_columns("users")}
    if "google_sub" not in columns:
        op.add_column("users", sa.Column("google_sub", sa.String(), nullable=True))

    indexes = {index["name"]: index for index in sa.inspect(conn).get_indexes("users")}
    if not indexes.get("ix_users_google_sub", {}).get("unique"):
        op.create_index("ix_users_google_sub", "users", ["google_sub"], unique=True)


def downgrade() -> None:
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    indexes = {index["name"] for index in inspector.get_indexes("users")}
    if "ix_users_google_sub" in indexes:
        op.drop_index("ix_users_google_sub", table_name="users")
    columns = {column["name"] for column in sa.inspect(conn).get_columns("users")}
    if "google_sub" in columns:
        op.drop_column("users", "google_sub")
