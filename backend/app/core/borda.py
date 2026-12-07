"""
Middlewares de borda em ASGI puro: teto de corpo e redirecionamento para HTTPS.

ASGI puro (e não `@app.middleware("http")`) porque os dois precisam agir
ANTES de alguém ler o corpo e sem a cópia de request/response que o
BaseHTTPMiddleware faz.
"""
from __future__ import annotations

import json

from starlette.types import ASGIApp, Message, Receive, Scope, Send


_GRANDE_DEMAIS = "Corpo da requisição grande demais."


async def _responder(send: Send, status: int, corpo: dict, extras: list | None = None) -> None:
    dados = json.dumps(corpo, ensure_ascii=False).encode()
    await send({
        "type": "http.response.start",
        "status": status,
        "headers": [
            (b"content-type", b"application/json; charset=utf-8"),
            (b"content-length", str(len(dados)).encode()),
            *(extras or []),
        ],
    })
    await send({"type": "http.response.body", "body": dados})


class LimiteDeCorpo:
    """
    Recusa com 413 o corpo maior que `max_bytes`.

    Duas portas, porque o cliente escolhe por qual entra: `Content-Length`
    declarado (recusado antes de ler um byte) e corpo em chunks sem tamanho
    declarado (contado enquanto chega; estourou, responde 413 ali mesmo). Só a
    primeira deixava um `Transfer-Encoding: chunked` passar de graça.
    """

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or self.max_bytes <= 0:
            await self.app(scope, receive, send)
            return

        for nome, valor in scope.get("headers", []):
            if nome == b"content-length":
                try:
                    declarado = int(valor)
                except ValueError:
                    await _responder(send, 400, {"detail": "Content-Length inválido."})
                    return
                if declarado > self.max_bytes:
                    await _responder(send, 413, {"detail": _GRANDE_DEMAIS})
                    return

        recebido = 0
        resposta_iniciada = False
        recusado = False

        # Estourou no meio da leitura: a resposta 413 sai DAQUI, na hora, e o
        # app passa a ver o cliente como desconectado. Levantar exceção não
        # servia — o tratador de erro do app a capturava antes de ela voltar
        # para cá e respondia 500 (no FastAPI, 400 "error parsing the body").
        async def receive_contado() -> Message:
            nonlocal recebido, recusado, resposta_iniciada
            if recusado:
                return {"type": "http.disconnect"}
            mensagem = await receive()
            if mensagem["type"] == "http.request":
                recebido += len(mensagem.get("body", b""))
                if recebido > self.max_bytes:
                    recusado = True
                    if not resposta_iniciada:
                        resposta_iniciada = True
                        await _responder(send, 413, {"detail": _GRANDE_DEMAIS})
                    return {"type": "http.disconnect"}
            return mensagem

        async def send_vigiado(mensagem: Message) -> None:
            nonlocal resposta_iniciada
            if recusado:
                return  # já respondemos; o que o app mandar depois é descartado
            if mensagem["type"] == "http.response.start":
                resposta_iniciada = True
            await send(mensagem)

        try:
            await self.app(scope, receive_contado, send_vigiado)
        except Exception:
            if recusado:
                return  # o app reclamou da desconexão que nós simulamos
            raise


class RedirecionaParaHttps:
    """
    Em produção, requisição que chegou à borda em HTTP vai para HTTPS (308).

    O sinal é o `X-Forwarded-Proto` que a borda escreve. Sem o header, a
    chamada não veio pela borda — é o healthcheck do container
    (`curl http://localhost/health`) ou tráfego interno — e passa: redirecioná-la
    derrubaria o deploy. 308 (e não 301) preserva método e corpo, para um POST
    em http não virar GET em https.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        proto = ""
        host = ""
        for nome, valor in scope.get("headers", []):
            if nome == b"x-forwarded-proto":
                # "http, https" quando há mais de um salto: vale o primeiro,
                # que é o que o cliente usou para chegar à borda.
                proto = valor.decode("latin-1").split(",")[0].strip().lower()
            elif nome == b"host":
                host = valor.decode("latin-1")

        if proto != "http" or not host:
            await self.app(scope, receive, send)
            return

        caminho = scope.get("raw_path") or scope.get("path", "/").encode()
        if isinstance(caminho, bytes):
            caminho = caminho.decode("latin-1")
        consulta = scope.get("query_string", b"").decode("latin-1")
        destino = f"https://{host}{caminho}" + (f"?{consulta}" if consulta else "")
        await _responder(
            send, 308, {"detail": "Use HTTPS."},
            extras=[(b"location", destino.encode("latin-1"))],
        )
