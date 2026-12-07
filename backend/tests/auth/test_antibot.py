# tests/auth/test_antibot.py
# Turnstile nas rotas públicas que criam conta ou mandam e-mail.

import uuid

import httpx
import pytest
from fastapi.testclient import TestClient

import app.api.v1.routes.auth as auth_module
from app.core import antibot
from app.core.config import settings
from app.main import app

client = TestClient(app)
BASE = "/api/v1/auth"


@pytest.fixture
def emails(monkeypatch):
    enviados: list[tuple[str, str]] = []
    monkeypatch.setattr(auth_module, "_send_reset_email", lambda e, t: enviados.append(("reset", e)))
    monkeypatch.setattr(auth_module, "_send_verification_email", lambda e, t: enviados.append(("verify", e)))
    return enviados


@pytest.fixture
def ligado(monkeypatch):
    """Liga o Turnstile e troca o siteverify por um dublê que registra as chamadas."""
    monkeypatch.setattr(settings, "TURNSTILE_SECRET_KEY", "segredo-de-teste")
    estado = {"resposta": {"success": True, "action": "register"}, "chamadas": []}

    async def falso(dados):
        estado["chamadas"].append(dados)
        if isinstance(estado["resposta"], Exception):
            raise estado["resposta"]
        return estado["resposta"]

    monkeypatch.setattr(antibot, "_siteverify", falso)
    return estado


def _cadastro(headers=None):
    email = f"antibot_{uuid.uuid4().hex[:10]}@nexa.test"
    resp = client.post(
        BASE + "/register",
        json={"email": email, "password": "senhaForte123", "accepted_terms": True},
        headers=headers or {},
    )
    return email, resp


def _existe(email: str) -> bool:
    return client.get(BASE + "/check-email", params={"email": email}).json()["available"] is False


class TestDesligado:
    def test_sem_segredo_nao_exige_token(self, emails, monkeypatch):
        monkeypatch.setattr(settings, "TURNSTILE_SECRET_KEY", "")
        _, resp = _cadastro()
        assert resp.status_code == 201, resp.text


class TestCadastro:
    def test_sem_token_recusa_antes_de_criar_a_conta(self, emails, ligado):
        email, resp = _cadastro()
        assert resp.status_code == 403
        assert "robô" in resp.json()["detail"]
        assert ligado["chamadas"] == []
        assert not _existe(email)

    def test_token_valido_cria_a_conta(self, emails, ligado):
        email, resp = _cadastro({"X-Turnstile-Token": "tok-ok"})
        assert resp.status_code == 201, resp.text
        assert _existe(email)
        (dados,) = ligado["chamadas"]
        assert dados["secret"] == "segredo-de-teste"
        assert dados["response"] == "tok-ok"
        assert dados["remoteip"]

    def test_token_recusado_pela_cloudflare(self, emails, ligado):
        ligado["resposta"] = {"success": False, "error-codes": ["invalid-input-response"]}
        email, resp = _cadastro({"X-Turnstile-Token": "tok-ruim"})
        assert resp.status_code == 403
        assert not _existe(email)

    def test_token_de_outro_formulario_nao_serve(self, emails, ligado):
        ligado["resposta"] = {"success": True, "action": "forgot_password"}
        email, resp = _cadastro({"X-Turnstile-Token": "tok-de-outra-tela"})
        assert resp.status_code == 403
        assert not _existe(email)

    def test_cloudflare_fora_do_ar_fecha(self, emails, ligado):
        ligado["resposta"] = httpx.ConnectTimeout("sem rede")
        email, resp = _cadastro({"X-Turnstile-Token": "tok-ok"})
        assert resp.status_code == 503
        assert not _existe(email)

    def test_token_gigante_nem_consulta(self, emails, ligado):
        _, resp = _cadastro({"X-Turnstile-Token": "x" * 5000})
        assert resp.status_code == 403
        assert ligado["chamadas"] == []


class TestRotasDeEmail:
    def test_esqueci_a_senha_sem_token_nao_manda_email(self, emails, ligado, monkeypatch):
        monkeypatch.setattr(settings, "TURNSTILE_SECRET_KEY", "")
        email, resp = _cadastro()
        assert resp.status_code == 201
        monkeypatch.setattr(settings, "TURNSTILE_SECRET_KEY", "segredo-de-teste")
        emails.clear()

        resp = client.post(BASE + "/forgot-password", json={"email": email})
        assert resp.status_code == 403
        assert emails == []

        ligado["resposta"] = {"success": True, "action": "forgot_password"}
        resp = client.post(BASE + "/forgot-password", json={"email": email},
                           headers={"X-Turnstile-Token": "tok-ok"})
        assert resp.status_code == 202
        assert emails == [("reset", email)]

    def test_reenvio_de_verificacao_sem_token(self, emails, ligado):
        resp = client.post(BASE + "/resend-verification", json={"email": "alguem@nexa.test"})
        assert resp.status_code == 403
        assert emails == []


class TestSiteverifyDeVerdade:
    """O caminho HTTP real, com o transporte do httpx trocado por um dublê."""

    @pytest.fixture
    def transporte(self, monkeypatch):
        estado = {"status": 200, "json": {"success": True}, "pedidos": []}

        def responder(pedido: httpx.Request) -> httpx.Response:
            estado["pedidos"].append(pedido)
            return httpx.Response(estado["status"], json=estado["json"])

        original = httpx.AsyncClient

        def cliente(*a, **kw):
            kw["transport"] = httpx.MockTransport(responder)
            return original(*a, **kw)

        monkeypatch.setattr(antibot.httpx, "AsyncClient", cliente)
        return estado

    @pytest.mark.asyncio
    async def test_posta_form_no_endpoint_da_cloudflare(self, transporte):
        assert await antibot._siteverify({"secret": "s", "response": "r"}) == {"success": True}
        (pedido,) = transporte["pedidos"]
        assert str(pedido.url) == antibot.SITEVERIFY_URL
        assert pedido.method == "POST"
        assert b"secret=s" in pedido.content and b"response=r" in pedido.content

    @pytest.mark.asyncio
    async def test_erro_http_vira_excecao(self, transporte):
        transporte["status"] = 500
        with pytest.raises(httpx.HTTPStatusError):
            await antibot._siteverify({"secret": "s", "response": "r"})
