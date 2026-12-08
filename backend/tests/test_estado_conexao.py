"""
A conexão com o banco ainda está viva? (app/pluggy_sync/estado_conexao.py)

Consentimento vencido, revogado no app do banco ou conexão com erro faziam os
dados pararem de chegar em silêncio: nenhum alerta, nenhuma notificação, e o
agente chamava de "este mês" um extrato parado há semanas. Estes testes fixam
a situação de cada conexão e o que o feed, as notificações e o agente fazem
com ela.
"""

import uuid
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.integrations import pluggy_formato
from app.core.models.pluggy_item import PluggyItem
from app.pluggy_sync import estado_conexao
from app.pluggy_sync.estado_conexao import (
    campos_do_item,
    estados_das_conexoes,
    montar_resumo,
    registrar_estado,
    situacao_da_conexao,
)

HOJE = date(2026, 12, 8)
UTC = timezone.utc


def _sit(**kw):
    base = {"item_id": "it-1", "banco": "Nubank", "criado_em": datetime(2026, 6, 1, tzinfo=UTC), "hoje": HOJE}
    base.update(kw)
    return situacao_da_conexao(**base)


# ── situação ────────────────────────────────────────────────────────────────


class TestSituacao:

    def test_conexao_recente_e_saudavel_fica_ok(self):
        e = _sit(status="UPDATED", execution_status="SUCCESS")
        assert e.situacao == "ok"
        assert not e.perdida

    def test_sem_data_real_estima_12_meses_pela_conexao(self):
        e = _sit()
        assert e.consentimento_ate == date(2027, 6, 1)
        assert e.consentimento_real is False

    def test_data_real_da_instituicao_vence_a_estimativa(self):
        e = _sit(consent_expires_at=datetime(2026, 12, 20, tzinfo=UTC))
        assert e.consentimento_ate == date(2026, 12, 20)
        assert e.consentimento_real is True
        assert e.situacao == "vencendo"
        assert e.dias_para_vencer == 12
        assert "estimativa" not in e.texto

    def test_vencendo_por_estimativa_diz_que_e_estimativa(self):
        e = _sit(criado_em=datetime(2025, 12, 20, tzinfo=UTC))
        assert e.situacao == "vencendo"
        assert "estimativa" in e.texto

    def test_consentimento_passado_vira_vencida(self):
        e = _sit(consent_expires_at=datetime(2026, 12, 1, tzinfo=UTC))
        assert e.situacao == "vencida"
        assert e.perdida
        assert "01/12/2026" in e.texto

    def test_execution_status_de_expiracao_vira_vencida(self):
        assert _sit(status="LOGIN_ERROR", execution_status="CONSENT_EXPIRED").situacao == "vencida"

    def test_revogacao_vence_qualquer_outro_status(self):
        e = _sit(status="LOGIN_ERROR", execution_status="CONSENT_REVOKED",
                 last_updated_at=datetime(2026, 11, 20, tzinfo=UTC))
        assert e.situacao == "revogada"
        assert "20/11/2026" in e.texto  # até quando vão os dados

    @pytest.mark.parametrize("status,situacao", [
        ("LOGIN_ERROR", "erro"),
        ("ERROR", "erro"),
        ("OUTDATED", "desatualizada"),
        ("WAITING_USER_INPUT", "aguardando"),
    ])
    def test_status_da_pluggy(self, status, situacao):
        e = _sit(status=status)
        assert e.situacao == situacao
        assert e.perdida

    def test_removida_nao_conta_como_perdida(self):
        e = _sit(status="DELETED")
        assert e.situacao == "removida"
        assert not e.perdida

    def test_sem_nome_do_banco_nao_quebra_a_frase(self):
        e = _sit(banco=None, status="ERROR")
        assert "seu banco" in e.texto


# ── leitura do JSON da Pluggy ───────────────────────────────────────────────


class TestCamposDoItem:

    def test_le_o_item_no_formato_exato_da_pluggy(self):
        item = pluggy_formato.item(
            "it-1", {"id": 212, "name": "Nubank", "isOpenFinance": True}, "u1",
            atualizado_em=datetime(2026, 12, 1, 9, 30, tzinfo=UTC),
            consentimento_ate=datetime(2027, 12, 1, tzinfo=UTC),
        )
        campos = campos_do_item(item)
        assert campos["status"] == "UPDATED"
        assert campos["execution_status"] == "SUCCESS"
        assert campos["consent_expires_at"] == datetime(2027, 12, 1, tzinfo=UTC)
        assert campos["last_updated_at"].date() == date(2026, 12, 1)
        assert "status_checked_at" in campos

    def test_item_deleted_marca_sem_precisar_do_item(self):
        assert campos_do_item(None, "item/deleted")["status"] == "DELETED"

    def test_item_error_sem_item_grava_erro(self):
        assert campos_do_item(None, "item/error")["status"] == "ERROR"

    def test_nada_a_gravar_nao_inventa_campo(self):
        assert campos_do_item(None) == {}
        assert campos_do_item({"consentExpiresAt": "lixo"}) == {}


# ── banco ───────────────────────────────────────────────────────────────────


@pytest.fixture
def banco(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'conexoes.db'}", connect_args={"check_same_thread": False})
    PluggyItem.__table__.create(engine)
    fabrica = sessionmaker(bind=engine)
    from app.core import database

    monkeypatch.setattr(database, "SessionLocal", fabrica)
    yield fabrica
    engine.dispose()


def _conexao(fabrica, item_id, banco="Nubank", criado=datetime(2026, 6, 1, tzinfo=UTC), user="u1", **campos):
    with fabrica() as s:
        s.add(PluggyItem(id=str(uuid.uuid4()), user_id=user, item_id=item_id,
                         connector_name=banco, created_at=criado, **campos))
        s.commit()


class TestRegistrarEstado:

    def test_grava_o_que_a_pluggy_informa(self, banco):
        _conexao(banco, "it-1")
        assert registrar_estado("it-1", {"status": "LOGIN_ERROR", "executionStatus": "CONSENT_REVOKED"})
        with banco() as s:
            item = s.query(PluggyItem).one()
        assert (item.status, item.execution_status) == ("LOGIN_ERROR", "CONSENT_REVOKED")

    def test_so_mexe_na_conexao_do_dono_informado(self, banco):
        _conexao(banco, "it-1", user="u1")
        assert registrar_estado("it-1", {"status": "ERROR"}, user_id="outro") is False
        with banco() as s:
            assert s.query(PluggyItem).one().status is None

    def test_falha_no_banco_nunca_levanta(self, monkeypatch):
        from app.core import database

        def explode():
            raise RuntimeError("sem banco")

        monkeypatch.setattr(database, "SessionLocal", explode)
        assert registrar_estado("it-1", {"status": "ERROR"}) is False


class TestConexaoRefeita:

    def test_conexao_vencida_refeita_com_item_novo_nao_alerta_mais(self, banco):
        """Renovar o consentimento pode criar um item NOVO; o antigo não pode alertar para sempre."""
        _conexao(banco, "velho", criado=datetime(2025, 11, 1, tzinfo=UTC))
        _conexao(banco, "novo", criado=datetime(2026, 12, 1, tzinfo=UTC), status="UPDATED")
        estados = estados_das_conexoes("u1", hoje=HOJE)
        assert [e.item_id for e in estados] == ["novo"]

    def test_outro_banco_saudavel_nao_esconde_o_problema(self, banco):
        _conexao(banco, "velho", banco="Itaú", criado=datetime(2025, 11, 1, tzinfo=UTC))
        _conexao(banco, "novo", banco="Nubank", criado=datetime(2026, 12, 1, tzinfo=UTC))
        situacoes = {e.item_id: e.situacao for e in estados_das_conexoes("u1", hoje=HOJE)}
        assert situacoes == {"velho": "vencida", "novo": "ok"}

    def test_conexao_removida_some_da_lista(self, banco):
        _conexao(banco, "it-1", status="DELETED")
        assert estados_das_conexoes("u1", hoje=HOJE) == []


# ── para o agente ───────────────────────────────────────────────────────────


class TestResumoParaOAgente:

    def test_sem_conexao_e_sem_extrato_nao_ha_bloco(self):
        assert montar_resumo([], None, hoje=HOJE) is None

    def test_extrato_parado_e_marcado_como_dado_velho(self):
        resumo = montar_resumo([], date(2026, 11, 20), hoje=HOJE)
        assert "2026-11-20" in resumo and "há 18 dia(s)" in resumo and "DADO VELHO" in resumo

    def test_extrato_recente_nao_e_dado_velho(self):
        assert "DADO VELHO" not in montar_resumo([], date(2026, 12, 5), hoje=HOJE)

    def test_conexao_perdida_aparece_com_rotulo_e_frase(self):
        e = _sit(status="LOGIN_ERROR", execution_status="CONSENT_REVOKED")
        resumo = montar_resumo([e], date(2026, 11, 20), hoje=HOJE)
        assert "- Nubank: REVOGADA —" in resumo

    def test_estimativa_fica_marcada_para_o_agente_nao_afirmar_data(self):
        resumo = montar_resumo([_sit(status="UPDATED")], date(2026, 12, 7), hoje=HOJE)
        assert "consentimento até 2027-06-01 (estimado)" in resumo

    def test_o_bloco_entra_no_system_prompt_da_requisicao(self):
        import app.agent.graph as graph
        from app.agent.identity import usuario_da_requisicao

        with patch("app.agent.tools.get_user_profile_context.brief_do_perfil", return_value=None), \
             patch.object(estado_conexao, "resumo_para_o_agente", return_value="- Itaú: REVOGADA — x"):
            with usuario_da_requisicao("u1"):
                prompt = graph._system_prompt_da_requisicao()
        assert prompt.startswith(graph.SYSTEM_PROMPT)
        assert "## CONEXÕES E FRESCOR DOS DADOS" in prompt
        assert "- Itaú: REVOGADA — x" in prompt

    def test_falha_nas_conexoes_nao_derruba_o_chat(self):
        import app.agent.graph as graph
        from app.agent.identity import usuario_da_requisicao

        with patch("app.agent.tools.get_user_profile_context.brief_do_perfil", return_value=None), \
             patch.object(estado_conexao, "resumo_para_o_agente", side_effect=RuntimeError("boom")):
            with usuario_da_requisicao("u1"):
                assert graph._system_prompt_da_requisicao() == graph.SYSTEM_PROMPT

    def test_o_prompt_ensina_a_avisar_antes_de_dar_numero(self):
        from app.agent.graph import SYSTEM_PROMPT

        assert "## FRESCOR DOS DADOS" in SYSTEM_PROMPT
        assert "REVOGADA" in SYSTEM_PROMPT and "DADO VELHO" in SYSTEM_PROMPT


# ── feed ────────────────────────────────────────────────────────────────────


class TestAlertasDoFeed:

    def test_conexao_perdida_e_critica_e_leva_para_reconectar(self):
        from app.forecast.router_alerts import alertas_das_conexoes

        [alerta] = alertas_das_conexoes([_sit(status="LOGIN_ERROR", execution_status="CONSENT_REVOKED")])
        assert alerta.level == "CRITICAL"
        assert alerta.type == "CONNECTION_LOST"
        assert alerta.tag == "RECONECTAR"
        assert alerta.action_url == "/connections"
        assert "Nubank" in alerta.title

    def test_vencendo_segue_a_regua_e_so_marca_estimativa_quando_e(self):
        from app.forecast.router_alerts import alertas_das_conexoes

        [real] = alertas_das_conexoes([_sit(consent_expires_at=datetime(2026, 12, 12, tzinfo=UTC))])
        assert real.level == "CRITICAL"  # T-7
        assert "estimativa" not in real.message
        [estimado] = alertas_das_conexoes([_sit(criado_em=datetime(2025, 12, 28, tzinfo=UTC))])
        assert estimado.level == "WARNING"  # T-30
        assert "estimativa" in estimado.message

    def test_conexao_em_dia_nao_gera_alerta(self):
        from app.forecast.router_alerts import alertas_das_conexoes

        assert alertas_das_conexoes([_sit(status="UPDATED")]) == []


# ── notificações (push / e-mail) ────────────────────────────────────────────


def _entrada(situacao, dias=None):
    from app.notifications.notifier import ConnectionStateInput

    return ConnectionStateInput(item_id="it-1", bank_name="Nubank", situacao=situacao,
                                message="Frase.", days_until_expiry=dias)


class TestNotificacoes:

    def test_vencendo_so_avisa_a_7_dias_ou_menos(self):
        from app.notifications.notifier import generate_connection_notifications

        assert generate_connection_notifications([_entrada("vencendo", 20)]) == []
        [n] = generate_connection_notifications([_entrada("vencendo", 7)])
        assert (n.type, n.priority) == ("CONEXAO_VENCENDO", "WARNING")
        assert "em 7 dias" in n.title

    @pytest.mark.parametrize("situacao", ["vencida", "revogada", "erro", "desatualizada", "aguardando"])
    def test_conexao_perdida_avisa_no_dia(self, situacao):
        from app.notifications.notifier import generate_connection_notifications

        [n] = generate_connection_notifications([_entrada(situacao)])
        # WARNING e não CRITICAL: CRITICAL fura a deduplicação e repetiria a cada 6h.
        assert (n.type, n.priority) == ("CONEXAO_PERDIDA", "WARNING")

    def test_vencer_depois_de_avisado_que_ia_vencer_e_aviso_novo(self):
        from app.notifications.notifier import generate_connection_notifications
        from app.notifications.state_store import compute_fingerprint

        [antes] = generate_connection_notifications([_entrada("vencendo", 3)])
        [depois] = generate_connection_notifications([_entrada("vencida")])
        [de_novo] = generate_connection_notifications([_entrada("vencida")])
        assert compute_fingerprint("u1", antes) != compute_fingerprint("u1", depois)
        assert compute_fingerprint("u1", depois) == compute_fingerprint("u1", de_novo)

    def test_o_engine_entrega_quando_so_ha_problema_de_conexao(self):
        """O engine saía cedo quando os outros detectores vinham vazios."""
        import asyncio

        from app.notifications.engine import NotificationEngine

        engine = NotificationEngine()
        vazio = {
            "_detect_fee_deltas": [], "_detect_savings_below_cdi": None, "_detect_idle_money": None,
            "_detect_fiscal_events": [], "_detect_challenges": [], "_detect_purchase_followups": [],
            "_detect_transfer_promos": [],
        }
        with patch.multiple(NotificationEngine, **{k: staticmethod(lambda *a, v=v: v) for k, v in vazio.items()}), \
             patch.object(NotificationEngine, "_detect_connection_problems", staticmethod(lambda uid: [_entrada("revogada")])), \
             patch.object(NotificationEngine, "_filter_unseen", staticmethod(lambda uid, notas: notas)), \
             patch.object(NotificationEngine, "_deliver_all", staticmethod(lambda uid, notas: None)):
            notas = asyncio.run(engine.run_for_user("u1"))
        assert [n.type for n in notas] == ["CONEXAO_PERDIDA"]

    def test_detector_filtra_o_que_merece_notificacao(self, banco):
        from app.notifications.engine import NotificationEngine

        _conexao(banco, "ok", banco="Inter", criado=datetime(2026, 12, 1, tzinfo=UTC))
        _conexao(banco, "longe", banco="Itaú", consent_expires_at=datetime.now(UTC) + timedelta(days=20))
        _conexao(banco, "perto", banco="Bradesco", consent_expires_at=datetime.now(UTC) + timedelta(days=5))
        _conexao(banco, "erro", banco="Caixa", status="LOGIN_ERROR")
        entradas = NotificationEngine._detect_connection_problems("u1")
        assert sorted(e.item_id for e in entradas) == ["erro", "perto"]
