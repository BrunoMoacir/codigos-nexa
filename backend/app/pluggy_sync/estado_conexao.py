"""
app/pluggy_sync/estado_conexao.py — a conexão com o banco ainda está viva?

O consentimento Open Finance vence (12 meses no máximo), pode ser revogado no
app do banco e a conexão pode dar erro (senha trocada, MFA pendente). Antes,
o HIVE só estimava o vencimento pela data da conexão; revogação e erro não
apareciam em lugar nenhum: os dados paravam de chegar em silêncio e o agente
respondia "seus gastos deste mês" com números de meses atrás.

Aqui fica:
  • `registrar_estado` — grava o que a Pluggy informa sobre o item (status,
    executionStatus, consentExpiresAt, lastUpdatedAt). Chamado pelo sync,
    pelo webhook e ao salvar a conexão;
  • `situacao_da_conexao` — função pura: item → situação legível;
  • `estados_das_conexoes` — as conexões do usuário, com a situação de cada;
  • `resumo_para_o_agente` — o bloco que entra no system prompt do chat.

Feed (alertas), notificações (push/e-mail) e o agente leem a MESMA situação.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable, Optional

logger = logging.getLogger(__name__)

# Teto regulatório do consentimento (Res. Conjunta BCB/CMN nº 1/2020): usado
# só quando a instituição não informou a data real.
VALIDADE_ESTIMADA_DIAS = 365
DIAS_PARA_AVISAR = 30
# Último lançamento mais antigo que isso: o agente avisa até onde vão os dados.
# Mesmo limiar do widget (router_safe_to_spend._DIAS_PARA_DADO_VELHO).
DIAS_PARA_DADO_VELHO = 7

# Situações em que os dados daquele banco PARARAM de chegar.
PERDIDAS = frozenset({"vencida", "revogada", "erro", "desatualizada", "aguardando"})


@dataclass(frozen=True)
class EstadoConexao:
    item_id: str
    banco: str
    situacao: str                     # ok | vencendo | PERDIDAS | removida
    consentimento_ate: Optional[date]
    consentimento_real: bool          # data informada pela instituição (não estimada)
    dias_para_vencer: Optional[int]
    dados_ate: Optional[date]         # último dado entregue pela Pluggy, quando conhecido
    texto: str                        # frase para o usuário

    @property
    def perdida(self) -> bool:
        return self.situacao in PERDIDAS


# ── leitura do JSON da Pluggy ───────────────────────────────────────────────


def _data(valor: Any) -> Optional[datetime]:
    if not valor:
        return None
    if isinstance(valor, datetime):
        return valor if valor.tzinfo else valor.replace(tzinfo=timezone.utc)
    try:
        d = datetime.fromisoformat(str(valor).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def campos_do_item(item: dict | None, evento: str | None = None) -> dict:
    """O que gravar a partir do item da Pluggy e/ou do evento do webhook."""
    item = item if isinstance(item, dict) else {}
    campos: dict[str, Any] = {}
    status = str(item.get("status") or "").upper()
    if status:
        campos["status"] = status
    execucao = str(item.get("executionStatus") or "").upper()
    if execucao:
        campos["execution_status"] = execucao
    for origem, destino in (("consentExpiresAt", "consent_expires_at"), ("lastUpdatedAt", "last_updated_at")):
        d = _data(item.get(origem))
        if d is not None:
            campos[destino] = d
    if (evento or "").lower() == "item/deleted":
        campos["status"] = "DELETED"
    elif (evento or "").lower() == "item/error" and "status" not in campos:
        campos["status"] = "ERROR"
    if campos:
        campos["status_checked_at"] = datetime.now(timezone.utc)
    return campos


def registrar_estado(
    item_id: str,
    item: dict | None = None,
    *,
    evento: str | None = None,
    user_id: str | None = None,
    db: Any = None,
) -> bool:
    """Grava o estado do item. Nunca levanta: estado é informação, não fluxo.

    Sem `db`, abre uma sessão própria: o estado sobrevive mesmo que o sync
    que o consultou falhe depois e desfaça a transação dele.
    """
    campos = campos_do_item(item, evento)
    if not item_id or not campos:
        return False
    try:
        from app.core.models.pluggy_item import PluggyItem

        def gravar(sessao) -> int:
            consulta = sessao.query(PluggyItem).filter(PluggyItem.item_id == str(item_id))
            if user_id:
                consulta = consulta.filter(PluggyItem.user_id == str(user_id))
            n = consulta.update(campos, synchronize_session=False)
            sessao.commit()
            return n

        if db is not None:
            n = gravar(db)
        else:
            from app.core import database

            with database.SessionLocal() as sessao:
                n = gravar(sessao)
        _cache_resumo.clear()
        return bool(n)
    except Exception as exc:
        if db is not None:
            try:
                db.rollback()
            except Exception:
                pass
        logger.warning("[EstadoConexao] não gravou o estado de %s: %s", item_id, exc)
        return False


def buscar_e_registrar(item_id: str, evento: str | None = None) -> None:
    """Consulta o item na Pluggy e grava o estado (tarefa de fundo do webhook)."""
    item = None
    if (evento or "").lower() != "item/deleted":
        try:
            from app.core.integrations.pluggy import PluggyClient

            item = PluggyClient().get_item(item_id)
        except Exception as exc:
            logger.info("[EstadoConexao] item %s não consultado (%s); fica o evento", item_id, exc)
    registrar_estado(item_id, item, evento=evento)


# ── situação ────────────────────────────────────────────────────────────────


def _quando(dias: int) -> str:
    if dias <= 0:
        return "hoje"
    return "amanhã" if dias == 1 else f"em {dias} dias"


def _br(d: Optional[date]) -> str:
    return d.strftime("%d/%m/%Y") if d else "—"


def situacao_da_conexao(
    *,
    item_id: str,
    banco: Optional[str],
    criado_em: Optional[datetime],
    status: Optional[str] = None,
    execution_status: Optional[str] = None,
    consent_expires_at: Optional[datetime] = None,
    last_updated_at: Optional[datetime] = None,
    hoje: Optional[date] = None,
) -> EstadoConexao:
    """Função pura: do que está gravado para a situação da conexão."""
    hoje = hoje or datetime.now(timezone.utc).date()
    nome = banco or "seu banco"
    status = (status or "").upper()
    execucao = (execution_status or "").upper()

    real = _data(consent_expires_at)
    criado = _data(criado_em)
    if real is not None:
        ate: Optional[date] = real.date()
    elif criado is not None:
        ate = (criado + timedelta(days=VALIDADE_ESTIMADA_DIAS)).date()
    else:
        ate = None
    faltam = (ate - hoje).days if ate else None
    dados_ate = _data(last_updated_at).date() if last_updated_at else None
    desde = f" Os dados param em {_br(dados_ate)}." if dados_ate else ""

    def estado(situacao: str, texto: str) -> EstadoConexao:
        return EstadoConexao(item_id, nome, situacao, ate, real is not None, faltam, dados_ate, texto)

    if status == "DELETED":
        return estado("removida", f"A conexão com {nome} foi removida.")
    if "REVOK" in execucao:
        return estado("revogada", f"A autorização dada a {nome} foi revogada no banco.{desde}")
    if (faltam is not None and faltam < 0) or "EXPIR" in execucao:
        quando = f" em {_br(ate)}" if ate and faltam is not None and faltam < 0 else ""
        return estado("vencida", f"O consentimento de {nome} venceu{quando}.{desde}")
    if status in ("LOGIN_ERROR", "ERROR"):
        return estado("erro", f"A conexão com {nome} deu erro na última atualização.{desde}")
    if status == "OUTDATED":
        return estado("desatualizada", f"A conexão com {nome} está desatualizada.{desde}")
    if status == "WAITING_USER_INPUT":
        return estado("aguardando", f"{nome} pediu uma confirmação sua para continuar enviando os dados.")
    if faltam is not None and faltam <= DIAS_PARA_AVISAR:
        estimativa = "" if real is not None else " (estimativa pela data da conexão)"
        return estado("vencendo", f"O consentimento de {nome} vence {_quando(faltam)}, em {_br(ate)}{estimativa}.")
    return estado("ok", f"Conexão com {nome} em dia.")


def situacao_do_registro(registro: Any, hoje: Optional[date] = None) -> EstadoConexao:
    """A situação de uma linha de pluggy_items."""
    return situacao_da_conexao(
        item_id=registro.item_id, banco=registro.connector_name, criado_em=registro.created_at,
        status=getattr(registro, "status", None),
        execution_status=getattr(registro, "execution_status", None),
        consent_expires_at=getattr(registro, "consent_expires_at", None),
        last_updated_at=getattr(registro, "last_updated_at", None),
        hoje=hoje,
    )


def _sem_substitutas(itens: list[tuple[Any, EstadoConexao]]) -> list[EstadoConexao]:
    """Some com a conexão problemática que já foi refeita.

    Renovar o consentimento pode criar um item NOVO na Pluggy; o antigo fica
    gravado como vencido e alertaria para sempre. Problema só conta se não
    houver um item mais novo e saudável do mesmo banco.
    """
    saudaveis: dict[str, list[datetime]] = {}
    for registro, est in itens:
        if est.situacao in ("ok", "vencendo") and registro.created_at:
            saudaveis.setdefault(est.banco.lower(), []).append(_data(registro.created_at))
    resultado = []
    for registro, est in itens:
        if est.situacao == "removida":
            continue
        if est.perdida or est.situacao == "vencendo":
            criado = _data(registro.created_at)
            mais_novas = [d for d in saudaveis.get(est.banco.lower(), []) if criado and d and d > criado]
            if mais_novas:
                continue
        resultado.append(est)
    return resultado


def estados_das_conexoes(user_id: str, hoje: Optional[date] = None) -> list[EstadoConexao]:
    """As conexões do usuário com a situação de cada uma (vazia em falha)."""
    try:
        from app.core import database
        from app.core.models.pluggy_item import PluggyItem

        with database.SessionLocal() as db:
            registros = (
                db.query(PluggyItem)
                .filter(PluggyItem.user_id == str(user_id))
                .order_by(PluggyItem.created_at.asc())
                .all()
            )
    except Exception as exc:
        logger.warning("[EstadoConexao] conexões de %s indisponíveis: %s", user_id, exc)
        return []
    return _sem_substitutas([(r, situacao_do_registro(r, hoje)) for r in registros])


def ultimo_lancamento(user_id: str) -> Optional[date]:
    try:
        from sqlalchemy import text

        from app.core import database

        with database.SessionLocal() as db:
            valor = db.execute(
                text("SELECT MAX(date) FROM transactions_clean WHERE user_id = :u"), {"u": str(user_id)}
            ).scalar()
    except Exception as exc:
        logger.warning("[EstadoConexao] último lançamento de %s indisponível: %s", user_id, exc)
        return None
    if isinstance(valor, datetime):
        return valor.date()
    return valor


# ── para o agente ───────────────────────────────────────────────────────────

_ROTULO = {
    "vencida": "VENCIDA", "revogada": "REVOGADA", "erro": "COM ERRO",
    "desatualizada": "DESATUALIZADA", "aguardando": "AGUARDANDO O USUÁRIO", "vencendo": "VENCENDO",
}


def montar_resumo(
    estados: Iterable[EstadoConexao], ultimo: Optional[date], hoje: Optional[date] = None
) -> Optional[str]:
    """Função pura: o bloco do system prompt. None sem conexão e sem extrato."""
    estados = list(estados)
    hoje = hoje or datetime.now(timezone.utc).date()
    if not estados and ultimo is None:
        return None
    linhas = [f"Hoje: {hoje.isoformat()}."]
    if ultimo is not None:
        dias = (hoje - ultimo).days
        velho = " — DADO VELHO" if dias > DIAS_PARA_DADO_VELHO else ""
        linhas.append(f"Último lançamento no extrato: {ultimo.isoformat()} (há {dias} dia(s)){velho}.")
    else:
        linhas.append("Nenhum lançamento no extrato.")
    for e in estados:
        if e.situacao == "ok":
            estimado = "" if e.consentimento_real else " (estimado)"
            ate = f", consentimento até {e.consentimento_ate.isoformat()}{estimado}" if e.consentimento_ate else ""
            linhas.append(f"- {e.banco}: em dia{ate}.")
        else:
            linhas.append(f"- {e.banco}: {_ROTULO.get(e.situacao, e.situacao.upper())} — {e.texto}")
    return "\n".join(linhas)


_cache_resumo: dict[str, tuple[float, Optional[str]]] = {}
_cache_trava = threading.Lock()
_CACHE_SEGUNDOS = 120


def resumo_para_o_agente(user_id: str) -> Optional[str]:
    """O bloco do system prompt, com cache curto: o prompt é montado a cada passo do agente."""
    agora = time.monotonic()
    with _cache_trava:
        guardado = _cache_resumo.get(user_id)
        if guardado and agora - guardado[0] < _CACHE_SEGUNDOS:
            return guardado[1]
    resumo = montar_resumo(estados_das_conexoes(user_id), ultimo_lancamento(user_id))
    with _cache_trava:
        _cache_resumo[user_id] = (agora, resumo)
    return resumo


__all__ = [
    "EstadoConexao", "PERDIDAS", "buscar_e_registrar", "campos_do_item", "estados_das_conexoes",
    "montar_resumo", "registrar_estado", "resumo_para_o_agente", "situacao_da_conexao", "situacao_do_registro",
    "ultimo_lancamento",
]
