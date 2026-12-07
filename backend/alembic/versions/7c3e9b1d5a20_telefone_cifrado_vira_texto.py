"""users.phone vira TEXT: o telefone passa a ser gravado cifrado

O valor cifrado (`enc:v1:<chave>:<base64>`, ver app/core/cifra.py) tem em
torno de 70 caracteres; a coluna era VARCHAR(20) e o INSERT falharia no
primeiro cadastro com telefone depois de configurar DATA_ENCRYPTION_KEYS.

Só alarga a coluna: o que já está gravado continua legível (valor sem o
prefixo é lido como está). Para cifrar o legado:
`python3 scripts/cifrar_dados_existentes.py`.

Revision ID: 7c3e9b1d5a20
Revises: 1021115f17d6
Create Date: 2026-12-07 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '7c3e9b1d5a20'
down_revision: Union[str, Sequence[str], None] = '1021115f17d6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    colunas = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("users")}
    if "phone" in colunas:
        op.alter_column("users", "phone", type_=sa.Text(), existing_nullable=True)


def downgrade() -> None:
    # Volta a VARCHAR(20) só se nada cifrado (ou maior que 20) tiver sido
    # gravado — senão o ALTER falharia no meio, ou truncaria dado.
    conn = op.get_bind()
    maior = conn.execute(sa.text("SELECT max(length(phone)) FROM users")).scalar() or 0
    if maior > 20:
        raise RuntimeError(
            "users.phone tem valores cifrados (ou com mais de 20 caracteres): "
            "decifre-os antes de voltar a coluna para VARCHAR(20)."
        )
    op.alter_column("users", "phone", type_=sa.String(20), existing_nullable=True)
