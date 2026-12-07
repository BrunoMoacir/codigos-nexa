"""
RLS — o banco recusa a linha de outro usuário mesmo quando a aplicação erra.

Roda no Postgres configurado (o de dev localmente, o do CI no GitHub). No
dev, a aplicação conecta como DONA das tabelas e o RLS vale pelo FORCE
(modo "force"); no CI e no Railway, conecta como SUPERUSUÁRIO e o RLS vale
porque cada transação de requisição assume o papel `nexa_app` (modo
"set_role"). Os testes passam pelos dois caminhos sem saber qual é.
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import event, text
from sqlalchemy.exc import DBAPIError

from app.core import rls
from app.core.database import SessionLocal, engine

pytestmark = pytest.mark.skipif(
    engine.dialect.name != "postgresql", reason="RLS é recurso do Postgres"
)


def _postgres_no_ar() -> bool:
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


@pytest.fixture(scope="module", autouse=True)
def _exige_postgres():
    if not _postgres_no_ar():
        pytest.skip("Postgres indisponível")


@pytest.fixture
def dois_usuarios():
    """Uma mensagem de chat para A e outra para B, gravadas SEM contexto."""
    a = f"rls-a-{uuid.uuid4().hex[:10]}"
    b = f"rls-b-{uuid.uuid4().hex[:10]}"
    with SessionLocal() as db:
        for uid in (a, b):
            db.execute(
                text("INSERT INTO chat_messages (user_id, role, content) VALUES (:u, 'human', 'teste rls')"),
                {"u": uid},
            )
        db.commit()
    yield a, b
    rls.definir_usuario(None)
    with SessionLocal() as db:
        db.execute(text("DELETE FROM chat_messages WHERE user_id IN (:a, :b)"), {"a": a, "b": b})
        db.commit()


def _contar(db, *uids) -> int:
    return db.execute(
        text("SELECT count(*) FROM chat_messages WHERE user_id = ANY(:uids)"),
        {"uids": list(uids)},
    ).scalar()


class TestCatraca:
    """Toda tabela com user_id tem a política — inclusive as que vierem."""

    def test_toda_tabela_com_user_id_tem_rls_forcado_e_politica(self):
        with engine.connect() as conn:
            linhas = conn.execute(text(
                """
                SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
                       EXISTS (SELECT 1 FROM pg_policies p
                               WHERE p.schemaname = n.nspname AND p.tablename = c.relname
                                 AND p.policyname = 'isolamento_por_usuario')
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                JOIN pg_attribute a ON a.attrelid = c.oid
                WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p')
                  AND a.attname = 'user_id' AND NOT a.attisdropped
                """
            )).all()
        # Anti-vacuidade: a lista vazia passaria sem afirmar nada.
        assert len(linhas) >= 30, f"só {len(linhas)} tabelas com user_id — schema incompleto?"
        sem = sorted(t for t, ativo, forcado, politica in linhas if not (ativo and forcado and politica))
        assert not sem, (
            f"tabelas com user_id SEM isolamento por RLS: {sem}. Tabela nova com dado "
            "de usuário precisa de ENABLE+FORCE ROW LEVEL SECURITY e da política "
            "`isolamento_por_usuario` na própria migração (ver 1021115f17d6)."
        )

    def test_o_rls_esta_valendo_na_conexao_da_aplicacao(self):
        """Superusuário sem o papel nexa_app = políticas inertes."""
        with engine.connect() as conn:
            assert rls.modo(conn) in ("force", "set_role")


class TestIsolamento:

    def test_sem_contexto_tudo_continua_visivel(self, dois_usuarios):
        """Jobs, webhooks e scripts não têm usuário — e não podem quebrar."""
        a, b = dois_usuarios
        with SessionLocal() as db:
            assert _contar(db, a, b) == 2

    def test_com_contexto_so_as_linhas_do_proprio_usuario(self, dois_usuarios):
        a, b = dois_usuarios
        rls.definir_usuario(a)
        with SessionLocal() as db:
            assert _contar(db, a, b) == 1
            # A consulta "esquecida", sem filtro de dono, não alcança B
            assert _contar(db, b) == 0

    def test_insert_com_dono_alheio_e_recusado(self, dois_usuarios):
        a, b = dois_usuarios
        rls.definir_usuario(a)
        with SessionLocal() as db:
            with pytest.raises(DBAPIError, match="row-level security"):
                db.execute(
                    text("INSERT INTO chat_messages (user_id, role, content) VALUES (:u, 'human', 'x')"),
                    {"u": b},
                )
            db.rollback()

    def test_update_e_delete_nao_alcancam_a_linha_alheia(self, dois_usuarios):
        a, b = dois_usuarios
        rls.definir_usuario(a)
        with SessionLocal() as db:
            assert db.execute(
                text("UPDATE chat_messages SET content = 'invadido' WHERE user_id = :b"), {"b": b}
            ).rowcount == 0
            assert db.execute(
                text("DELETE FROM chat_messages WHERE user_id = :b"), {"b": b}
            ).rowcount == 0
            # Nem trocar o dono da própria linha para outra pessoa (WITH CHECK)
            with pytest.raises(DBAPIError, match="row-level security"):
                db.execute(
                    text("UPDATE chat_messages SET user_id = :b WHERE user_id = :a"), {"a": a, "b": b}
                )
            db.rollback()
        rls.definir_usuario(None)
        with SessionLocal() as db:
            assert db.execute(
                text("SELECT content FROM chat_messages WHERE user_id = :b"), {"b": b}
            ).scalar() == "teste rls"

    def test_o_usuario_nao_sobrevive_ao_fim_da_transacao(self, dois_usuarios):
        """
        `set_config(..., true)` é local à transação: a conexão volta ao pool
        limpa. Sem isso, o próximo request que pegasse a mesma conexão
        herdaria o usuário anterior.
        """
        a, b = dois_usuarios
        rls.definir_usuario(a)
        with SessionLocal() as db:
            assert _contar(db, a, b) == 1
            db.commit()
            rls.definir_usuario(None)
            # nova transação, mesma sessão e (provavelmente) mesma conexão
            assert _contar(db, a, b) == 2
            assert db.execute(text("SELECT current_setting('app.user_id', true)")).scalar() in (None, "")

    def test_sem_isolamento_e_explicito_e_restaura_o_usuario(self, dois_usuarios):
        a, b = dois_usuarios
        rls.definir_usuario(a)
        with rls.sem_isolamento():
            with SessionLocal() as db:
                assert _contar(db, a, b) == 2
        assert rls.usuario_atual() == a


class TestLigacaoComARequisicao:
    """A requisição autenticada é quem liga o isolamento — medido no fio."""

    def test_request_autenticado_grava_o_usuario_na_transacao(self, monkeypatch):
        import uuid

        from fastapi.testclient import TestClient

        import app.api.v1.routes.auth as auth_module
        from app.core.security import create_access_token
        from app.main import app

        # Usuário próprio: "o primeiro do banco" pulava o teste num banco novo
        # (o do CI) e pegava qualquer dado que sobrasse num banco velho.
        monkeypatch.setattr(auth_module, "_send_verification_email", lambda e, t: None)
        cadastro = TestClient(app).post("/api/v1/auth/register", json={
            "email": f"rls_{uuid.uuid4().hex[:10]}@nexa.test",
            "password": "cavalo-bateria-42", "accepted_terms": True,
        })
        assert cadastro.status_code == 201, cadastro.text
        uid = cadastro.json()["user_id"]

        vistos: list[str] = []

        def _espiar(conn, cursor, statement, parameters, context, executemany):
            if "app.user_id" in statement:
                vistos.append(str(parameters))

        event.listen(engine, "before_cursor_execute", _espiar)
        try:
            token = create_access_token({"sub": uid})
            resposta = TestClient(app).get(
                f"/api/v1/goals/{uid}", headers={"Authorization": f"Bearer {token}"}
            )
        finally:
            event.remove(engine, "before_cursor_execute", _espiar)

        assert resposta.status_code in (200, 404), resposta.text
        assert any(uid in v for v in vistos), (
            "a requisição autenticada não gravou app.user_id em nenhuma transação"
        )
