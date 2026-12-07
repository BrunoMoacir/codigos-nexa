"""
Categorias que o classificador errava no extrato real das personas.

  • Transferências era a primeira regra testada: todo "pix ..." parava ali, e a
    compra do celular (pix samsung) e a da ótica viravam transferência;
  • não havia categoria de renda: o crédito do salário caía em "Outros";
  • "mercado" casava "mercado pago" (carteira) e "mercado livre" (loja) como
    Alimentação.
"""

import polars as pl
import pytest

from app.forecast.etl.classifier import CATEGORIES, CATEGORY_KEYWORDS, TransactionClassifier


def _classifica(*casos: tuple[str, float]) -> list[str]:
    df = pl.DataFrame({
        "description": [d for d, _ in casos],
        "amount": [float(v) for _, v in casos],
    })
    return TransactionClassifier().predict(df)["predicted_category"].to_list()


@pytest.mark.parametrize("descricao, valor, categoria", [
    ("pix samsung", -4800, "Compras"),
    ("magazine luiza", -3890, "Compras"),
    ("amazon marketplace", -230, "Compras"),
    ("mercado livre", -120, "Compras"),
    ("pix otica vision", -1280, "Saúde"),
    ("supermercado extra", -300, "Alimentação"),
    ("outback steakhouse", -110, "Alimentação"),
    ("starbucks", -32, "Alimentação"),
    ("cafeteria moema", -19, "Alimentação"),
    ("amazon prime", -15, "Lazer"),
    ("mercado pago", -50, "Transferências"),
    ("pix enviado joao silva", -200, "Transferências"),
    ("pix recebido maria", 300, "Transferências"),
    ("aplicacao cdb", -1000, "Investimentos"),
    ("resgate cdb", 1000, "Investimentos"),
])
def test_compra_paga_por_pix_e_classificada_pelo_que_foi_comprado(descricao, valor, categoria):
    assert _classifica((descricao, valor)) == [categoria]


@pytest.mark.parametrize("descricao", [
    "salario empresa x ltda", "credito salario", "ted recebido salario acme",
    "restituicao irpf", "folha de pagamento",
])
def test_renda_na_entrada(descricao):
    assert _classifica((descricao, 8000)) == ["Renda"]


def test_renda_so_vale_para_entrada():
    """Saída com "salario" é pagamento de salário a alguém, não renda."""
    assert _classifica(("pagamento salario empregada", -1500)) != ["Renda"]


def test_sem_coluna_de_valor_ninguem_vira_renda():
    df = pl.DataFrame({"description": ["credito salario"]})
    assert TransactionClassifier().predict(df)["predicted_category"].to_list() != ["Renda"]


def test_transferencias_e_a_ultima_regra_e_categorias_estao_listadas():
    assert list(CATEGORY_KEYWORDS)[-1] == "Transferências"
    assert set(CATEGORY_KEYWORDS) <= set(CATEGORIES)
    assert {"Compras", "Renda"} <= set(TransactionClassifier.get_available_categories())
