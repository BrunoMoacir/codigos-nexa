"""RLS: cada requisição só enxerga e grava as linhas do próprio usuário

Toda tabela do schema com coluna `user_id` ganha ROW LEVEL SECURITY (ENABLE e
FORCE) e a política `isolamento_por_usuario`:

    sem `app.user_id` na transação  → todas as linhas (jobs, webhooks, scripts)
    com `app.user_id` = X           → só as linhas de X, para ler E para gravar

Quem define `app.user_id` é a aplicação, em toda transação aberta por uma
requisição autenticada (app/core/rls.py). É a segunda barreira: a primeira
continua sendo o `require_owner` / a checagem de dono em cada handler. Se um
handler esquecer o `WHERE user_id = ...`, o banco devolve zero linhas de
outra pessoa em vez de devolvê-las.

Por que FORCE: sem ele, o DONO da tabela ignora as políticas — e a aplicação
conecta como dona das tabelas no ambiente local e no CI.

Por que o papel `nexa_app`: SUPERUSUÁRIO ignora RLS mesmo com FORCE, e o
usuário `postgres` do Railway é superusuário. Lá, a aplicação assume
`nexa_app` (sem superusuário, sem BYPASSRLS) dentro de cada transação de
requisição (`set_config('role', ...)`, local à transação). O papel só é
criado quando quem roda a migração tem permissão para isso; sem ele e com
login superusuário, a aplicação loga ERROR no boot dizendo que o RLS está
inerte — ver `app.core.rls.modo`.

As tabelas são descobertas no catálogo (como o inventário LGPD): um banco
montado pelo create_all pode ter tabelas que só existem por ele. Tabela nova
com `user_id` precisa de política na própria migração —
`tests/test_rls.py::TestCatraca` reprova quem esquecer.

Revision ID: 1021115f17d6
Revises: a3c9e1f5b7d2
Create Date: 2026-12-06 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '1021115f17d6'
down_revision: Union[str, Sequence[str], None] = 'a3c9e1f5b7d2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


POLITICA = "isolamento_por_usuario"
PAPEL = "nexa_app"


def _expressao(tipo: str) -> str:
    # Coluna de texto compara direto (o índice em user_id continua servindo);
    # outro tipo (uuid) compara pelo texto, para um id que não é UUID não
    # virar erro de cast no meio de uma consulta.
    coluna = "user_id" if tipo in ("character varying", "text", "character") else "user_id::text"
    return (
        "(coalesce(current_setting('app.user_id', true), '') = '' "
        f"OR {coluna} = current_setting('app.user_id', true))"
    )


def _tabelas_com_user_id(conn) -> list[tuple[str, str]]:
    linhas = conn.execute(sa.text(
        """
        SELECT c.relname, format_type(a.atttypid, NULL)
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE n.nspname = current_schema()
          AND c.relkind IN ('r', 'p')
          AND a.attname = 'user_id'
          AND NOT a.attisdropped
        ORDER BY c.relname
        """
    ))
    return [(r[0], r[1]) for r in linhas]


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return

    for tabela, tipo in _tabelas_com_user_id(conn):
        nome = f'"{tabela}"'  # vem do catálogo, não de entrada externa
        expr = _expressao(tipo)
        op.execute(f"ALTER TABLE {nome} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {nome} FORCE ROW LEVEL SECURITY")
        op.execute(f"DROP POLICY IF EXISTS {POLITICA} ON {nome}")
        op.execute(f"CREATE POLICY {POLITICA} ON {nome} USING {expr} WITH CHECK {expr}")

    # Papel restrito para quando a aplicação conecta como superusuário.
    # Papéis são do CLUSTER (não do banco): pode já existir por outro banco.
    op.execute(f"""
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{PAPEL}') THEN
        BEGIN
          CREATE ROLE {PAPEL} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
        EXCEPTION WHEN insufficient_privilege THEN
          RAISE NOTICE 'Sem permissão para criar o papel {PAPEL}: o RLS vale pelo FORCE enquanto a aplicação não conectar como superusuário.';
          RETURN;
        END;
      END IF;

      BEGIN
        EXECUTE format('GRANT {PAPEL} TO %I', current_user);
      EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'Sem permissão para conceder {PAPEL} a %', current_user;
      END;

      EXECUTE format('GRANT USAGE ON SCHEMA %I TO {PAPEL}', current_schema());
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO {PAPEL}', current_schema());
      EXECUTE format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA %I TO {PAPEL}', current_schema());
      -- Tabelas e sequências criadas depois (migrações novas, create_all)
      -- pelo mesmo papel que roda esta migração já nascem concedidas.
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {PAPEL}', current_schema());
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO {PAPEL}', current_schema());
    END
    $$;
    """)


def downgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    for tabela, _tipo in _tabelas_com_user_id(conn):
        nome = f'"{tabela}"'
        op.execute(f"DROP POLICY IF EXISTS {POLITICA} ON {nome}")
        op.execute(f"ALTER TABLE {nome} NO FORCE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {nome} DISABLE ROW LEVEL SECURITY")
    # O papel fica: é do cluster e pode servir a outro banco. As concessões
    # deste schema saem.
    op.execute(f"""
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{PAPEL}') THEN
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON TABLES FROM {PAPEL}', current_schema());
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON SEQUENCES FROM {PAPEL}', current_schema());
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM {PAPEL}', current_schema());
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM {PAPEL}', current_schema());
        EXECUTE format('REVOKE USAGE ON SCHEMA %I FROM {PAPEL}', current_schema());
      END IF;
    END
    $$;
    """)
