"""pluggy_items entra nas migrações (conexões Open Finance do usuário)

A tabela tem modelo ORM (`app/core/models/pluggy_item.py`) desde o início, mas
nenhuma migração a criava: ela só existia porque o `lifespan` da API roda
`Base.metadata.create_all` ao subir. Um banco montado só com
`alembic upgrade head` (CI, ambiente novo, restauração) ficava sem ela, e
`GET /pluggy/connections` / `POST /pluggy/items` respondiam 500 até a API
subir uma vez.

Bancos existentes (dev e produção) já têm a tabela, criada pelo `create_all`:
nesse caso ela é mantida como está e só se garantem os índices e a unicidade
(user_id, item_id) que o modelo declara.

Revision ID: e8a4c2f6b1d3
Revises: d7f3a1c9e5b2
Create Date: 2026-11-29 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'e8a4c2f6b1d3'
down_revision: Union[str, Sequence[str], None] = 'd7f3a1c9e5b2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    conn = op.get_bind()
    if not sa.inspect(conn).has_table("pluggy_items"):
        op.create_table(
            "pluggy_items",
            sa.Column("id", sa.String(), primary_key=True),
            sa.Column("user_id", sa.String(), nullable=False),
            sa.Column("item_id", sa.String(), nullable=False),
            sa.Column("connector_name", sa.String(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
            sa.UniqueConstraint("user_id", "item_id", name="uq_pluggy_items_user_item"),
        )
        op.create_index("ix_pluggy_items_user_id", "pluggy_items", ["user_id"])
        op.create_index("ix_pluggy_items_item_id", "pluggy_items", ["item_id"])
        return

    # Tabela criada pelo create_all: garante o que o modelo declara, sem
    # recriar nada que já exista.
    op.execute("CREATE INDEX IF NOT EXISTS ix_pluggy_items_user_id ON pluggy_items (user_id)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_pluggy_items_item_id ON pluggy_items (item_id)")
    unicidades = {u["name"] for u in sa.inspect(conn).get_unique_constraints("pluggy_items")}
    indices_unicos = {i["name"] for i in sa.inspect(conn).get_indexes("pluggy_items") if i.get("unique")}
    if "uq_pluggy_items_user_item" in unicidades | indices_unicos:
        return
    duplicadas = conn.execute(sa.text(
        "SELECT count(*) FROM (SELECT user_id, item_id FROM pluggy_items "
        "GROUP BY user_id, item_id HAVING count(*) > 1) d"
    )).scalar()
    if duplicadas:
        # Não apaga dado de usuário dentro de migração: avisa e segue. A rota
        # POST /pluggy/items já não grava o mesmo item duas vezes.
        print(f"[e8a4c2f6b1d3] pluggy_items tem {duplicadas} par(es) (user_id, item_id) "
              "repetido(s): unicidade NÃO criada. Deduplique e rode de novo.")
        return
    op.create_unique_constraint("uq_pluggy_items_user_item", "pluggy_items", ["user_id", "item_id"])


def downgrade() -> None:
    # Sem DROP de propósito: em bancos existentes a tabela é anterior a esta
    # migração (veio do create_all) e guarda as conexões bancárias reais dos
    # usuários. Voltar esta revisão não pode apagá-las.
    pass
