"""
Alertas do feed: a API entrega o que o card mostra — valor, uma linha de
contexto e um selo —, e a frase completa continua em `message`.

Antes, o card recebia só a frase inteira e o frontend não tinha valor nem selo
para mostrar: o feed era uma lista de títulos com uma frase longa apagada.
"""

from datetime import date, timedelta

import polars as pl
import pytest

from app.forecast.etl.spending_anomaly_detector import (
    AnomalyType,
    SpendingAnomalyDetector,
    nome_do_estabelecimento,
)


@pytest.mark.parametrize("descricao,esperado", [
    ("ifood *pedido 4471", "Ifood"),
    ("PG *NETFLIX 8891", "Netflix"),
    ("MP *LOJA DO ZE", "Loja Do Ze"),
    ("UBER *TRIP", "Uber"),
    ("SUPERMERCADO DIA", "Supermercado Dia"),
    ("", "Estabelecimento"),
])
def test_nome_curto_do_estabelecimento(descricao, esperado):
    assert nome_do_estabelecimento(descricao) == esperado


def test_nome_longo_e_cortado():
    assert len(nome_do_estabelecimento("A" * 10 + " " + "B" * 40)) <= 28


def _df(linhas):
    return pl.DataFrame(
        {
            "transaction_id": [f"t{i}" for i in range(len(linhas))],
            "transaction_date": [d for d, _, _, _ in linhas],
            "date": [d for d, _, _, _ in linhas],   # o detector de duplicatas lê `date`
            "description": [desc for _, desc, _, _ in linhas],
            "amount": [v for _, _, v, _ in linhas],
            "category": [c for _, _, _, c in linhas],
        },
        schema={"transaction_id": pl.Utf8, "transaction_date": pl.Date, "date": pl.Date, "description": pl.Utf8,
                "amount": pl.Float64, "category": pl.Utf8},
    )


def test_cobranca_duplicada_traz_resumo_curto():
    hoje = date.today()
    df = _df([
        (hoje - timedelta(days=3), "ifood *pedido", -98.70, "Alimentação"),
        (hoje - timedelta(days=2), "ifood *pedido", -98.70, "Alimentação"),
    ])
    [dup] = [a for a in SpendingAnomalyDetector().detect(df, df) if a.anomaly_type == AnomalyType.DUPLICATE_SUSPECT]
    assert dup.resumo == "Ifood · repetida em 1 dia"
    assert dup.actual_value == pytest.approx(98.70)
    assert "Possível cobrança duplicada" in dup.description   # a frase completa continua


def test_gasto_acima_da_media_traz_categoria_e_fator():
    hoje = date.today()
    historico = [(hoje - timedelta(days=60 + i), f"MERCADO {i}", -100.0 - i, "Alimentação") for i in range(8)]
    df = _df(historico + [(hoje - timedelta(days=2), "MERCADO GRANDE", -900.0, "Alimentação")])
    acima = [a for a in SpendingAnomalyDetector().detect(df, df) if a.anomaly_type == AnomalyType.UNUSUAL_AMOUNT]
    assert acima and acima[0].resumo.startswith("Alimentação · ")
    assert acima[0].resumo.endswith("× sua média")


class TestCamposDoCard:
    def test_saldo_negativo(self):
        from app.forecast.router_alerts import generate_negative_balance_alert

        [a] = generate_negative_balance_alert(5)
        assert a.tag == "URGENTE" and a.context and a.amount is None

    def test_caixa_comprometido_destaca_o_valor_reservado(self):
        from app.forecast.router_alerts import generate_high_commitment_alert

        [a] = generate_high_commitment_alert(safe_to_spend=500.0, current_balance=10000.0)
        assert a.amount == pytest.approx(9500.0)
        assert a.tag == "ATENÇÃO" and a.context

    def test_campos_sao_opcionais_para_clientes_antigos(self):
        from datetime import datetime, timezone

        from app.forecast.router_alerts import AlertItem

        a = AlertItem(id="x", type="T", level="INFO", title="t", message="m", due_date=datetime.now(timezone.utc))
        assert a.amount is None and a.context is None and a.tag is None
