"""
IP do cliente atrás de proxy — a chave do rate limit e o IP da auditoria.

O uvicorn sobe com `--proxy-headers --forwarded-allow-ips="*"`. Com "*", o
`request.client.host` que ele monta é o PRIMEIRO item do X-Forwarded-For
(uvicorn/middleware/proxy_headers.py: `if self.always_trust: return
x_forwarded_for_hosts[0]`). Só que a borda do Railway, como todo proxy,
ACRESCENTA o IP de quem a chamou ao que o cliente já mandou:

    cliente envia   X-Forwarded-For: 1.2.3.4
    a API recebe    X-Forwarded-For: 1.2.3.4, <IP real>

O primeiro item é o que o cliente escreveu. Trocando o header a cada
requisição, um atacante ganhava um balde novo de rate limit a cada tentativa:
login, cadastro, "esqueci a senha" e o chat ficavam sem limite nenhum.

A leitura certa é da DIREITA para a esquerda, pulando os saltos que a nossa
própria infraestrutura acrescenta (`TRUSTED_PROXY_HOPS`). O que estiver à
esquerda deles foi escrito pelo cliente e não identifica ninguém.
"""
from __future__ import annotations

from starlette.requests import Request


def ip_do_cliente(request: Request) -> str:
    """IP real de quem fez a requisição, imune ao X-Forwarded-For forjado."""
    from app.core.config import settings

    saltos = max(int(getattr(settings, "TRUSTED_PROXY_HOPS", 0) or 0), 0)
    if saltos:
        bruto = request.headers.get("x-forwarded-for") or ""
        partes = [p.strip() for p in bruto.split(",") if p.strip()]
        if partes:
            # Com menos itens que saltos, a requisição não passou por toda a
            # cadeia esperada; o mais à esquerda é o melhor que há.
            return partes[max(len(partes) - saltos, 0)]
    # Sem header (chamada interna, healthcheck) ou com saltos=0: o socket.
    # Atenção: com --proxy-headers o uvicorn já reescreveu client.host, mas só
    # quando o header existe — e esse caso foi tratado acima.
    return request.client.host if request.client else "unknown"
