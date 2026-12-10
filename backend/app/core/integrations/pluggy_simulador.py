"""
app/core/integrations/pluggy_simulador.py — Uma Pluggy de mentira que fala HTTP.

O `PluggyClient` de verdade conversa com este servidor exatamente como
conversaria com api.pluggy.ai: autentica em POST /auth, manda X-API-KEY,
pagina /accounts e /transactions, filtra por data, recebe 404 de item que não
existe. Os objetos são os de `pluggy_formato` — o mesmo JSON da Pluggy.

É o que permite testar o caminho REAL (cliente → sync → ETL → banco) sem
credencial e sem rede, e alimentar um ambiente de desenvolvimento com dados
que entram pela mesma porta que os de produção.

    with PluggySimulador(cenario) as sim:
        PluggyClient.BASE_URL = sim.url        # ou PLUGGY_BASE_URL=sim.url
        ...

Endpoints: POST /auth, POST /connect_token, GET /items/{id},
GET /accounts?itemId, GET /accounts/{id}, GET /transactions?accountId,
GET /investments?itemId, GET /loans?itemId, GET /financings?itemId.
"""

from __future__ import annotations

import json
import logging
import secrets
import threading
from dataclasses import dataclass, field
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Optional
from urllib.parse import parse_qs, urlparse

from app.core.integrations.pluggy_formato import pagina

logger = logging.getLogger(__name__)

_PAGE_SIZE_PADRAO = 20
_PAGE_SIZE_MAXIMO = 500


@dataclass
class CenarioPluggy:
    """O que a Pluggy "sabe" sobre os usuários: itens, contas, transações, investimentos."""
    itens: dict[str, dict] = field(default_factory=dict)              # item_id → Item
    contas: dict[str, list[dict]] = field(default_factory=dict)       # item_id → [Account]
    transacoes: dict[str, list[dict]] = field(default_factory=dict)   # account_id → [Transaction]
    investimentos: dict[str, list[dict]] = field(default_factory=dict)  # item_id → [Investment]
    client_id: str = "simulador"
    client_secret: str = "simulador"

    def conta(self, account_id: str) -> Optional[dict]:
        for contas in self.contas.values():
            for c in contas:
                if c.get("id") == account_id:
                    return c
        return None

    def juntar(self, outro: "CenarioPluggy") -> "CenarioPluggy":
        self.itens.update(outro.itens)
        self.contas.update(outro.contas)
        self.transacoes.update(outro.transacoes)
        self.investimentos.update(outro.investimentos)
        return self


class _Erro(Exception):
    def __init__(self, status: int, mensagem: str, codigo: Optional[str] = None) -> None:
        super().__init__(mensagem)
        self.status = status
        self.corpo = {"code": status, "message": mensagem, **({"codeDescription": codigo} if codigo else {})}


def _data_do_filtro(valor: Optional[str]) -> Optional[date]:
    """'2026-11-01' ou ISO completo → date (o filtro da Pluggy aceita os dois)."""
    if not valor:
        return None
    try:
        return date.fromisoformat(valor[:10])
    except ValueError:
        raise _Erro(400, f"Invalid date filter: {valor}")


def _data_da_transacao(tx: dict) -> date:
    return datetime.fromisoformat(str(tx["date"]).replace("Z", "+00:00")).date()


def _inteiro(params: dict, nome: str, padrao: int) -> int:
    bruto = (params.get(nome) or [None])[0]
    if bruto is None:
        return padrao
    try:
        return int(bruto)
    except ValueError:
        raise _Erro(400, f"Invalid {nome}: {bruto}")


class _Handler(BaseHTTPRequestHandler):
    server: "_Servidor"

    # silêncio no stderr; o log vai para o logger e para `requisicoes`
    def log_message(self, fmt: str, *args) -> None:  # noqa: D401
        logger.debug("[pluggy-simulador] " + fmt, *args)

    def _responder(self, status: int, corpo: dict) -> None:
        dados = json.dumps(corpo, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(dados)))
        self.end_headers()
        self.wfile.write(dados)

    def _corpo(self) -> dict:
        tamanho = int(self.headers.get("Content-Length") or 0)
        bruto = self.rfile.read(tamanho).decode("utf-8") if tamanho else ""
        if not bruto:
            return {}
        if "application/x-www-form-urlencoded" in (self.headers.get("Content-Type") or ""):
            return {k: v[0] for k, v in parse_qs(bruto).items()}
        try:
            corpo = json.loads(bruto)
        except json.JSONDecodeError:
            raise _Erro(400, "Invalid JSON body")
        return corpo if isinstance(corpo, dict) else {}

    def _exigir_chave(self) -> None:
        chave = self.headers.get("X-API-KEY")
        if not chave or chave not in self.server.chaves:
            raise _Erro(403, "Forbidden: missing or invalid X-API-KEY")

    def _tratar(self, metodo: str) -> None:
        url = urlparse(self.path)
        params = parse_qs(url.query)
        partes = [p for p in url.path.split("/") if p]
        self.server.requisicoes.append((metodo, url.path, {k: v[0] for k, v in params.items()}))
        try:
            corpo = self._rota(metodo, partes, params)
        except _Erro as erro:
            self._responder(erro.status, erro.corpo)
            return
        except Exception:  # nunca derruba o servidor de teste
            logger.exception("[pluggy-simulador] erro interno em %s %s", metodo, self.path)
            self._responder(500, {"code": 500, "message": "Internal error"})
            return
        self._responder(200, corpo)

    def _rota(self, metodo: str, partes: list[str], params: dict) -> dict:
        cenario = self.server.cenario

        if metodo == "POST" and partes == ["auth"]:
            corpo = self._corpo()
            if (corpo.get("clientId"), corpo.get("clientSecret")) != (cenario.client_id, cenario.client_secret):
                raise _Erro(401, "Invalid credentials")
            chave = secrets.token_urlsafe(24)
            self.server.chaves.add(chave)
            return {"apiKey": chave}

        self._exigir_chave()

        if metodo == "POST" and partes == ["connect_token"]:
            return {"accessToken": secrets.token_urlsafe(32)}

        if metodo != "GET":
            raise _Erro(404, "Not found")

        if len(partes) == 2 and partes[0] == "items":
            item = cenario.itens.get(partes[1])
            if item is None:
                raise _Erro(404, f"Item {partes[1]} not found")
            return item

        if partes == ["accounts"]:
            item_id = (params.get("itemId") or [None])[0]
            if not item_id:
                raise _Erro(400, "itemId is required")
            if item_id not in cenario.itens:
                raise _Erro(404, f"Item {item_id} not found")
            contas = cenario.contas.get(item_id, [])
            tipo = (params.get("type") or [None])[0]
            if tipo:
                contas = [c for c in contas if c.get("type") == tipo]
            return self._paginar(contas, params)

        if len(partes) == 2 and partes[0] == "accounts":
            conta = cenario.conta(partes[1])
            if conta is None:
                raise _Erro(404, f"Account {partes[1]} not found")
            return conta

        if partes == ["transactions"]:
            account_id = (params.get("accountId") or [None])[0]
            if not account_id:
                raise _Erro(400, "accountId is required")
            if cenario.conta(account_id) is None:
                raise _Erro(404, f"Account {account_id} not found")
            de = _data_do_filtro((params.get("from") or [None])[0])
            ate = _data_do_filtro((params.get("to") or [None])[0])
            txs = [
                tx for tx in cenario.transacoes.get(account_id, [])
                if (de is None or _data_da_transacao(tx) >= de) and (ate is None or _data_da_transacao(tx) <= ate)
            ]
            txs.sort(key=lambda t: t["date"], reverse=True)   # mais recente primeiro
            return self._paginar(txs, params)

        if partes in (["investments"], ["loans"], ["financings"]):
            item_id = (params.get("itemId") or [None])[0]
            if not item_id:
                raise _Erro(400, "itemId is required")
            if item_id not in cenario.itens:
                raise _Erro(404, f"Item {item_id} not found")
            dados = cenario.investimentos.get(item_id, []) if partes == ["investments"] else []
            return self._paginar(dados, params)

        raise _Erro(404, "Not found")

    def _paginar(self, resultados: list[dict], params: dict) -> dict:
        page = _inteiro(params, "page", 1)
        page_size = _inteiro(params, "pageSize", _PAGE_SIZE_PADRAO)
        if page < 1 or page_size < 1 or page_size > _PAGE_SIZE_MAXIMO:
            raise _Erro(400, f"pageSize must be between 1 and {_PAGE_SIZE_MAXIMO}")
        return pagina(resultados, page=page, page_size=page_size)

    def do_GET(self) -> None:  # noqa: N802
        self._tratar("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._tratar("POST")


class _Servidor(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, endereco, cenario: CenarioPluggy) -> None:
        super().__init__(endereco, _Handler)
        self.cenario = cenario
        self.chaves: set[str] = set()
        self.requisicoes: list[tuple[str, str, dict]] = []


class PluggySimulador:
    """Servidor da Pluggy simulada numa thread. Porta 0 = porta livre qualquer."""

    def __init__(self, cenario: CenarioPluggy, host: str = "127.0.0.1", porta: int = 0) -> None:
        self._servidor = _Servidor((host, porta), cenario)
        self._thread: Optional[threading.Thread] = None

    @property
    def cenario(self) -> CenarioPluggy:
        return self._servidor.cenario

    @property
    def url(self) -> str:
        host, porta = self._servidor.server_address[:2]
        return f"http://{host}:{porta}"

    @property
    def requisicoes(self) -> list[tuple[str, str, dict]]:
        """(método, caminho, query) de cada chamada recebida — para o teste conferir."""
        return self._servidor.requisicoes

    def iniciar(self) -> "PluggySimulador":
        self._thread = threading.Thread(target=self._servidor.serve_forever, name="pluggy-simulador", daemon=True)
        self._thread.start()
        return self

    def parar(self) -> None:
        self._servidor.shutdown()
        self._servidor.server_close()

    def __enter__(self) -> "PluggySimulador":
        return self.iniciar()

    def __exit__(self, *exc) -> None:
        self.parar()

    def servir_para_sempre(self) -> None:
        """Bloqueia servindo (uso pela linha de comando)."""
        self._servidor.serve_forever()
