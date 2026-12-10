"""pluggy_items guarda o estado real da conexão

Antes, o vencimento do consentimento Open Finance era estimado (data da
conexão + 365 dias) e revogação/erro não ficavam gravados em lugar nenhum.
Agora o sync, o webhook e a criação da conexão gravam o que a Pluggy informa:
status, executionStatus, consentExpiresAt e lastUpdatedAt.

Só acrescenta colunas anuláveis; idempotente (a tabela pode ter sido criada
pelo create_all já com as colunas).

Revision ID: b4d8e2a6c931
Revises: 7c3e9b1d5a20
Create Date: 2026-12-08 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'b4d8e2a6c931'
down_revision: Union[str, Sequence[str], None] = '7c3e9b1d5a20'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_COLUNAS = (
    ("status", sa.String()),
    ("execution_status", sa.String()),
    ("consent_expires_at", sa.DateTime(timezone=True)),
    ("last_updated_at", sa.DateTime(timezone=True)),
    ("status_checked_at", sa.DateTime(timezone=True)),
)


def _existentes() -> set[str]:
    inspetor = sa.inspect(op.get_bind())
    if not inspetor.has_table("pluggy_items"):
        return set()
    return {c["name"] for c in inspetor.get_columns("pluggy_items")}


def upgrade() -> None:
    if not sa.inspect(op.get_bind()).has_table("pluggy_items"):
        return
    existentes = _existentes()
    for nome, tipo in _COLUNAS:
        if nome not in existentes:
            op.add_column("pluggy_items", sa.Column(nome, tipo, nullable=True))


def downgrade() -> None:
    existentes = _existentes()
    for nome, _ in reversed(_COLUNAS):
        if nome in existentes:
            op.drop_column("pluggy_items", nome)
