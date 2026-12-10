"""
O que conta como gasto: investimento e fatura duplicada ficam de fora.

A regra é a mesma da tela de Organização no frontend.
"""

from types import SimpleNamespace
from unittest.mock import patch

import polars as pl

from app.forecast.natureza import com_natureza

CARTOES = "app.core.db.cards.get_cards"


def _extrato(*linhas: tuple[str, float, str, str]) -> pl.DataFrame:
    return pl.DataFrame({
        "account_id": [l[0] for l in linhas],
        "amount": [l[1] for l in linhas],
        "description": [l[2] for l in linhas],
        "category": [l[3] for l in linhas],
    })


def _naturezas(df: pl.DataFrame, cartoes: list[str] | Exception) -> list[str]:
    efeito = {"side_effect": cartoes} if isinstance(cartoes, Exception) else {
        "return_value": [SimpleNamespace(account_id=a) for a in cartoes]
    }
    with patch(CARTOES, **efeito):
        return com_natureza(df, "u1")["natureza"].to_list()


def test_investimento_nao_e_gasto_nem_receita():
    df = _extrato(
        ("cc", -1200.0, "aplicacao cdb", "Investimentos"),
        ("cc", 500.0, "resgate cdb", "Investimentos"),
    )
    assert _naturezas(df, []) == ["investimento", "investimento"]


def test_fatura_sai_do_gasto_quando_as_compras_do_cartao_estao_no_extrato():
    df = _extrato(
        ("cc", -2500.0, "pagamento fatura cartao", "Outros"),
        ("cartao-1", -80.0, "restaurante", "Alimentação"),
    )
    assert _naturezas(df, ["cartao-1"]) == ["fatura", "gasto"]


def test_fatura_e_gasto_quando_o_cartao_nao_tem_compras_no_extrato():
    """Sem as compras do cartão, a fatura é o único registro do gasto."""
    df = _extrato(
        ("cc", -2500.0, "pagamento fatura cartao", "Outros"),
        ("cc", -80.0, "restaurante", "Alimentação"),
    )
    assert _naturezas(df, ["cartao-1"]) == ["gasto", "gasto"]


def test_sem_saber_dos_cartoes_a_fatura_continua_gasto():
    df = _extrato(
        ("cc", -2500.0, "pagamento fatura cartao", "Outros"),
        ("cartao-1", -80.0, "restaurante", "Alimentação"),
    )
    assert _naturezas(df, RuntimeError("banco fora")) == ["gasto", "gasto"]


def test_sem_candidata_a_fatura_nao_consulta_cartoes():
    df = _extrato(("cc", -80.0, "restaurante", "Alimentação"), ("cc", 3000.0, "salario", "Renda"))
    with patch(CARTOES) as cartoes:
        assert com_natureza(df, "u1")["natureza"].to_list() == ["gasto", "receita"]
    cartoes.assert_not_called()


def test_descricao_com_acento_e_caixa_alta():
    df = _extrato(
        ("cc", -900.0, "PAGTO FATURA CARTÃO", "Outros"),
        ("cartao-1", -10.0, "padaria", "Alimentação"),
    )
    assert _naturezas(df, ["cartao-1"])[0] == "fatura"
