"""
app/agent/propostas.py — o que o agente propôs gravar e ainda espera o "sim".

Ferramenta que ESCREVE (hoje, `manage_goals`) trabalha em duas etapas: a
primeira chamada valida os dados e guarda a proposta aqui, com um código; a
segunda só grava se trouxer o mesmo código, os mesmos valores e vier de um
turno POSTERIOR ao da proposta (`identity.turno_atual`). Assim o modelo não
consegue propor e gravar na mesma resposta: o usuário precisa ter respondido
no meio.

Uma proposta por usuário — a nova substitui a anterior — e ela vence em 15
minutos. No Redis quando ele está no ar (vale entre workers); senão, na
memória do processo.
"""

from __future__ import annotations

import json
import logging
import secrets
import threading
import time
from typing import Any, Optional

from app.agent.identity import turno_atual

logger = logging.getLogger(__name__)

VALIDADE_SEGUNDOS = 15 * 60

_LOCAL: dict[str, dict[str, Any]] = {}
_TRAVA = threading.Lock()


def _redis():
    try:
        from app.core.cache import get_redis

        return get_redis()
    except Exception:  # sem Redis: a memória do processo serve
        return None


def _chave(user_id: str) -> str:
    return f"nexa:agente:proposta:{user_id}"


def guardar(user_id: str, acao: str, dados: dict[str, Any]) -> str:
    """Guarda a proposta e devolve o código que a confirmação precisa trazer."""
    registro = {
        "codigo": secrets.token_hex(3).upper(),
        "acao": acao,
        "dados": dados,
        "turno": turno_atual(),
        "criada_em": time.time(),
    }
    cliente = _redis()
    if cliente is not None:
        try:
            cliente.setex(_chave(user_id), VALIDADE_SEGUNDOS, json.dumps(registro))
            return registro["codigo"]
        except Exception as exc:
            logger.info("[Propostas] Redis indisponível (%s); guardando na memória.", exc)
    with _TRAVA:
        _LOCAL[user_id] = registro
    return registro["codigo"]


def pendente(user_id: str) -> Optional[dict[str, Any]]:
    """A proposta em aberto do usuário, ou None (nenhuma ou vencida)."""
    cliente = _redis()
    if cliente is not None:
        try:
            bruto = cliente.get(_chave(user_id))
            if bruto:
                return json.loads(bruto)
        except Exception as exc:
            logger.info("[Propostas] leitura no Redis falhou (%s); usando a memória.", exc)
    with _TRAVA:
        registro = _LOCAL.get(user_id)
        if registro and time.time() - registro["criada_em"] > VALIDADE_SEGUNDOS:
            _LOCAL.pop(user_id, None)
            return None
        return registro


def descartar(user_id: str) -> None:
    cliente = _redis()
    if cliente is not None:
        try:
            cliente.delete(_chave(user_id))
        except Exception:
            pass
    with _TRAVA:
        _LOCAL.pop(user_id, None)
