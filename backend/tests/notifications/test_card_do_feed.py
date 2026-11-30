"""
Card do Feed de Oportunidades: cada notificação chega com valor, período,
contexto, selo e — para o cabeçalho "Identificado" — o impacto anual.

Antes, o feed só tinha a frase do push. O cabeçalho ficava em R$ 0,00 mesmo
com a poupança do usuário perdendo R$ 704/ano.
"""

from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import pytest

from app.notifications.feed_card import CardDoFeed, card_do_feed, titulo_sem_emoji
from app.notifications.notifier import (
    BurnRateCategoryInput,
    FeeDeltaInput,
    Notification,
    SavingsBelowCdiInput,
    generate_burn_rate_notifications,
    generate_savings_below_cdi_notification,
    generate_tarifa_aumento_notifications,
)


def _nota(tipo: str, metadata: dict, *, titulo: str = "Título", prioridade: str = "INFO", dica: str = "") -> Notification:
    return Notification(
        id="n1", type=tipo, priority=prioridade, title=titulo, message="Frase completa.",
        generated_at=datetime.now(timezone.utc), metadata=metadata, action_hint=dica,
    )


@pytest.mark.parametrize("titulo,esperado", [
    ("⚠️ 85% do orçamento de Lazer usado", "85% do orçamento de Lazer usado"),
    ("⛔ Orçamento de Outros estourado", "Orçamento de Outros estourado"),
    ("🐷 Sua poupança está perdendo R$ 704/ano", "Sua poupança está perdendo R$ 704/ano"),
    ("📅 1ª parcela do 13º salário — vence hoje", "1ª parcela do 13º salário — vence hoje"),
    ("Sem emoji", "Sem emoji"),
    ("", ""),
])
def test_titulo_perde_o_emoji_do_push(titulo, esperado):
    assert titulo_sem_emoji(titulo) == esperado


class TestOportunidades:
    def test_poupanca_do_usuario_soma_no_identificado(self):
        [n] = generate_savings_below_cdi_notification(SavingsBelowCdiInput(
            savings_annual_pct=8.0141, cdi_annual_pct=13.65, amount_reference_brl=12500.0,
            estimated_loss_annual_brl=704.49, severity="HIGH", reason="", is_personalized=True,
            savings_balance_brl=12500.0,
        ))
        c = card_do_feed(n)
        assert c.kind == "oportunidade"
        assert c.title == "Sua poupança está perdendo R$ 704/ano"
        assert (c.amount, c.period) == (704.49, "ano")
        assert (c.annual_impact, c.impact) == (704.49, "ganho")
        assert c.context == "Sua poupança rende 8,01% a.a. · CDI 13,65% a.a."

    def test_poupanca_sobre_valor_de_referencia_mostra_mas_nao_soma(self):
        c = card_do_feed(_nota("SAVINGS_BELOW_CDI", {
            "savings_annual_pct": 8.0, "cdi_annual_pct": 13.65, "amount_reference_brl": 10000.0,
            "estimated_loss_annual_brl": 565.0, "severity": "HIGH", "is_personalized": False,
        }))
        assert c.amount == 565.0
        assert c.annual_impact is None and c.impact is None
        assert c.context == "A cada R$ 10.000 na poupança"

    def test_dinheiro_parado_vira_ganho_anual(self):
        c = card_do_feed(_nota("IDLE_MONEY_DETECTED", {
            "idle_amount": 20000.0, "monthly_loss": 180.0,
            "top_opportunity": "CDB 110% CDI", "top_gain_monthly_brl": 195.5,
        }))
        assert (c.amount, c.period) == (195.5, "mes")
        assert c.annual_impact == pytest.approx(2346.0)
        assert c.impact == "ganho"
        assert c.context == "R$ 20.000 parados · CDB 110% CDI"

    def test_cartao_certo(self):
        c = card_do_feed(_nota("CARD_OPPORTUNITY", {"card_name": "Inter Black", "monthly_gain_missed": 42.0, "annual_missed": 504.0}))
        assert (c.amount, c.period, c.annual_impact, c.impact) == (42.0, "mes", 504.0, "ganho")

    def test_compra_que_ja_passou_ensina_mas_nao_soma(self):
        c = card_do_feed(_nota("PURCHASE_FOLLOWUP", {
            "potential_savings_brl": 87.3, "paid_method_label": "parcelado em 10x", "best_method_label": "PIX à vista",
        }))
        assert c.amount == 87.3 and c.period is None
        assert c.annual_impact is None
        assert c.tag == "PRÓXIMA COMPRA"

    def test_isencao_e_bonus_nao_tem_valor_em_reais_para_somar(self):
        isencao = card_do_feed(_nota("WAIVER_ALERT", {"card_name": "X", "amount_needed": 800.0, "daily_spend_needed": 40.0}))
        bonus = card_do_feed(_nota("TRANSFER_PROMO", {"bonus_pct": 80, "user_points": 12000, "equivalent": 21600, "end_date": "2026-12-15"}))
        assert isencao.annual_impact is None and bonus.annual_impact is None
        assert bonus.context == "12.000 → 21.600 pontos · até 15/12"
        assert bonus.tag == "+80% BÔNUS"


class TestAlertas:
    def test_tarifa_que_subiu_e_perda_anual(self):
        [n] = generate_tarifa_aumento_notifications([
            FeeDeltaInput(bank_name="Itaú", fee_type="TARIFA_MANUTENCAO", old_amount=29.9, new_amount=34.9, delta_pct=0.167),
        ])
        c = card_do_feed(n)
        assert c.kind == "alerta"
        assert (c.amount, c.period, c.annual_impact, c.impact) == (60.0, "ano", 60.0, "perda")
        assert c.context == "R$ 29,90 → R$ 34,90 por mês"

    def test_assinatura_reajustada(self):
        c = card_do_feed(_nota("SUBSCRIPTION_INCREASE", {
            "merchant": "netflix", "old_amount": 39.9, "new_amount": 44.9, "pct_change": 12.5, "annual_extra": 60.0,
        }, prioridade="WARNING"))
        assert (c.annual_impact, c.impact, c.tag) == (60.0, "perda", "+12%")

    def test_orcamento_estourado_destaca_o_excesso(self):
        [n] = generate_burn_rate_notifications([
            BurnRateCategoryInput(category="Lazer", spent_so_far=900.0, monthly_budget=600.0, pct_consumed=1.5, current_day=20),
        ])
        c = card_do_feed(n)
        assert (c.amount, c.tag) == (300.0, "ESTOURADO")
        assert c.context == "R$ 900 gastos · média de R$ 600/mês"
        assert c.annual_impact is None   # ritmo de gasto não é dinheiro perdido

    def test_orcamento_quase_no_fim_mostra_o_percentual(self):
        [n] = generate_burn_rate_notifications([
            BurnRateCategoryInput(category="Lazer", spent_so_far=510.0, monthly_budget=600.0, pct_consumed=0.85, current_day=20),
        ])
        c = card_do_feed(n)
        assert c.amount is None and c.tag == "85% USADO"

    def test_margem_zerada(self):
        c = card_do_feed(_nota("SAFE_TO_SPEND_LOW", {"daily_safe": 0.0, "monthly_safe": 0.0}, prioridade="CRITICAL"))
        assert c.amount is None and c.tag == "SEM MARGEM"

    def test_score_que_caiu_vai_para_alertas(self):
        c = card_do_feed(_nota("SCORE_IMPROVED", {"old_score": 72, "new_score": 66, "delta": -6}, prioridade="WARNING"))
        assert c.kind == "alerta" and c.tag == "-6 PONTOS"
        assert c.context == "72 → 66 pontos"


class TestCalendarioFiscal:
    def test_prazo_sai_do_titulo_e_vai_para_o_selo(self):
        c = card_do_feed(_nota("FISCAL_SEASON", {
            "event_code": "DECIMO_PRIMEIRA", "deadline": "2026-11-30", "days_until_deadline": 0,
            "is_obligation": False, "estimated_amount_brl": 4250.0, "is_personalized": True,
        }, titulo="📅 1ª parcela do 13º salário — vence hoje"))
        assert c.kind == "info"
        assert c.title == "1ª parcela do 13º salário"
        assert (c.amount, c.tag) == (4250.0, "HOJE")
        assert c.context == "Data: 30/11 · valor estimado"
        assert c.annual_impact is None

    def test_obrigacao_urgente_e_alerta(self):
        c = card_do_feed(_nota("FISCAL_SEASON", {
            "deadline": "2026-12-05", "days_until_deadline": 5, "is_obligation": True, "estimated_amount_brl": None,
        }, titulo="⏰ DAS do MEI — faltam 5 dias", prioridade="WARNING"))
        assert c.kind == "alerta" and c.tag == "EM 5 DIAS"
        assert c.context == "Prazo: 05/12"


class TestRobustez:
    def test_tipo_desconhecido_sai_so_com_titulo(self):
        c = card_do_feed(_nota("TIPO_NOVO", {"x": 1}, titulo="🆕 Algo novo", prioridade="WARNING"))
        assert c == CardDoFeed(kind="alerta", title="Algo novo")

    @pytest.mark.parametrize("valor", ["704,49", None, float("nan"), float("inf"), True])
    def test_metadata_fora_do_contrato_nunca_vira_numero(self, valor):
        c = card_do_feed(_nota("SAVINGS_BELOW_CDI", {"estimated_loss_annual_brl": valor, "is_personalized": True}))
        assert c.amount is None and c.annual_impact is None

    def test_valor_negativo_nao_entra(self):
        c = card_do_feed(_nota("IDLE_MONEY_DETECTED", {"idle_amount": 5000.0, "top_gain_monthly_brl": -10.0}))
        assert c.amount is None and c.annual_impact is None

    def test_todo_tipo_com_tela_de_acao_tem_card(self):
        from app.notifications.feed_card import _MAPEADORES
        from app.notifications.router import _ROTA_DA_ACAO

        assert set(_ROTA_DA_ACAO) <= set(_MAPEADORES)


class TestOrcamentoSoDeGasto:
    @pytest.mark.parametrize("categoria", ["Transferências", "Investimentos", "transferencia", "Salário"])
    def test_dinheiro_que_muda_de_lugar_nao_estoura_orcamento(self, categoria):
        notas = generate_burn_rate_notifications([
            BurnRateCategoryInput(category=categoria, spent_so_far=6233.0, monthly_budget=304.0, pct_consumed=20.5, current_day=30),
        ])
        assert notas == []

    def test_gasto_de_verdade_continua_alertando(self):
        notas = generate_burn_rate_notifications([
            BurnRateCategoryInput(category="Outros", spent_so_far=6835.0, monthly_budget=2736.0, pct_consumed=2.5, current_day=30),
        ])
        assert len(notas) == 1


class TestAnomaliaChegaComNomeEValor:
    def _anomalia(self, tipo, **kw):
        from app.forecast.etl.spending_anomaly_detector import Anomaly

        base = dict(transaction_id="t1", anomaly_type=tipo, severity="WARNING", description="Frase.",
                    baseline_value=100.0, actual_value=890.0, deviation_factor=3.2, resumo="", rotulo="Netflix")
        base.update(kw)
        return Anomaly(**base)

    def test_estabelecimento_valor_e_fator_reais(self):
        from app.forecast.etl.spending_anomaly_detector import AnomalyType
        from app.notifications.router import anomalias_para_notificar

        [a] = anomalias_para_notificar([self._anomalia(AnomalyType.UNUSUAL_AMOUNT)])
        assert (a.merchant, a.amount, a.factor, a.anomaly_type) == ("Netflix", 890.0, 3.2, "UNUSUAL_AMOUNT")

    def test_pico_de_frequencia_conta_compras_e_fica_fora(self):
        from app.forecast.etl.spending_anomaly_detector import AnomalyType
        from app.notifications.router import anomalias_para_notificar

        assert anomalias_para_notificar([self._anomalia(AnomalyType.FREQUENCY_SPIKE, actual_value=7.0)]) == []

    def test_gasto_incomum_relevante_passa_pelo_filtro(self):
        """Com o fator real (3.2), a anomalia sobrevive ao filtro — com 2.0 fixo, nunca."""
        from app.forecast.etl.spending_anomaly_detector import AnomalyType
        from app.notifications.notifier import generate_anomaly_notifications
        from app.notifications.relevance_filter import NotificationRelevanceFilter
        from app.notifications.router import anomalias_para_notificar

        entradas = anomalias_para_notificar([self._anomalia(AnomalyType.UNUSUAL_AMOUNT)])
        notas = NotificationRelevanceFilter().filter(generate_anomaly_notifications(entradas), monthly_income=8000.0)
        assert [n.title for n in notas] == ["🔍 Gasto incomum em Netflix"]
        assert card_do_feed(notas[0]).amount == 890.0


def test_rota_entrega_o_card_de_cada_notificacao():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.core.security import require_owner
    from app.notifications.router import _notifier, _relevance_filter, _state_store, router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[require_owner] = lambda user_id: "u1"
    nota = _nota("SAVINGS_BELOW_CDI", {"estimated_loss_annual_brl": 704.49, "is_personalized": True,
                                       "savings_annual_pct": 8.0, "cdi_annual_pct": 13.65},
                 titulo="🐷 Sua poupança está perdendo R$ 704/ano")
    runner = MagicMock(run_from_db=MagicMock(return_value={"transactions": {"pf_pj_classified_df": None}}))
    with patch("app.runner.get_runner", return_value=runner), \
         patch.object(_notifier, "generate", return_value=[nota]), \
         patch.object(_relevance_filter, "filter", return_value=[nota]), \
         patch.object(_state_store, "filter_dismissed", return_value=[nota]), \
         patch.object(_state_store, "annotate_fingerprints", return_value={"n1": "fp1"}), \
         patch.object(_state_store, "seen_fingerprints", return_value=set()):
        resp = TestClient(app).get("/notifications/u1")

    assert resp.status_code == 200
    [item] = resp.json()["notifications"]
    assert item["title"].startswith("🐷")          # o push continua igual
    assert item["feed"]["title"] == "Sua poupança está perdendo R$ 704/ano"
    assert item["feed"]["annual_impact"] == 704.49
    assert item["feed"]["impact"] == "ganho"
