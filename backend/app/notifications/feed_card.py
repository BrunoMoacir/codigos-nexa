"""
Como cada notificação aparece no Feed de Oportunidades.

O motor de notificações gera título e frase prontos para push. O card do feed
precisa de outra coisa: um valor em R$ com período, uma linha curta de
contexto, um selo e — para o cabeçalho "Identificado" — quanto aquilo pesa por
ano no bolso do usuário. Sem isso, o frontend só tinha a frase, e o cabeçalho
ficava em R$ 0,00 mesmo com a poupança perdendo dinheiro.

Regra do impacto anual: só entra dinheiro DO usuário — perda que já está
acontecendo (tarifa que subiu, assinatura reajustada) ou ganho que ele pode
realizar hoje (poupança abaixo do CDI sobre o saldo dele, dinheiro parado,
cartão errado). Valor de referência ("a cada R$ 12.500 na poupança") e compra
que já passou não somam: somar seria fabricar dinheiro.
"""

from __future__ import annotations

import logging
import math
import re
from dataclasses import asdict, dataclass
from datetime import date
from typing import Callable, Literal, Optional

from app.core.formatacao import brl, numero
from app.notifications.notifier import Notification

logger = logging.getLogger(__name__)

Tipo = Literal["alerta", "oportunidade", "info"]
Periodo = Literal["dia", "mes", "ano"]
Impacto = Literal["perda", "ganho"]


@dataclass(frozen=True)
class CardDoFeed:
    """
    kind:          coluna do feed — alerta | oportunidade | info
    title:         título sem o emoji do push
    context:       uma linha curta ("R$ 9,90 → R$ 12,90 por mês")
    amount:        valor em destaque, sempre positivo
    period:        período do valor (dia | mes | ano); None = valor único
    tag:           selo curto em caixa alta
    annual_impact: quanto entra no "Identificado" por ano; None = não soma
    impact:        perda (já está saindo) | ganho (dá para realizar)
    """
    kind: Tipo
    title: str
    context: Optional[str] = None
    amount: Optional[float] = None
    period: Optional[Periodo] = None
    tag: Optional[str] = None
    annual_impact: Optional[float] = None
    impact: Optional[Impacto] = None

    def to_dict(self) -> dict:
        return asdict(self)


# Emoji, seletor de variação e espaço do começo do título do push.
_ANTES_DO_TEXTO = re.compile(r"^[^\w(\"'“]+")


def titulo_sem_emoji(titulo: str) -> str:
    """'⚠️ 85% do orçamento de Lazer usado' → '85% do orçamento de Lazer usado'."""
    return _ANTES_DO_TEXTO.sub("", titulo or "").strip()


def _valor(m: dict, chave: str) -> Optional[float]:
    """Número finito do metadata, ou None (ausente, texto, bool, NaN)."""
    v = m.get(chave)
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    v = float(v)
    return v if math.isfinite(v) else None


def _positivo(v: Optional[float]) -> Optional[float]:
    return round(v, 2) if v is not None and v > 0 else None


def _texto(m: dict, chave: str) -> str:
    v = m.get(chave)
    return v.strip() if isinstance(v, str) else ""


def _dia_mes(iso: str) -> str:
    try:
        d = date.fromisoformat(iso[:10])
    except (TypeError, ValueError):
        return ""
    return f"{d.day:02d}/{d.month:02d}"


def _pontos(v: Optional[float]) -> str:
    return numero(v or 0, 0)


# ── um mapeador por tipo ──────────────────────────────────────────────────


def _orcamento(n: Notification, m: dict) -> CardDoFeed:
    gasto, media, pct = _valor(m, "spent"), _valor(m, "budget"), _valor(m, "pct_consumed")
    estourado = pct is not None and pct > 100
    contexto = (
        f"{brl(gasto, 0)} gastos · média de {brl(media, 0)}/mês"
        if gasto is not None and media is not None else None
    )
    return CardDoFeed(
        kind="alerta",
        title=titulo_sem_emoji(n.title),
        context=contexto,
        amount=_positivo(gasto - media) if estourado and gasto is not None and media is not None else None,
        tag="ESTOURADO" if estourado else (f"{int(pct)}% USADO" if pct is not None else None),
    )


def _anomalia(n: Notification, m: dict) -> CardDoFeed:
    fator = _valor(m, "factor")
    return CardDoFeed(
        kind="alerta",
        title=titulo_sem_emoji(n.title),
        context=f"{numero(fator, 1)}× o seu padrão" if fator and fator > 1 else None,
        amount=_positivo(_valor(m, "amount")),
        tag="INCOMUM",
    )


def _assinatura(n: Notification, m: dict) -> CardDoFeed:
    antes, agora = _valor(m, "old_amount"), _valor(m, "new_amount")
    a_mais = _positivo(_valor(m, "annual_extra"))
    pct = _valor(m, "pct_change")
    return CardDoFeed(
        kind="alerta",
        title=titulo_sem_emoji(n.title),
        context=f"{brl(antes)} → {brl(agora)} por mês" if antes and agora else None,
        amount=a_mais,
        period="ano" if a_mais else None,
        tag=f"+{numero(pct, 0)}%" if pct else "REAJUSTE",
        annual_impact=a_mais,
        impact="perda" if a_mais else None,
    )


def _tarifa_subiu(n: Notification, m: dict) -> CardDoFeed:
    antes, agora = _valor(m, "old_amount"), _valor(m, "new_amount")
    a_mais = _positivo(_valor(m, "extra_annual"))
    return CardDoFeed(
        kind="alerta",
        title=titulo_sem_emoji(n.title),
        context=f"{brl(antes)} → {brl(agora)} por mês" if antes and agora else None,
        amount=a_mais,
        period="ano" if a_mais else None,
        tag="TARIFA SUBIU",
        annual_impact=a_mais,
        impact="perda" if a_mais else None,
    )


def _margem(n: Notification, m: dict) -> CardDoFeed:
    por_dia = _valor(m, "daily_safe")
    sem_margem = por_dia is None or por_dia <= 0
    return CardDoFeed(
        kind="alerta",
        title=titulo_sem_emoji(n.title),
        context="Quanto dá para gastar por dia sem faltar para as contas",
        amount=None if sem_margem else _positivo(por_dia),
        period=None if sem_margem else "dia",
        tag="SEM MARGEM" if sem_margem else "MARGEM BAIXA",
    )


def _poupanca(n: Notification, m: dict) -> CardDoFeed:
    perda = _positivo(_valor(m, "estimated_loss_annual_brl"))
    poupanca, cdi = _valor(m, "savings_annual_pct"), _valor(m, "cdi_annual_pct")
    sobre_o_saldo_dele = m.get("is_personalized") is True
    taxas = (
        f"rende {numero(poupanca, 2)}% a.a. · CDI {numero(cdi, 2)}% a.a."
        if poupanca is not None and cdi is not None else ""
    )
    if sobre_o_saldo_dele:
        contexto = f"Sua poupança {taxas}" if taxas else None
    else:
        referencia = _valor(m, "amount_reference_brl")
        contexto = f"A cada {brl(referencia, 0)} na poupança" if referencia else None
    return CardDoFeed(
        kind="oportunidade",
        title=titulo_sem_emoji(n.title),
        context=contexto,
        amount=perda,
        period="ano" if perda else None,
        tag="RENDE MENOS",
        # Sobre um valor de referência, o número não é do usuário: mostra, não soma.
        annual_impact=perda if sobre_o_saldo_dele else None,
        impact="ganho" if perda and sobre_o_saldo_dele else None,
    )


def _dinheiro_parado(n: Notification, m: dict) -> CardDoFeed:
    parado = _valor(m, "idle_amount")
    ganho_mes = _positivo(_valor(m, "top_gain_monthly_brl"))
    onde = _texto(m, "top_opportunity")
    contexto = " · ".join(p for p in (f"{brl(parado, 0)} parados" if parado else "", onde) if p)
    return CardDoFeed(
        kind="oportunidade",
        title=titulo_sem_emoji(n.title),
        context=contexto or None,
        amount=ganho_mes,
        period="mes" if ganho_mes else None,
        tag="DINHEIRO PARADO",
        annual_impact=round(ganho_mes * 12, 2) if ganho_mes else None,
        impact="ganho" if ganho_mes else None,
    )


def _cartao_certo(n: Notification, m: dict) -> CardDoFeed:
    por_mes = _positivo(_valor(m, "monthly_gain_missed"))
    por_ano = _positivo(_valor(m, "annual_missed")) or (round(por_mes * 12, 2) if por_mes else None)
    cartao = _texto(m, "card_name")
    return CardDoFeed(
        kind="oportunidade",
        title=titulo_sem_emoji(n.title),
        context=f"Cashback e pontos que o {cartao} daria" if cartao else None,
        amount=por_mes,
        period="mes" if por_mes else None,
        tag="CARTÃO CERTO",
        annual_impact=por_ano,
        impact="ganho" if por_ano else None,
    )


def _isencao(n: Notification, m: dict) -> CardDoFeed:
    por_dia = _valor(m, "daily_spend_needed")
    return CardDoFeed(
        kind="oportunidade",
        title=titulo_sem_emoji(n.title),
        context=f"{brl(por_dia, 0)}/dia no cartão até o fim do mês" if por_dia else None,
        tag="ANUIDADE",
    )


def _bonus_de_pontos(n: Notification, m: dict) -> CardDoFeed:
    pontos, viram = _valor(m, "user_points"), _valor(m, "equivalent")
    fim = _texto(m, "end_date")
    partes = [f"{_pontos(pontos)} → {_pontos(viram)} pontos" if pontos and viram else "", f"até {_dia_mes(fim)}" if _dia_mes(fim) else ""]
    bonus = _valor(m, "bonus_pct")
    return CardDoFeed(
        kind="oportunidade",
        title=titulo_sem_emoji(n.title),
        context=" · ".join(p for p in partes if p) or None,
        tag=f"+{numero(bonus, 0)}% BÔNUS" if bonus else "BÔNUS",
    )


def _proxima_compra(n: Notification, m: dict) -> CardDoFeed:
    pago, melhor = _texto(m, "paid_method_label"), _texto(m, "best_method_label")
    return CardDoFeed(
        kind="oportunidade",
        title=titulo_sem_emoji(n.title),
        context=f"Pagou com {pago} · {melhor} sairia mais barato" if pago and melhor else None,
        amount=_positivo(_valor(m, "potential_savings_brl")),
        # A compra já aconteceu: ensina a próxima, não é dinheiro disponível.
        tag="PRÓXIMA COMPRA",
    )


def _calendario_fiscal(n: Notification, m: dict) -> CardDoFeed:
    dias = _valor(m, "days_until_deadline")
    obrigacao = m.get("is_obligation") is True
    if dias is None:
        selo = None
    elif dias <= 0:
        selo = "VENCE HOJE" if obrigacao else "HOJE"
    elif dias == 1:
        selo = "VENCE AMANHÃ" if obrigacao else "AMANHÃ"
    else:
        selo = f"EM {int(dias)} DIAS"
    # "📅 1ª parcela do 13º salário — vence hoje": o prazo já vai no selo.
    titulo = titulo_sem_emoji(n.title).rsplit(" — ", 1)[0]
    data = _dia_mes(_texto(m, "deadline"))
    valor = _positivo(_valor(m, "estimated_amount_brl"))
    if data:
        contexto = f"{'Prazo' if obrigacao else 'Data'}: {data}" + (" · valor estimado" if valor else "")
    else:
        contexto = "Valor estimado" if valor else None
    return CardDoFeed(
        kind="alerta" if n.priority in ("CRITICAL", "WARNING") else "info",
        title=titulo,
        context=contexto,
        amount=valor,
        tag=selo,
    )


def _meta(n: Notification, m: dict) -> CardDoFeed:
    pct, falta = _valor(m, "pct_complete"), _positivo(_valor(m, "remaining_amount"))
    concluida = (_valor(m, "milestone") or 0) >= 100
    return CardDoFeed(
        kind="info",
        title=titulo_sem_emoji(n.title),
        context=f"{numero(pct, 0)}% concluída" if pct is not None else None,
        amount=None if concluida else falta,
        tag="CONCLUÍDA" if concluida else ("FALTAM" if falta else None),
    )


def _desafio(n: Notification, m: dict) -> CardDoFeed:
    pct = _valor(m, "pct_progress")
    concluido = n.type == "CHALLENGE_COMPLETED"
    return CardDoFeed(
        kind="info",
        title=titulo_sem_emoji(n.title),
        context=_texto(m, "target_label") or None,
        tag="CONCLUÍDO" if concluido else (f"{numero(pct, 0)}%" if pct is not None else None),
    )


def _score(n: Notification, m: dict) -> CardDoFeed:
    antes, agora, delta = _valor(m, "old_score"), _valor(m, "new_score"), _valor(m, "delta")
    caiu = delta is not None and delta < 0
    return CardDoFeed(
        kind="alerta" if caiu else "info",
        title=titulo_sem_emoji(n.title),
        context=f"{numero(antes, 0)} → {numero(agora, 0)} pontos" if antes is not None and agora is not None else None,
        tag=(f"{numero(delta, 0)} PONTOS" if caiu else f"+{numero(delta, 0)} PONTOS") if delta is not None else None,
    )


def _evento_de_vida(n: Notification, m: dict) -> CardDoFeed:
    return CardDoFeed(
        kind="alerta" if n.priority == "CRITICAL" else "info",
        title=titulo_sem_emoji(n.title),
        context=n.action_hint or None,
        tag="NOVA FASE",
    )


_MAPEADORES: dict[str, Callable[[Notification, dict], CardDoFeed]] = {
    "BURN_RATE_HIGH":            _orcamento,
    "ANOMALY_DETECTED":          _anomalia,
    "SUBSCRIPTION_INCREASE":     _assinatura,
    "TARIFA_AUMENTO_UNILATERAL": _tarifa_subiu,
    "SAFE_TO_SPEND_LOW":         _margem,
    "SAVINGS_BELOW_CDI":         _poupanca,
    "IDLE_MONEY_DETECTED":       _dinheiro_parado,
    "CARD_OPPORTUNITY":          _cartao_certo,
    "WAIVER_ALERT":              _isencao,
    "TRANSFER_PROMO":            _bonus_de_pontos,
    "PURCHASE_FOLLOWUP":         _proxima_compra,
    "FISCAL_SEASON":             _calendario_fiscal,
    "GOAL_PROGRESS":             _meta,
    "CHALLENGE_COMPLETED":       _desafio,
    "CHALLENGE_PROGRESS":        _desafio,
    "SCORE_IMPROVED":            _score,
    "LIFE_EVENT":                _evento_de_vida,
}


def card_do_feed(n: Notification) -> CardDoFeed:
    """
    Card do feed para uma notificação. Tipo novo, sem mapeador, sai só com
    título e coluna pela prioridade — nunca some nem quebra a lista.
    """
    m = n.metadata if isinstance(n.metadata, dict) else {}
    mapear = _MAPEADORES.get(n.type)
    if mapear is not None:
        try:
            return mapear(n, m)
        except Exception:  # metadata fora do contrato não derruba o feed
            logger.warning("card do feed: metadata inesperado em %s", n.type, exc_info=True)
    return CardDoFeed(
        kind="alerta" if n.priority in ("CRITICAL", "WARNING") else "info",
        title=titulo_sem_emoji(n.title),
    )
