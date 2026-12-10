# tests/test_borda_e_entrada.py
# A borda da API (IP real, teto de corpo, HTTPS, docs fechados) e os limites
# de entrada (senha, chat, X-Request-ID).

import os
import re
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

import app.api.v1.routes.auth as auth_module
from app.core.borda import LimiteDeCorpo, RedirecionaParaHttps
from app.core.config import settings
from app.core.ip_cliente import ip_do_cliente
from app.main import app

RAIZ = Path(__file__).resolve().parents[1]
client = TestClient(app)
AUTH = "/api/v1/auth"


# ── IP do cliente ────────────────────────────────────────────────────────────

def _req(xff: str | None = None, cliente: str = "10.0.0.5") -> Request:
    headers = [(b"x-forwarded-for", xff.encode())] if xff is not None else []
    return Request({"type": "http", "headers": headers, "client": (cliente, 1234)})


class TestIpDoCliente:
    def test_um_proxy_vale_o_ip_que_a_borda_acrescentou(self, monkeypatch):
        monkeypatch.setattr(settings, "TRUSTED_PROXY_HOPS", 1)
        # O cliente escreveu "6.6.6.6"; a borda acrescentou o IP real à direita.
        assert ip_do_cliente(_req("6.6.6.6, 200.1.2.3")) == "200.1.2.3"

    def test_forjar_o_header_nao_muda_o_ip(self, monkeypatch):
        monkeypatch.setattr(settings, "TRUSTED_PROXY_HOPS", 1)
        ips = {ip_do_cliente(_req(f"{n}.{n}.{n}.{n}, 200.1.2.3")) for n in range(1, 30)}
        assert ips == {"200.1.2.3"}

    def test_dois_proxies(self, monkeypatch):
        monkeypatch.setattr(settings, "TRUSTED_PROXY_HOPS", 2)
        assert ip_do_cliente(_req("6.6.6.6, 200.1.2.3, 10.1.1.1")) == "200.1.2.3"

    def test_sem_proxy_ignora_o_header(self, monkeypatch):
        monkeypatch.setattr(settings, "TRUSTED_PROXY_HOPS", 0)
        assert ip_do_cliente(_req("6.6.6.6")) == "10.0.0.5"

    def test_sem_header_usa_a_conexao(self, monkeypatch):
        monkeypatch.setattr(settings, "TRUSTED_PROXY_HOPS", 1)
        assert ip_do_cliente(_req()) == "10.0.0.5"
        assert ip_do_cliente(_req("  ,  ")) == "10.0.0.5"

    def test_menos_saltos_que_o_configurado_usa_o_primeiro(self, monkeypatch):
        monkeypatch.setattr(settings, "TRUSTED_PROXY_HOPS", 3)
        assert ip_do_cliente(_req("200.1.2.3")) == "200.1.2.3"


def test_ninguem_le_o_ip_cru_da_requisicao():
    """
    Catraca: `get_remote_address` e `request.client.host` confiam no que o
    uvicorn montou a partir do X-Forwarded-For mais à esquerda — o que o
    cliente escreve. Todo IP passa por ip_do_cliente.
    """
    proibidos = re.compile(r"get_remote_address|request\.client\.host")
    achados = []
    for arq in sorted((RAIZ / "app").rglob("*.py")):
        if arq.name == "ip_cliente.py":
            continue
        for n, linha in enumerate(arq.read_text(encoding="utf-8").splitlines(), 1):
            if proibidos.search(linha) and not linha.lstrip().startswith("#"):
                achados.append(f"{arq.relative_to(RAIZ)}:{n}: {linha.strip()}")
    assert not achados, "Use app.core.ip_cliente.ip_do_cliente:\n  " + "\n  ".join(achados)


# ── teto de corpo ────────────────────────────────────────────────────────────

async def _eco(request: Request):
    corpo = await request.body()
    return JSONResponse({"bytes": len(corpo)})


def _app_com_teto(max_bytes: int = 100) -> TestClient:
    mini = Starlette(routes=[Route("/", _eco, methods=["POST"])])
    return TestClient(LimiteDeCorpo(mini, max_bytes=max_bytes))


class TestLimiteDeCorpo:
    def test_dentro_do_teto_passa(self):
        r = _app_com_teto().post("/", content=b"x" * 100)
        assert r.status_code == 200 and r.json() == {"bytes": 100}

    def test_content_length_acima_recusa_sem_ler(self):
        assert _app_com_teto().post("/", content=b"x" * 101).status_code == 413

    def test_chunked_sem_tamanho_declarado_tambem_recusa(self):
        def pedacos():
            for _ in range(5):
                yield b"x" * 40

        r = _app_com_teto().post("/", content=pedacos())
        assert r.status_code == 413

    def test_content_length_invalido(self):
        r = _app_com_teto().post("/", content=b"abc", headers={"Content-Length": "abc"})
        assert r.status_code == 400

    def test_esta_montado_na_api(self):
        grande = "x" * (settings.MAX_REQUEST_BODY_BYTES + 1)
        r = client.post(AUTH + "/forgot-password", json={"email": grande})
        assert r.status_code == 413

    def test_chunked_na_api_e_413_e_nao_erro_de_parse(self):
        bloco = b"x" * 65536
        voltas = settings.MAX_REQUEST_BODY_BYTES // len(bloco) + 2

        def pedacos():
            yield b'{"email": "'
            for _ in range(voltas):
                yield bloco
            yield b'"}'

        r = client.post(AUTH + "/forgot-password", content=pedacos(),
                        headers={"Content-Type": "application/json"})
        assert r.status_code == 413
        assert r.json()["detail"] == "Corpo da requisição grande demais."


# ── HTTPS ────────────────────────────────────────────────────────────────────

class TestRedirecionaParaHttps:
    @pytest.fixture
    def c(self):
        async def ok(request):
            return JSONResponse({"ok": True})

        mini = Starlette(routes=[Route("/{p:path}", ok, methods=["GET", "POST"])])
        return TestClient(RedirecionaParaHttps(mini), follow_redirects=False)

    def test_http_na_borda_vai_para_https_com_308(self, c):
        r = c.post("/api/v1/x?a=1&b=2", headers={"x-forwarded-proto": "http", "host": "app.exemplo.com"})
        assert r.status_code == 308
        assert r.headers["location"] == "https://app.exemplo.com/api/v1/x?a=1&b=2"

    def test_https_passa(self, c):
        assert c.get("/x", headers={"x-forwarded-proto": "https"}).status_code == 200

    def test_sem_header_da_borda_passa(self, c):
        # healthcheck interno do container
        assert c.get("/health").status_code == 200


# ── produção: docs fechados e configuração mínima ───────────────────────────

def _env_producao(**extra) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith(("APP_", "SECRET_KEY", "DATA_ENC"))}
    env.update({
        "APP_ENV": "production",
        "SECRET_KEY": "s" * 64,
        "DATA_ENCRYPTION_KEYS": "k1:" + "A" * 43 + "=",
        "ALLOWED_ORIGINS": '["https://app.exemplo.com"]',
        "FRONTEND_BASE_URL": "https://app.exemplo.com",
    })
    env.update(extra)
    return env


def test_swagger_fechado_em_producao():
    codigo = "import app.main as m; print(m.app.docs_url, m.app.redoc_url, m.app.openapi_url)"
    saida = subprocess.run(
        [sys.executable, "-c", codigo], cwd=RAIZ, env=_env_producao(),
        capture_output=True, text=True, timeout=120,
    )
    assert saida.returncode == 0, saida.stderr[-2000:]
    assert saida.stdout.strip().splitlines()[-1] == "None None None"


class TestBootDeProducao:
    def _settings(self, **kw):
        from app.core.config import Settings

        base = dict(
            APP_ENV="production", SECRET_KEY="s" * 64,
            DATA_ENCRYPTION_KEYS="k1:" + "A" * 43 + "=",
            ALLOWED_ORIGINS=["https://app.exemplo.com"],
            FRONTEND_BASE_URL="https://app.exemplo.com",
        )
        base.update(kw)
        return Settings(**base)

    def test_configuracao_valida_sobe(self):
        assert self._settings().APP_ENV == "production"

    def test_secret_key_curta_recusa(self):
        with pytest.raises(ValueError, match="SECRET_KEY"):
            self._settings(SECRET_KEY="curta-demais")

    def test_link_de_email_em_http_recusa(self):
        with pytest.raises(ValueError, match="FRONTEND_BASE_URL"):
            self._settings(FRONTEND_BASE_URL="http://app.exemplo.com")

    def test_link_de_email_em_http_com_esquema_maiusculo_recusa(self):
        with pytest.raises(ValueError, match="FRONTEND_BASE_URL"):
            self._settings(FRONTEND_BASE_URL="HTTP://app.exemplo.com")

    def test_link_de_email_aceita_https_com_esquema_maiusculo(self):
        assert self._settings(FRONTEND_BASE_URL="HTTPS://app.exemplo.com").APP_ENV == "production"

    @pytest.mark.parametrize(
        "url",
        ["https://", "https:///sem-host", "https://app.exemplo.com:porta"],
    )
    def test_link_de_email_sem_host_valido_recusa(self, url):
        with pytest.raises(ValueError, match="FRONTEND_BASE_URL"):
            self._settings(FRONTEND_BASE_URL=url)


# ── X-Request-ID ─────────────────────────────────────────────────────────────

class TestRequestId:
    def test_id_bem_formado_e_ecoado(self):
        r = client.get("/health", headers={"X-Request-ID": "abc-123_x.y"})
        assert r.headers["X-Request-ID"] == "abc-123_x.y"

    @pytest.mark.parametrize("ruim", ["a" * 65, "x y", "id;drop", "<x>", "a/b"])
    def test_id_estranho_e_trocado(self, ruim):
        r = client.get("/health", headers={"X-Request-ID": ruim})
        assert r.headers["X-Request-ID"] != ruim
        assert re.fullmatch(r"[A-Za-z0-9._-]{1,64}", r.headers["X-Request-ID"])


# ── senha ────────────────────────────────────────────────────────────────────

@pytest.fixture
def sem_email(monkeypatch):
    monkeypatch.setattr(auth_module, "_send_reset_email", lambda e, t: None)
    monkeypatch.setattr(auth_module, "_send_verification_email", lambda e, t: None)


def _registrar(email: str, senha: str):
    return client.post(AUTH + "/register", json={"email": email, "password": senha, "accepted_terms": True})


class TestPoliticaDeSenha:
    @pytest.mark.parametrize("senha", ["12345678", "Password", "senha123", "QWERTY123"])
    def test_senha_de_vazamento_recusada(self, sem_email, senha):
        r = _registrar(f"pol_{uuid.uuid4().hex[:8]}@nexa.test", senha)
        assert r.status_code == 422, r.text

    def test_senha_igual_ao_email_recusada(self, sem_email):
        local = f"pol_{uuid.uuid4().hex[:8]}"
        assert _registrar(f"{local}@nexa.test", local).status_code == 422
        assert _registrar(f"{local}@nexa.test", f"{local}@nexa.test").status_code == 422

    def test_acima_de_72_bytes_recusada(self, sem_email):
        # 40 "ç" = 80 bytes: o bcrypt ignoraria o fim em silêncio
        r = _registrar(f"pol_{uuid.uuid4().hex[:8]}@nexa.test", "ç" * 40)
        assert r.status_code == 422

    def test_senha_boa_passa(self, sem_email):
        assert _registrar(f"pol_{uuid.uuid4().hex[:8]}@nexa.test", "cavalo-bateria-42").status_code == 201

    def test_login_com_senha_gigante_e_401_nao_500(self, sem_email):
        email = f"pol_{uuid.uuid4().hex[:8]}@nexa.test"
        assert _registrar(email, "cavalo-bateria-42").status_code == 201
        r = client.post(AUTH + "/token", data={"username": email, "password": "x" * 5000})
        assert r.status_code == 401


# ── chat ─────────────────────────────────────────────────────────────────────

class TestEntradaDoChat:
    def test_limites_do_modelo(self):
        from pydantic import ValidationError

        from app.agent.router import ChatRequest

        assert ChatRequest(user_id="u1", message="oi", session_id="chat-1_a").message == "oi"
        for ruim in (
            dict(user_id="u1", message=""),
            dict(user_id="u1", message="x" * 4001),
            dict(user_id="", message="oi"),
            dict(user_id="u1", message="oi", session_id="../../etc"),
            dict(user_id="u1", message="oi", session_id="s" * 101),
        ):
            with pytest.raises(ValidationError):
                ChatRequest(**ruim)
