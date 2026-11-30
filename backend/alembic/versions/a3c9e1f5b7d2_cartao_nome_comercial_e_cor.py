"""cartões: nome comercial do produto e cor institucional do banco

`marketing_name` (Pluggy `marketingName`) distingue a linha do cartão —
Personnalité, Black, Ultravioleta — e `primary_color` (Pluggy
`connector.primaryColor`, validada como #RRGGBB) dá a cor do banco a qualquer
emissor que o app ainda não conheça.

Colunas criadas só se faltarem: num banco montado pelo create_all depois da
mudança no modelo, elas já existem.

Revision ID: a3c9e1f5b7d2
Revises: e8a4c2f6b1d3
Create Date: 2026-11-30 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'a3c9e1f5b7d2'
down_revision: Union[str, Sequence[str], None] = 'e8a4c2f6b1d3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _colunas() -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns("credit_cards")}


def upgrade() -> None:
    existentes = _colunas()
    if "marketing_name" not in existentes:
        op.add_column("credit_cards", sa.Column("marketing_name", sa.String(120), nullable=True))
    if "primary_color" not in existentes:
        op.add_column("credit_cards", sa.Column("primary_color", sa.String(7), nullable=True))


def downgrade() -> None:
    existentes = _colunas()
    if "primary_color" in existentes:
        op.drop_column("credit_cards", "primary_color")
    if "marketing_name" in existentes:
        op.drop_column("credit_cards", "marketing_name")
