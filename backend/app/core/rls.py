"""
RLS — o banco como segunda barreira entre os dados de um usuário e outro.

A primeira barreira é a aplicação: `require_owner` e a checagem de dono em
cada handler (44/44 rotas GET medidas em test_seguranca_lgpd.py). Esta é a
que segura quando a primeira falha: um handler novo que esquece o
`WHERE user_id = ...` devolve zero linhas de outra pessoa, e um INSERT com o
`user_id` de outra pessoa é recusado pelo próprio Postgres.

Como funciona (políticas na migração 1021115f17d6):

  * `get_current_user` autentica e chama `definir_usuario(uid)`;
  * toda transação que começar dali em diante, em QUALQUER sessão SQLAlchemy
    do mesmo contexto (a do request e as `SessionLocal()` abertas pelos
    serviços), recebe `app.user_id = uid` — e, se a conexão é superusuária,
    assume o papel `nexa_app` — via `set_config(..., true)`, LOCAL À
    TRANSAÇÃO: no commit/rollback some, e a conexão volta limpa ao pool;
  * sem usuário no contexto (jobs, webhooks, scheduler, scripts, migrações)
    nada é definido e a política deixa passar, como antes.

Leitura legítima ENTRE usuários dentro de uma requisição (agregados) precisa
ser explícita: `with sem_isolamento(): ...` abrindo uma sessão NOVA no bloco
— a transação já aberta continua com o usuário que tinha.
"""
from __future__ import annotations

import logging
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Iterator, Optional

from sqlalchemy import event, text
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

PAPEL = "nexa_app"

_usuario: ContextVar[Optional[str]] = ContextVar("nexa_rls_usuario", default=None)

# Por URL do engine: "force" (conexão já sujeita às políticas), "set_role"
# (superusuária, assume PAPEL), "inerte" (superusuária sem PAPEL) ou
# "desligado" (não é Postgres).
_modos: dict[str, str] = {}


def definir_usuario(user_id: Optional[str]) -> None:
    """Liga o isolamento para o resto do contexto atual (a requisição)."""
    _usuario.set(user_id or None)


def usuario_atual() -> Optional[str]:
    return _usuario.get()


@contextmanager
def sem_isolamento() -> Iterator[None]:
    """
    Desliga o isolamento dentro do bloco, para leitura ENTRE usuários que é
    parte do produto (agregados, rankings). Abra uma sessão nova aqui dentro:
    uma transação que já começou mantém o usuário com que começou.
    """
    token = _usuario.set(None)
    try:
        yield
    finally:
        _usuario.reset(token)


def _detectar_modo(connection) -> str:
    if connection.dialect.name != "postgresql":
        return "desligado"
    linha = connection.execute(text(
        """
        SELECT r.rolsuper OR r.rolbypassrls,
               EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :papel),
               CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :papel)
                    THEN pg_has_role(current_user, :papel, 'MEMBER') ELSE false END
        FROM pg_roles r WHERE r.rolname = current_user
        """
    ), {"papel": PAPEL}).first()
    ignora_rls, _tem_papel, pode_assumir = (linha or (False, False, False))
    if not ignora_rls:
        return "force"
    if pode_assumir:
        return "set_role"
    logger.error(
        "[RLS] A aplicação conecta ao Postgres como SUPERUSUÁRIO (ou com BYPASSRLS) "
        "e o papel %s não existe ou não pode ser assumido: as políticas de RLS NÃO "
        "estão valendo. Rode `alembic upgrade head` com um usuário que possa criar "
        "papéis, ou conecte com um usuário comum.", PAPEL,
    )
    return "inerte"


def modo(connection) -> str:
    chave = str(connection.engine.url)
    if chave not in _modos:
        _modos[chave] = _detectar_modo(connection)
    return _modos[chave]


def aplicar(connection) -> None:
    """Grava o usuário do contexto na transação corrente desta conexão."""
    uid = _usuario.get()
    if not uid:
        return
    from app.core.config import settings

    if not settings.DB_RLS_ENABLED:
        return
    m = modo(connection)
    if m in ("desligado", "inerte"):
        return
    if m == "set_role":
        connection.execute(
            text("SELECT set_config('role', :papel, true), set_config('app.user_id', :uid, true)"),
            {"papel": PAPEL, "uid": uid},
        )
    else:
        connection.execute(text("SELECT set_config('app.user_id', :uid, true)"), {"uid": uid})


def aplicar_na_sessao(db) -> None:
    """
    Para a transação que JÁ estava aberta quando o usuário foi identificado:
    `get_current_user` lê a linha do usuário antes de saber quem ele é, e a
    sessão do request segue nessa mesma transação até o primeiro commit.
    """
    try:
        if db is not None and db.in_transaction():
            aplicar(db.connection())
    except Exception as e:
        # Só acontece com a transação já quebrada (Postgres caiu e a leitura
        # do usuário foi para o fallback DuckDB). Não há fail-open: no
        # Postgres, um set_config que falha aborta a transação, e qualquer
        # consulta seguinte nela também falha. A próxima transação recebe o
        # usuário pelo listener `after_begin`.
        logger.warning("[RLS] Transação corrente sem o usuário aplicado: %s", e)


@event.listens_for(Session, "after_begin")
def _ao_abrir_transacao(session, transaction, connection) -> None:
    aplicar(connection)
