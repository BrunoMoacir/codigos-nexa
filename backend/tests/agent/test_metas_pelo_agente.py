"""
Metas pelo chat — `manage_goals` cria meta e registra aporte, e só grava
depois que o usuário confirma numa mensagem seguinte.

Cada `with usuario_da_requisicao(...)` é uma mensagem do usuário (um turno),
exatamente como a rota do chat faz. A ferramenta é usada vinculada ao usuário,
como o grafo a usa.
"""

from __future__ import annotations

import re
import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import text

from app.agent import propostas
from app.agent.identity import turno_atual, usuario_da_requisicao, vincular_ao_usuario
from app.agent.tools.manage_goals import manage_goals
from app.core.database import SessionLocal

FERRAMENTA = vincular_ao_usuario(manage_goals)
PRAZO = (date.today() + timedelta(days=400)).isoformat()


@pytest.fixture(autouse=True)
def _propostas_na_memoria(monkeypatch):
    monkeypatch.setattr(propostas, "_redis", lambda: None)
    propostas._LOCAL.clear()
    yield
    propostas._LOCAL.clear()


@pytest.fixture
def usuario():
    uid = f"teste-metas-{uuid.uuid4().hex[:8]}"
    yield uid
    with SessionLocal() as db:
        db.execute(text("DELETE FROM financial_goals WHERE user_id = :u"), {"u": uid})
        db.commit()


def _metas(uid: str) -> list[dict]:
    with SessionLocal() as db:
        linhas = db.execute(
            text("SELECT name, target_amount, current_amount, target_date, goal_type, status, "
                 "monthly_contribution_needed FROM financial_goals WHERE user_id = :u"),
            {"u": uid},
        ).mappings().all()
    return [dict(l) for l in linhas]


def _turno(uid: str, **args) -> str:
    """Uma mensagem do usuário em que o agente chama a ferramenta."""
    with usuario_da_requisicao(uid):
        return FERRAMENTA.invoke({"user_id": uid, **args})


def _codigo(resposta: str) -> str:
    m = re.search(r"Código de confirmação: ([0-9A-F]{6})", resposta)
    assert m, resposta
    return m.group(1)


CRIAR = {"action": "create", "name": "Viagem para a Europa", "target_amount": 18000,
         "target_date": PRAZO, "current_amount": 3200}


class TestCriarMeta:
    def test_a_proposta_nao_grava_e_mostra_os_valores(self, usuario):
        r = _turno(usuario, **CRIAR)
        assert r.startswith("PROPOSTA — nada foi gravado ainda.")
        assert "Viagem para a Europa" in r and "tipo: viagem" in r
        assert "R$ 18.000,00" in r and "R$ 3.200,00" in r
        assert "por mês" in r
        assert _metas(usuario) == []

    def test_confirmar_na_mesma_resposta_da_proposta_nao_grava(self, usuario):
        with usuario_da_requisicao(usuario):
            codigo = _codigo(FERRAMENTA.invoke({"user_id": usuario, **CRIAR}))
            r = FERRAMENTA.invoke({"user_id": usuario, **CRIAR, "confirmation_code": codigo})
        assert r.startswith("NADA FOI GRAVADO") and "ainda não respondeu" in r
        assert _metas(usuario) == []

    def test_depois_do_sim_do_usuario_grava(self, usuario):
        codigo = _codigo(_turno(usuario, **CRIAR))
        r = _turno(usuario, **CRIAR, confirmation_code=codigo)   # nova mensagem: "pode criar"
        assert r.startswith("GRAVADO") and "Organização → Metas" in r
        [meta] = _metas(usuario)
        assert (meta["name"], meta["target_amount"], meta["current_amount"], meta["goal_type"], meta["status"]) == (
            "Viagem para a Europa", 18000.0, 3200.0, "viagem", "ACTIVE")
        assert str(meta["target_date"])[:10] == PRAZO
        assert meta["monthly_contribution_needed"] > 0
        assert propostas.pendente(usuario) is None   # a proposta não serve duas vezes

    def test_confirmar_com_outros_valores_nao_grava(self, usuario):
        codigo = _codigo(_turno(usuario, **CRIAR))
        r = _turno(usuario, **{**CRIAR, "target_amount": 25000}, confirmation_code=codigo)
        assert r.startswith("NADA FOI GRAVADO") and "não são os da proposta" in r
        assert _metas(usuario) == []

    def test_codigo_errado_nao_grava(self, usuario):
        _turno(usuario, **CRIAR)
        r = _turno(usuario, **CRIAR, confirmation_code="ABCDEF")
        assert r.startswith("NADA FOI GRAVADO") and _metas(usuario) == []

    def test_o_codigo_de_um_usuario_nao_vale_para_outro(self, usuario):
        codigo = _codigo(_turno(usuario, **CRIAR))
        outro = f"{usuario}-outro"
        try:
            r = _turno(outro, **CRIAR, confirmation_code=codigo)
            assert r.startswith("NADA FOI GRAVADO")
            assert _metas(outro) == [] and _metas(usuario) == []
        finally:
            with SessionLocal() as db:
                db.execute(text("DELETE FROM financial_goals WHERE user_id = :u"), {"u": outro})
                db.commit()

    def test_sem_contexto_de_chat_nunca_grava(self, usuario):
        """Fora de uma mensagem do chat (sem turno), a confirmação não é aceita."""
        codigo = propostas.guardar(usuario, "create", {"x": 1})
        assert propostas.pendente(usuario)["turno"] is None
        assert codigo


class TestDadosQueFaltam:
    def test_sem_valor_alvo_pede_ao_usuario(self, usuario):
        r = _turno(usuario, action="create", name="Reserva")
        assert "falta" in r and "valor-alvo" in r
        assert propostas.pendente(usuario) is None

    def test_prazo_no_passado_ou_mal_escrito(self, usuario):
        assert "prazo no futuro" in _turno(usuario, action="create", name="X", target_amount=1000, target_date="2020-01-01")
        assert "AAAA-MM-DD" in _turno(usuario, action="create", name="X", target_amount=1000, target_date="junho de 2027")

    def test_tipo_vem_do_nome_quando_nao_informado(self, usuario):
        r = _turno(usuario, action="create", name="Reserva de emergência", target_amount=20000)
        assert "tipo: emergencia" in r and "sem prazo" in r

    def test_acao_desconhecida(self, usuario):
        assert "Ação não reconhecida" in _turno(usuario, action="apagar")


class TestAporte:
    def _criar(self, uid: str, nome: str, alvo: float, atual: float = 0.0) -> None:
        codigo = _codigo(_turno(uid, action="create", name=nome, target_amount=alvo, current_amount=atual))
        assert _turno(uid, action="create", name=nome, target_amount=alvo, current_amount=atual,
                      confirmation_code=codigo).startswith("GRAVADO")

    def test_aporte_pelo_nome_parcial_depois_da_confirmacao(self, usuario):
        self._criar(usuario, "Reserva de emergência", 30000, 18400)
        r = _turno(usuario, action="contribute", goal_name="reserva", amount=1200)
        assert r.startswith("PROPOSTA") and "R$ 1.200,00" in r and "R$ 19.600,00" in r
        assert _metas(usuario)[0]["current_amount"] == 18400.0
        r = _turno(usuario, action="contribute", goal_name="reserva", amount=1200, confirmation_code=_codigo(r))
        assert r.startswith("GRAVADO")
        assert _metas(usuario)[0]["current_amount"] == 19600.0

    def test_aporte_que_completa_a_meta(self, usuario):
        self._criar(usuario, "Notebook", 5000, 4500)
        codigo = _codigo(_turno(usuario, action="contribute", goal_name="Notebook", amount=500))
        r = _turno(usuario, action="contribute", goal_name="Notebook", amount=500, confirmation_code=codigo)
        assert "CONCLUÍDA" in r and _metas(usuario)[0]["status"] == "COMPLETED"

    def test_nome_ambiguo_lista_as_metas(self, usuario):
        self._criar(usuario, "Viagem Europa", 18000)
        self._criar(usuario, "Viagem Nordeste", 6000)
        r = _turno(usuario, action="contribute", goal_name="viagem", amount=300)
        assert "Não ficou claro" in r and "Viagem Europa" in r and "Viagem Nordeste" in r

    def test_sem_metas_oferece_criar(self, usuario):
        assert "não tem metas ativas" in _turno(usuario, action="contribute", goal_name="x", amount=100)


def test_cada_mensagem_do_chat_e_um_turno_novo():
    with usuario_da_requisicao("u"):
        primeiro = turno_atual()
    with usuario_da_requisicao("u"):
        segundo = turno_atual()
    assert primeiro and segundo and primeiro != segundo
    assert turno_atual() is None
