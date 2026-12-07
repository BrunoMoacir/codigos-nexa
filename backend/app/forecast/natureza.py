"""
Natureza de um lançamento: o que conta como gasto.

O resumo do extrato somava toda saída como gasto. Duas saídas não são:

  • investimento — dinheiro guardado, não consumido. A aplicação de R$ 1.200
    aparecia como gasto do mês e o resgate como receita;
  • pagamento da fatura do cartão — quando as compras do cartão já estão no
    extrato, uma a uma, a fatura paga na conta corrente é a mesma despesa
    contada de novo. Sem as compras do cartão no extrato, a fatura é o único
    registro do gasto e continua contando.

O frontend (Organização) aplica a mesma regra; mudou aqui, muda lá.
"""

from __future__ import annotations

import logging
from typing import Literal

import polars as pl

from app.forecast.etl.text_normalizer import normalize_expr

logger = logging.getLogger(__name__)

Natureza = Literal["gasto", "receita", "investimento", "fatura"]

# Sobre texto já sem acento e em minúsculas.
PAGAMENTO_DE_FATURA = (
    r"\bfatura\b.*\b(pag|pagto|pgto|pagamento)\b"
    r"|\b(pag|pagto|pgto|pagamento)\b.*\bfatura\b"
    r"|cartao\s+(de\s+)?credito\s+pagamento"
    r"|pagamento\s+(minimo|de\s+cartao)"
)
_CATEGORIA_INVESTIMENTO = r"^(investiment|aplicac)"


def contas_de_cartao(user_id: str) -> set[str]:
    """account_id das contas de cartão de crédito do usuário.

    Falha vira conjunto vazio: sem saber dos cartões, a fatura continua
    contando como gasto — errar para o lado de não esconder despesa.
    """
    try:
        from app.core.db.cards import get_cards

        return {c.account_id for c in get_cards(user_id) if c.account_id}
    except Exception:
        logger.warning("Cartões de %s indisponíveis; fatura conta como gasto", user_id, exc_info=True)
        return set()


def com_natureza(txns: pl.DataFrame, user_id: str) -> pl.DataFrame:
    """Acrescenta a coluna `natureza` (gasto/receita/investimento/fatura).

    Espera `amount` com sinal (entrada positiva). `category`, `description` e
    `account_id` são opcionais: sem eles a regra correspondente não se aplica.
    """
    if txns.is_empty():
        return txns.with_columns(pl.lit(None, dtype=pl.String).alias("natureza"))

    cols = set(txns.columns)
    saida = pl.col("amount") < 0
    categoria = normalize_expr("category") if "category" in cols else pl.lit("")
    descricao = normalize_expr("description") if "description" in cols else pl.lit("")
    investimento = categoria.str.contains(_CATEGORIA_INVESTIMENTO)
    candidata_fatura = saida & ~investimento & descricao.str.contains(PAGAMENTO_DE_FATURA)

    fatura_duplica = False
    if "account_id" in cols and txns.select(candidata_fatura.any()).item():
        cartoes = contas_de_cartao(user_id)
        fatura_duplica = bool(cartoes) and bool(
            txns.select(pl.col("account_id").is_in(list(cartoes)).any()).item()
        )

    natureza = (
        pl.when(investimento).then(pl.lit("investimento"))
        .when(candidata_fatura & pl.lit(fatura_duplica)).then(pl.lit("fatura"))
        .when(saida).then(pl.lit("gasto"))
        .otherwise(pl.lit("receita"))
    )
    return txns.with_columns(natureza.alias("natureza"))
