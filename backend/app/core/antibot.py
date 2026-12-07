"""
Proteção anti-robô (Cloudflare Turnstile) nas rotas públicas que disparam
custo ou e-mail sem login: cadastro, "esqueci a senha" e reenvio de
verificação.

O rate limit por IP não segura quem roda o script de muitos IPs; o desafio
segura. O widget roda no navegador (VITE_TURNSTILE_SITE_KEY), devolve um token
de uso único e o app o manda no header X-Turnstile-Token. Aqui o token é
conferido no siteverify da Cloudflare antes de tocar no banco ou mandar
e-mail.

Ligado só com TURNSTILE_SECRET_KEY. Sem ele (dev, testes) não faz nada —
e as duas chaves precisam ser configuradas juntas: segredo no servidor sem a
site key no front recusa todo cadastro.

Fecha em caso de dúvida: Cloudflare fora do ar ou resposta estranha recusam
com 503. Deixar passar quando a verificação falha seria a porta para o robô.
"""

from __future__ import annotations

import logging

import httpx
from fastapi import HTTPException, Request, status

from app.core.config import settings
from app.core.ip_cliente import ip_do_cliente

logger = logging.getLogger(__name__)

HEADER = "x-turnstile-token"
SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
# Limite documentado pela Cloudflare; acima disso nem consulta.
_MAX_TOKEN = 2048
_TIMEOUT = httpx.Timeout(5.0)

_SEM_TOKEN = "Confirme que você não é um robô e tente de novo."
_INDISPONIVEL = "Não foi possível confirmar que você não é um robô agora. Tente de novo em instantes."


def ligado() -> bool:
    return bool((getattr(settings, "TURNSTILE_SECRET_KEY", "") or "").strip())


async def _siteverify(dados: dict) -> dict:
    async with httpx.AsyncClient(timeout=_TIMEOUT) as cliente:
        resposta = await cliente.post(SITEVERIFY_URL, data=dados)
        resposta.raise_for_status()
        return resposta.json()


async def exigir_humano(request: Request, acao: str) -> None:
    """
    Recusa a requisição se o token do desafio não for válido para `acao`.

    `acao` é o data-action do widget: um token emitido no formulário de
    "esqueci a senha" não serve para o cadastro.
    """
    if not ligado():
        return

    token = (request.headers.get(HEADER) or "").strip()
    if not token or len(token) > _MAX_TOKEN:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=_SEM_TOKEN)

    try:
        resultado = await _siteverify({
            "secret": settings.TURNSTILE_SECRET_KEY.strip(),
            "response": token,
            "remoteip": ip_do_cliente(request),
        })
    except Exception as exc:
        logger.error("antibot: siteverify indisponível (%s) — recusando", type(exc).__name__)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=_INDISPONIVEL)

    if not isinstance(resultado, dict) or resultado.get("success") is not True:
        codigos = resultado.get("error-codes") if isinstance(resultado, dict) else None
        logger.info("antibot: desafio recusado em %s (%s)", acao, codigos)
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=_SEM_TOKEN)

    acao_do_token = resultado.get("action")
    if acao_do_token and acao_do_token != acao:
        logger.info("antibot: token de %r usado em %r", acao_do_token, acao)
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=_SEM_TOKEN)
