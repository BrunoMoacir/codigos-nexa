"""
O varredor de segredos do CI (scripts/varrer_segredos.py) acha chave real e
não reprova placeholder.

As chaves de exemplo são MONTADAS em tempo de execução: escritas inteiras
aqui, o próprio arquivo de teste reprovaria a varredura.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "varrer_segredos.py"
_spec = importlib.util.spec_from_file_location("varrer_segredos", _SCRIPT)
varredor = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(varredor)


def _achou(texto: str) -> list[str]:
    return [nome for _, nome in varredor.varrer_texto(texto)]


@pytest.mark.parametrize("texto, esperado", [
    ("ANTHROPIC_API_KEY=" + "sk-ant-" + "api03-" + "A1b2C3d4" * 12, "Anthropic API key"),
    ("OPENAI_API_KEY=" + "sk-" + "proj-" + "x9Y8z7W6" * 8, "OpenAI API key"),
    ("STRIPE_SECRET_KEY=" + "sk_" + "live_" + "51Hx" * 10, "Stripe secret/restricted key"),
    ("whsec" + "_" + "a1B2c3D4" * 5, "Stripe webhook secret"),
    ("aws = " + "AKIA" + "ABCDEFGH12345678", "AWS access key"),
    ("-----BEGIN " + "PRIVATE KEY-----", "Chave privada (PEM)"),
    ("DATABASE_URL=postgresql://postgres:" + "s3nh4F0rt3x@" + "monorail.proxy.rlwy.net:5432/railway",
     "URL de banco gerenciado com senha"),
])
def test_acha_chave_real(texto, esperado):
    assert esperado in _achou(texto)


@pytest.mark.parametrize("texto", [
    "ANTHROPIC_API_KEY=sk-ant-api03-...",
    "STRIPE_SECRET_KEY=sk_live_x",
    "# STRIPE_SECRET_KEY=rk_live_...            # restricted key",
    "whsec_criado_no_teste",
    "DATABASE_URL=postgresql+psycopg2://nexa_user:nexa_secret@localhost:5432/nexa_db",
    "DATABASE_URL=postgresql://nexa:nexa_test_password@localhost:5432/nexa_test",
])
def test_nao_reprova_placeholder(texto):
    assert _achou(texto) == []


def test_o_repositorio_atual_esta_limpo():
    """O mesmo que o job do CI afirma — aqui, para falhar antes do push."""
    raiz = Path(__file__).resolve().parents[2]
    if not (raiz / ".git").exists():
        pytest.skip("fora de um checkout git")
    assert varredor.varrer_arquivos_versionados(raiz) == []
