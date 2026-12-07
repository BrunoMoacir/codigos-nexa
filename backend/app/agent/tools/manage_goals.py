# app/agent/tools/manage_goals.py
"""
Tool: manage_goals
Cria uma meta financeira ou registra um aporte numa meta existente, pelo chat.

É a primeira ferramenta do agente que GRAVA. Por isso trabalha em duas etapas,
com o usuário no meio:

  1. sem `confirmation_code` → valida, monta a PROPOSTA e devolve um código.
     Nada é gravado.
  2. com `confirmation_code` → grava, mas só se o código bater, os valores forem
     os mesmos da proposta e a chamada vier de uma mensagem POSTERIOR do
     usuário (ver app/agent/propostas.py). Na mesma resposta da proposta, não
     grava — o modelo não consegue confirmar sozinho.
"""

from __future__ import annotations

import logging
import math
import unicodedata
from datetime import date
from typing import Optional

from langchain_core.tools import tool

from app.agent import propostas
from app.agent.identity import turno_atual
from app.core.formatacao import brl

logger = logging.getLogger(__name__)

TIPOS_DE_META = ("imovel", "viagem", "carro", "educacao", "emergencia", "outros")

# Palavras do nome que entregam o tipo quando o modelo não manda um válido.
_TIPO_PELO_NOME = (
    ("emergencia", ("reserva", "emergencia", "colchao")),
    ("viagem", ("viagem", "ferias", "intercambio", "europa", "disney")),
    ("imovel", ("apartamento", "casa", "imovel", "entrada", "reforma", "terreno")),
    ("carro", ("carro", "moto", "veiculo")),
    ("educacao", ("faculdade", "curso", "pos", "mba", "escola", "educacao", "intercambio")),
)


def _sem_acento(texto: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFD", texto or "") if unicodedata.category(c) != "Mn"
    ).lower().strip()


def _valor(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return round(f, 2) if math.isfinite(f) else None


def _data(iso: Optional[str]) -> str:
    d = date.fromisoformat(iso)
    return f"{d.day:02d}/{d.month:02d}/{d.year}"


# ── validação ──────────────────────────────────────────────────────────────


def _dados_da_criacao(name, target_amount, target_date, current_amount, goal_type) -> tuple[Optional[dict], list[str]]:
    faltas: list[str] = []
    nome = (name or "").strip()
    if not nome:
        faltas.append("o nome da meta (ex.: \"Viagem para a Europa\")")
    elif len(nome) > 120:
        nome = nome[:120].rstrip()

    alvo = _valor(target_amount)
    if alvo is None or alvo <= 0:
        faltas.append("o valor-alvo em reais, maior que zero")

    guardado = _valor(current_amount) if current_amount is not None else 0.0
    if guardado is None or guardado < 0:
        faltas.append("quanto já tem guardado (zero se ainda não começou)")
    elif alvo and guardado >= alvo:
        faltas.append("um valor-alvo maior do que o que já está guardado")

    prazo = None
    if target_date:
        try:
            d = date.fromisoformat(str(target_date).strip()[:10])
        except ValueError:
            faltas.append("o prazo no formato AAAA-MM-DD (ex.: 2027-07-01)")
        else:
            if d <= date.today():
                faltas.append("um prazo no futuro")
            else:
                prazo = d.isoformat()

    tipo = _sem_acento(goal_type or "")
    if tipo not in TIPOS_DE_META:
        chave = _sem_acento(nome)
        tipo = next((t for t, palavras in _TIPO_PELO_NOME if any(p in chave for p in palavras)), "outros")

    if faltas:
        return None, faltas
    return {"name": nome, "target_amount": alvo, "current_amount": guardado or 0.0,
            "target_date": prazo, "goal_type": tipo}, []


def _metas_ativas(user_id: str) -> list:
    from app.core.database import SessionLocal
    from app.goals.tracker import GoalTracker

    with SessionLocal() as db:
        return GoalTracker(db).list_goals(user_id=user_id, status="ACTIVE")


def _escolher_meta(metas: list, goal_name: Optional[str]):
    """A meta citada pelo nome (sem acento, sem caixa; aceita parte do nome)."""
    procurado = _sem_acento(goal_name or "")
    if not procurado:
        return None, metas
    exatas = [m for m in metas if _sem_acento(m.name) == procurado]
    if len(exatas) == 1:
        return exatas[0], []
    parecidas = [m for m in metas if procurado in _sem_acento(m.name) or _sem_acento(m.name) in procurado]
    if len(parecidas) == 1:
        return parecidas[0], []
    return None, parecidas or metas


def _lista_de_metas(metas: list) -> str:
    return "; ".join(f"\"{m.name}\" ({brl(m.current_amount, 0)} de {brl(m.target_amount, 0)})" for m in metas)


# ── as duas etapas ─────────────────────────────────────────────────────────


def _instrucao_de_confirmacao(codigo: str) -> str:
    return (
        f"Código de confirmação: {codigo}\n"
        "INSTRUÇÃO: mostre esses valores ao usuário e pergunte se pode gravar. Só depois que "
        "ele responder que sim, numa NOVA mensagem, chame manage_goals de novo com os MESMOS "
        f"valores e confirmation_code=\"{codigo}\". Se ele quiser mudar algo, chame sem código "
        "para gerar uma proposta nova."
    )


def _propor_criacao(user_id: str, dados: dict) -> str:
    from app.goals.tracker import GoalTracker

    mensal = GoalTracker._calc_monthly_needed(dados["current_amount"], dados["target_amount"], dados["target_date"])
    linhas = [
        "PROPOSTA — nada foi gravado ainda.",
        f"Nova meta: \"{dados['name']}\" (tipo: {dados['goal_type']})",
        f"Valor-alvo: {brl(dados['target_amount'])} · já guardado: {brl(dados['current_amount'])}"
        + (f" · prazo: {_data(dados['target_date'])}" if dados["target_date"] else " · sem prazo"),
    ]
    if mensal:
        linhas.append(f"Para chegar no prazo: cerca de {brl(mensal)} por mês.")
    codigo = propostas.guardar(user_id, "create", dados)
    return "\n".join(linhas + [_instrucao_de_confirmacao(codigo)])


def _propor_aporte(user_id: str, meta, valor: float) -> str:
    novo = meta.current_amount + valor
    pct = min(novo / meta.target_amount * 100, 100) if meta.target_amount else 100
    linhas = [
        "PROPOSTA — nada foi gravado ainda.",
        f"Aporte de {brl(valor)} na meta \"{meta.name}\".",
        f"Fica em {brl(novo)} de {brl(meta.target_amount)} ({pct:.0f}%)"
        + (" — e a meta fica CONCLUÍDA." if novo >= meta.target_amount else "."),
    ]
    codigo = propostas.guardar(user_id, "contribute", {"goal_id": meta.goal_id, "amount": valor})
    return "\n".join(linhas + [_instrucao_de_confirmacao(codigo)])


def _conferir_confirmacao(user_id: str, acao: str, dados: dict, codigo: str) -> Optional[str]:
    """None se pode gravar; senão, o recado para o modelo."""
    pendente = propostas.pendente(user_id)
    if not pendente or pendente.get("codigo") != (codigo or "").strip().upper():
        return ("NADA FOI GRAVADO: o código não confere ou a proposta venceu (vale 15 minutos). "
                "Chame manage_goals sem confirmation_code para gerar uma proposta nova e peça a "
                "confirmação ao usuário de novo.")
    if pendente.get("acao") != acao or pendente.get("dados") != dados:
        return ("NADA FOI GRAVADO: os valores não são os da proposta que o usuário viu. Chame "
                "manage_goals sem confirmation_code com os valores novos e peça a confirmação de novo.")
    if pendente.get("turno") is None or pendente.get("turno") == turno_atual():
        return ("NADA FOI GRAVADO: o usuário ainda não respondeu à proposta. Mostre os valores, "
                "pergunte se pode gravar e espere a resposta dele numa nova mensagem.")
    return None


def _gravar_criacao(user_id: str, dados: dict) -> str:
    from app.core.cache import invalidate_user_cache
    from app.core.database import SessionLocal
    from app.goals.tracker import GoalTracker

    with SessionLocal() as db:
        meta = GoalTracker(db).create_goal(user_id=user_id, **dados)
    invalidate_user_cache(user_id)
    propostas.descartar(user_id)
    partes = [f"GRAVADO: a meta \"{meta.name}\" foi criada — {brl(meta.current_amount)} de {brl(meta.target_amount)}"]
    if meta.target_date:
        partes.append(f"até {_data(meta.target_date)}")
    texto = " ".join(partes) + "."
    if meta.monthly_contribution_needed:
        texto += f" Para chegar no prazo: {brl(meta.monthly_contribution_needed)} por mês."
    return texto + " Ela já aparece em Organização → Metas."


def _gravar_aporte(user_id: str, goal_id: str, valor: float) -> str:
    from app.core.cache import invalidate_user_cache
    from app.core.database import SessionLocal
    from app.goals.tracker import GoalTracker

    with SessionLocal() as db:
        tracker = GoalTracker(db)
        try:
            meta = tracker._load(goal_id)
        except LookupError:
            propostas.descartar(user_id)
            return "NADA FOI GRAVADO: essa meta não existe mais. Liste as metas e confirme com o usuário."
        if meta.user_id != user_id or meta.status != "ACTIVE":
            propostas.descartar(user_id)
            return "NADA FOI GRAVADO: essa meta não está mais ativa. Liste as metas e confirme com o usuário."
        meta = tracker.update_progress(goal_id=goal_id, amount_to_add=valor)
    invalidate_user_cache(user_id)
    propostas.descartar(user_id)
    if meta.status == "COMPLETED":
        return f"GRAVADO: aporte de {brl(valor)} em \"{meta.name}\" — meta CONCLUÍDA com {brl(meta.current_amount)}."
    return (f"GRAVADO: aporte de {brl(valor)} em \"{meta.name}\" — agora {brl(meta.current_amount)} de "
            f"{brl(meta.target_amount)} ({meta.progress_pct:.0f}%).")


@tool
def manage_goals(
    user_id: str,
    action: str,
    name: Optional[str] = None,
    target_amount: Optional[float] = None,
    target_date: Optional[str] = None,
    current_amount: Optional[float] = None,
    goal_type: Optional[str] = None,
    goal_name: Optional[str] = None,
    amount: Optional[float] = None,
    confirmation_code: Optional[str] = None,
) -> str:
    """
    Cria uma meta financeira ou registra um aporte numa meta existente — sempre
    em duas etapas, com a confirmação do usuário no meio.

    1ª chamada, SEM confirmation_code: valida e devolve a PROPOSTA com um código.
       Nada é gravado. Mostre a proposta ao usuário e pergunte se pode gravar.
    2ª chamada, COM confirmation_code, só depois que o usuário disser que sim numa
       nova mensagem: os MESMOS valores mais o código. Aí grava.

    Args:
        user_id: ID do usuário (obrigatório).
        action: "create" para criar uma meta, "contribute" para registrar um aporte.
        name: nome da meta nova (create). Ex.: "Viagem para a Europa".
        target_amount: valor-alvo em R$ (create).
        target_date: prazo no formato AAAA-MM-DD (create, opcional; precisa ser futuro).
        current_amount: quanto já tem guardado para ela (create, opcional; padrão 0).
        goal_type: imovel | viagem | carro | educacao | emergencia | outros (create, opcional).
        goal_name: nome da meta que recebe o aporte (contribute).
        amount: valor do aporte em R$ (contribute).
        confirmation_code: o código da proposta — só depois do "sim" do usuário.
    """
    acao = (action or "").strip().lower()
    logger.info("[Tool] manage_goals %s user=%s confirmacao=%s", acao, user_id, bool(confirmation_code))

    if acao == "create":
        dados, faltas = _dados_da_criacao(name, target_amount, target_date, current_amount, goal_type)
        if faltas:
            return "Para criar a meta, falta: " + "; ".join(faltas) + ". Pergunte ao usuário."
        if not confirmation_code:
            return _propor_criacao(user_id, dados)
        recado = _conferir_confirmacao(user_id, "create", dados, confirmation_code)
        return recado or _gravar_criacao(user_id, dados)

    if acao == "contribute":
        valor = _valor(amount)
        if valor is None or valor <= 0:
            return "Para registrar o aporte, falta o valor em reais, maior que zero. Pergunte ao usuário."
        metas = _metas_ativas(user_id)
        if not metas:
            return ("O usuário não tem metas ativas para receber o aporte. Ofereça criar uma "
                    "(manage_goals com action=\"create\").")
        meta, candidatas = _escolher_meta(metas, goal_name)
        if meta is None:
            return ("Não ficou claro em qual meta entra o aporte. Metas ativas: "
                    f"{_lista_de_metas(candidatas)}. Pergunte ao usuário qual delas.")
        if not confirmation_code:
            return _propor_aporte(user_id, meta, valor)
        recado = _conferir_confirmacao(user_id, "contribute", {"goal_id": meta.goal_id, "amount": valor},
                                       confirmation_code)
        return recado or _gravar_aporte(user_id, meta.goal_id, valor)

    return ("Ação não reconhecida. Use action=\"create\" para criar uma meta ou "
            "action=\"contribute\" para registrar um aporte.")
