"""
Sync contra a Pluggy simulada — o JSON que chega é o da Pluggy de verdade.

Os dublês antigos devolviam o formato interno do HIVE (`transaction_id`,
`transaction_date`, `account_id`) e não passavam pelo `PluggyClient`. Aqui o
cliente real fala HTTP com `PluggySimulador`, que responde com os objetos do
SDK oficial (pluggyai/pluggy-node): autenticação, X-API-KEY, paginação,
filtro de data, 404 — e o sync de produção roda inteiro em cima disso.

O que este teste pegou quando entrou:
  - saldo gravado com o banco "Conta Corrente" (Account não traz o conector);
  - InvestmentProfiler lendo `amount` como valor aplicado e `date` como data
    da compra — com o JSON real, o ganho virava −(IR+IOF) e o IR zerava;
  - subtipos reais (MULTIMARKET_FUND, TREASURY…) fora do mapa de produtos.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest
import requests

from app.core.integrations import pluggy_formato as pf
from app.core.integrations.pluggy import PluggyClient
from app.core.integrations.pluggy_simulador import CenarioPluggy, PluggySimulador

UID = "u-simulador"
ITEM = "8b0e5c4c-6d4f-4f5e-9a51-3c8f1e2d7a10"
CORRENTE = "c1a2b3c4-0000-4000-8000-000000000001"
CARTAO = "c1a2b3c4-0000-4000-8000-000000000002"
AGORA = datetime.now(timezone.utc).replace(microsecond=0)

# Chaves de cada objeto no SDK oficial (src/types/*.ts). Opcionais ficam fora.
CHAVES_TRANSACAO = {
    "id", "accountId", "date", "description", "descriptionRaw", "type", "amount",
    "amountInAccountCurrency", "balance", "currencyCode", "category", "creditCardMetadata",
    "categoryId", "operationType", "operationTypeAdditionalInfo", "providerId", "createdAt", "updatedAt",
}
CHAVES_CONTA = {
    "id", "itemId", "type", "subtype", "number", "balance", "name", "marketingName",
    "owner", "taxNumber", "currencyCode", "bankData", "creditData",
}
CHAVES_ITEM = {
    "id", "connector", "status", "statusDetail", "error", "executionStatus", "createdAt", "updatedAt",
    "lastUpdatedAt", "parameter", "webhookUrl", "clientUserId", "userAction",
    "consecutiveFailedLoginAttempts", "nextAutoSyncAt", "consentExpiresAt",
    "resourcesCollectedAt", "hasResourcesPendingAuthorization",
}
CHAVES_CONECTOR = {
    "id", "name", "institutionUrl", "imageUrl", "primaryColor", "type", "country", "credentials",
    "hasMFA", "health", "isOpenFinance", "isSandbox", "supportsPaymentInitiation",
    "supportsScheduledPayments", "supportsSmartTransfers", "supportsAutomaticPix",
    "supportsBoletoManagement", "products", "createdAt",
}
CHAVES_INVESTIMENTO = {
    "id", "code", "issuerCNPJ", "number", "isin", "itemId", "type", "subtype", "name", "currencyCode",
    "date", "value", "quantity", "taxes", "taxes2", "balance", "amount", "amountWithdrawal",
    "amountProfit", "amountOriginal", "dueDate", "issuer", "issueDate", "purchaseDate", "rate",
    "rateType", "fixedAnnualRate", "lastMonthRate", "annualRate", "lastTwelveMonthsRate", "status",
    "transactions", "metadata", "owner", "institution",
}


def _cenario() -> CenarioPluggy:
    conector = pf.conector(612, "Nubank", "820AD1", "https://nubank.com.br")
    corrente = pf.conta_bancaria(CORRENTE, ITEM, number="0001/1234567-8", balance=4210.55,
                                 name="Conta Corrente", owner="Pessoa Teste")
    cartao = pf.cartao_de_credito(
        CARTAO, ITEM, number="4821", balance=1899.90, name="Mastercard Black",
        marketing_name="Nubank Ultravioleta", level="BLACK", brand="MASTERCARD",
        credit_limit=18000, available_credit_limit=16100.10,
        fechamento=date.today() + timedelta(days=5), vencimento=date.today() + timedelta(days=12),
    )

    def dia(n: int, hora: int = 13) -> datetime:
        return (AGORA - timedelta(days=n)).replace(hour=hora)

    tx_corrente = [
        pf.transacao("t-salario", CORRENTE, dia(20, 9), "SALARIO EMPRESA X", 8500.0, tipo="CREDIT",
                     saldo=9000.0, categoria="Salary", descricao_crua="CRED SALARIO EMPRESA X"),
        pf.transacao("t-pix", CORRENTE, dia(10), "PIX ENVIADO MARIA", -250.0, tipo="DEBIT", saldo=8750.0,
                     categoria="Transfer - PIX",
                     pagamento=pf.dados_de_pagamento("PIX", recebedor=pf.participante("Maria"))),
        pf.transacao("t-fatura", CORRENTE, dia(5), "PAGAMENTO FATURA NUBANK", -1200.0, tipo="DEBIT",
                     saldo=7550.0, categoria="Credit card payment"),
    ]
    tx_cartao = [
        pf.transacao("t-compra", CARTAO, dia(3), "SUPERMERCADO DIA", 120.0, tipo="DEBIT", saldo=None,
                     categoria="Groceries",
                     cartao=pf.metadados_de_cartao(numero_cartao="4821", data_da_compra=dia(3)),
                     merchant=pf.comerciante("Supermercado Dia", cnpj="03.476.811/0001-51")),
        pf.transacao("t-parcela", CARTAO, dia(2), "LOJA ELETRO 3/10", 250.0, tipo="DEBIT", saldo=None,
                     categoria="Electronics",
                     cartao=pf.metadados_de_cartao(numero_cartao="4821", data_da_compra=dia(60),
                                                   parcela=3, total_de_parcelas=10, valor_total=2500.0)),
        pf.transacao("t-pagamento", CARTAO, dia(5), "PAGAMENTO RECEBIDO", -1200.0, tipo="CREDIT", saldo=None,
                     categoria="Credit card payment",
                     cartao=pf.metadados_de_cartao(numero_cartao="4821")),
    ]
    investimentos = [
        pf.investimento("i-cdb", ITEM, type="FIXED_INCOME", subtype="CDB", name="CDB Nubank 110% CDI",
                        valor_aplicado=10000.0, bruto_atual=11800.0, ir_estimado=315.0,
                        data_da_compra=date.today() - timedelta(days=500), emissor="Nu Financeira",
                        taxa=110.0, tipo_de_taxa="CDI"),
        pf.investimento("i-lci", ITEM, type="FIXED_INCOME", subtype="LCI", name="LCI 95% CDI",
                        valor_aplicado=5000.0, bruto_atual=5400.0, isento=True,
                        data_da_compra=date.today() - timedelta(days=200), emissor="Nu Financeira"),
        pf.investimento("i-fundo", ITEM, type="MUTUAL_FUND", subtype="MULTIMARKET_FUND",
                        name="Fundo Multimercado FIC FIM", valor_aplicado=3000.0, bruto_atual=3300.0,
                        ir_estimado=52.5, cotas=900.0, data_da_compra=date.today() - timedelta(days=400)),
        pf.investimento("i-tesouro", ITEM, type="FIXED_INCOME", subtype="TREASURY", name="Tesouro Selic 2029",
                        valor_aplicado=2000.0, bruto_atual=2100.0, ir_estimado=20.0,
                        data_da_compra=date.today() - timedelta(days=100), emissor="Tesouro Nacional"),
    ]
    resgatado = pf.investimento("i-resgatado", ITEM, type="FIXED_INCOME", subtype="CDB", name="CDB antigo",
                                valor_aplicado=1000.0, bruto_atual=0.0)
    resgatado["status"] = "TOTAL_WITHDRAWAL"
    return CenarioPluggy(
        itens={ITEM: pf.item(ITEM, conector, UID)},
        contas={ITEM: [corrente, cartao]},
        transacoes={CORRENTE: tx_corrente, CARTAO: tx_cartao},
        investimentos={ITEM: investimentos + [resgatado]},
        client_id="id-teste", client_secret="segredo-teste",
    )


@pytest.fixture
def pluggy(monkeypatch):
    """Simulador no ar e o PluggyClient REAL apontado para ele."""
    from app.core.config import settings

    with PluggySimulador(_cenario()) as sim:
        monkeypatch.setattr(PluggyClient, "BASE_URL", sim.url)
        monkeypatch.setattr(settings, "PLUGGY_CLIENT_ID", "id-teste")
        monkeypatch.setattr(settings, "PLUGGY_CLIENT_SECRET", "segredo-teste")
        yield sim


# ── o simulador fala como a Pluggy ─────────────────────────────────────────


class TestContratoDaPluggy:
    def test_objetos_tem_as_chaves_do_sdk_oficial(self, pluggy):
        cli = PluggyClient()
        item = cli.get_item(ITEM)
        assert CHAVES_ITEM <= set(item)
        assert CHAVES_CONECTOR <= set(item["connector"])
        contas = cli.get_accounts(ITEM)["results"]
        assert all(CHAVES_CONTA <= set(c) for c in contas)
        for conta in contas:
            for tx in cli.get_transactions(conta["id"])["results"]:
                assert CHAVES_TRANSACAO <= set(tx), set(CHAVES_TRANSACAO) - set(tx)
        assert all(CHAVES_INVESTIMENTO <= set(i) for i in cli.get_investments(ITEM)["results"])

    def test_formatos_que_o_etl_precisa_respeitar(self, pluggy):
        cli = PluggyClient()
        assert cli.get_item(ITEM)["connector"]["primaryColor"] == "820AD1"   # sem '#'
        tx = {t["id"]: t for t in cli.get_transactions(CARTAO)["results"]}
        assert tx["t-compra"]["amount"] > 0 and tx["t-compra"]["type"] == "DEBIT"     # compra no cartão: positiva
        assert tx["t-pagamento"]["amount"] < 0 and tx["t-pagamento"]["type"] == "CREDIT"
        assert tx["t-compra"]["balance"] is None
        assert tx["t-compra"]["date"].endswith(".000Z") or tx["t-compra"]["date"].endswith("Z")
        assert isinstance(tx["t-compra"]["merchant"], dict)

    def test_sem_credencial_valida_nao_entra(self, pluggy):
        r = requests.post(f"{pluggy.url}/auth", json={"clientId": "x", "clientSecret": "y"}, timeout=5)
        assert r.status_code == 401
        r = requests.get(f"{pluggy.url}/items/{ITEM}", timeout=5)
        assert r.status_code == 403

    def test_aceita_auth_em_json_e_em_formulario(self, pluggy):
        corpo = {"clientId": "id-teste", "clientSecret": "segredo-teste"}
        assert "apiKey" in requests.post(f"{pluggy.url}/auth", json=corpo, timeout=5).json()
        assert "apiKey" in requests.post(f"{pluggy.url}/auth", data=corpo, timeout=5).json()

    def test_paginacao_e_filtro_de_data(self, pluggy):
        cli = PluggyClient()
        p1 = cli.get_transactions(CORRENTE, page=1, page_size=2)
        assert (p1["total"], p1["totalPages"], len(p1["results"])) == (3, 2, 2)
        assert len(cli.get_transactions(CORRENTE, page=2, page_size=2)["results"]) == 1
        recentes = cli.get_transactions(CORRENTE, date_from=(AGORA - timedelta(days=12)).date().isoformat())
        assert {t["id"] for t in recentes["results"]} == {"t-pix", "t-fatura"}

    def test_page_size_acima_do_maximo_e_recusado(self, pluggy):
        cli = PluggyClient()
        with pytest.raises(requests.HTTPError) as erro:
            cli.get_transactions(CORRENTE, page=1, page_size=501)
        assert erro.value.response.status_code == 400

    def test_item_inexistente_da_404(self, pluggy):
        with pytest.raises(requests.HTTPError) as erro:
            PluggyClient().get_item("nao-existe")
        assert erro.value.response.status_code == 404


# ── o sync de produção em cima do JSON real ────────────────────────────────


class _SessaoQueRegistra:
    """Session de mentira que guarda o que seria gravado."""

    def __init__(self, destino: list):
        self._destino = destino

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def add(self, obj):
        self._destino.append(obj)

    def execute(self, *a, **k):
        return None

    def query(self, *a, **k):
        raise AssertionError("o sync não deveria consultar por esta sessão")

    def commit(self):
        pass

    def rollback(self):
        pass


@pytest.fixture
def sync_real(pluggy, monkeypatch):
    """O sync de produção: só o Postgres é trocado por registradores."""
    import app.core.database as database
    import app.pluggy_sync.runner as runner_sync
    from app.core.config import settings

    gravados: list = []
    etl: list = []
    monkeypatch.setattr(database, "SessionLocal", lambda: _SessaoQueRegistra(gravados))
    monkeypatch.setattr(settings, "PLUGGY_SYNC_LOOKBACK_DAYS", 0)   # primeiro sync: extrato inteiro

    original = runner_sync.run_etl_pipeline

    def _etl(db, transactions_df, user_id, account_id):
        etl.append((account_id, transactions_df))
        return original(db=db, transactions_df=transactions_df, user_id=user_id, account_id=account_id)

    monkeypatch.setattr(runner_sync, "run_etl_pipeline", _etl)

    class _Db:
        commits = 0

        def execute(self, *a, **k):
            return None

        def add(self, *_):
            pass

        def commit(self):
            self.commits += 1

        def rollback(self):
            pass

        def query(self, *a, **k):     # overrides do usuário: nenhum
            return _ConsultaVazia()

    return runner_sync, gravados, etl, _Db()


class _ConsultaVazia:
    def filter(self, *a, **k):
        return self

    def order_by(self, *a, **k):
        return self

    def all(self):
        return []

    def first(self):
        return None


class TestSyncDeProducao:
    def test_extrato_inteiro_entra_sem_rejeicao(self, sync_real):
        runner_sync, _, etl, db = sync_real
        relatorio = runner_sync.sync_item_transactions(db=db, user_id=UID, item_id=ITEM)
        assert relatorio["errors"] == []
        assert (relatorio["accounts"], relatorio["received"], relatorio["rejected"]) == (2, 6, 0)
        assert relatorio["valid"] == relatorio["saved"] == 6
        assert {conta for conta, _ in etl} == {CORRENTE, CARTAO}

    def test_sinal_do_cartao_vira_sinal_do_bolso(self, sync_real):
        runner_sync, _, etl, db = sync_real
        runner_sync.sync_item_transactions(db=db, user_id=UID, item_id=ITEM)
        cartao = dict(etl)[CARTAO]
        valores = dict(zip(cartao["description"].to_list(), cartao["amount"].to_list()))
        # o ETL guarda a descrição normalizada (minúsculas)
        assert valores["supermercado dia"] == pytest.approx(-120.0)    # compra: saiu do bolso
        assert valores["pagamento recebido"] == pytest.approx(1200.0)  # pagamento: entrou na fatura

    def test_parcela_vem_do_credit_card_metadata(self, sync_real):
        runner_sync, _, etl, db = sync_real
        runner_sync.sync_item_transactions(db=db, user_id=UID, item_id=ITEM)
        cartao = dict(etl)[CARTAO]
        linha = cartao.filter(cartao["description"] == "loja eletro 3/10").to_dicts()[0]
        assert (linha["installment_number"], linha["installment_total"]) == (3, 10)

    def test_saldo_e_cartao_gravados_com_o_banco_do_conector(self, sync_real):
        from app.core.models.account_balance import AccountBalance
        from app.core.models.credit_card import CreditCard

        runner_sync, gravados, _, db = sync_real
        runner_sync.sync_item_transactions(db=db, user_id=UID, item_id=ITEM)

        saldos = {s.account_id: s for s in gravados if isinstance(s, AccountBalance)}
        assert saldos[CORRENTE].bank_name == "Nubank"          # e não "Conta Corrente"
        assert saldos[CORRENTE].account_type == "CHECKING"
        assert saldos[CORRENTE].balance == pytest.approx(4210.55)

        [cartao] = [c for c in gravados if isinstance(c, CreditCard)]
        assert (cartao.bank_name, cartao.marketing_name, cartao.primary_color) == (
            "Nubank", "Nubank Ultravioleta", "#820AD1")
        assert (cartao.brand, cartao.level, cartao.last4) == ("MASTERCARD", "BLACK", "4821")


# ── investimentos: o que o Impostos lê da Pluggy ──────────────────────────


class TestInvestimentosDaPluggy:
    @pytest.fixture
    def carteira(self, pluggy, monkeypatch):
        from app.tax.services.investment_profiler import InvestmentProfiler

        perfil = InvestmentProfiler()
        monkeypatch.setattr(perfil, "_get_user_items", lambda uid: [(ITEM, "Nubank")])
        return {p.product_name: p for p in perfil.get_portfolio(UID)}

    def test_ganho_e_o_bruto_menos_o_aplicado(self, carteira):
        cdb = carteira["CDB Nubank 110% CDI"]
        assert cdb.amount == pytest.approx(10000.0)            # amountOriginal
        assert cdb.current_balance == pytest.approx(11800.0)   # amount (bruto)
        assert cdb.unrealized_gain == pytest.approx(1800.0)
        # 500 dias aplicado → 17,5% da tabela regressiva
        assert cdb.estimated_ir == pytest.approx(315.0)

    def test_tempo_de_aplicacao_vem_da_data_de_compra(self, carteira):
        assert carteira["CDB Nubank 110% CDI"].holding_months >= 16   # e não 1 mês pela data de referência

    def test_subtipos_reais_da_pluggy(self, carteira):
        assert carteira["Fundo Multimercado FIC FIM"].product_type == "FUNDO_MM"
        assert carteira["Fundo Multimercado FIC FIM"].has_come_cotas is True
        assert carteira["Tesouro Selic 2029"].product_type == "TESOURO"
        assert carteira["LCI 95% CDI"].is_exempt and carteira["LCI 95% CDI"].estimated_ir == 0

    def test_banco_vem_do_emissor_ou_da_conexao(self, carteira):
        assert carteira["CDB Nubank 110% CDI"].bank_name == "Nu Financeira"
        assert carteira["Fundo Multimercado FIC FIM"].bank_name == "Nubank"   # sem emissor: a conexão

    def test_resgatado_nao_e_posicao(self, carteira):
        assert "CDB antigo" not in carteira


# ── as personas do demo no formato da Pluggy ──────────────────────────────


class TestPersonaComoAPluggyEntregaria:
    @pytest.fixture(scope="class")
    def ana(self):
        from demo.personas import PERSONAS
        from demo.pluggy_cenario import cenario_da_persona

        return PERSONAS["ana"], cenario_da_persona(PERSONAS["ana"])

    def test_um_item_por_banco_do_usuario(self, ana):
        import uuid

        persona, cenario = ana
        assert len(cenario.itens) == len(persona.banks)
        assert all(uuid.UUID(i) for i in cenario.itens)   # a rota POST /pluggy/items exige UUID
        assert {i["clientUserId"] for i in cenario.itens.values()} == {persona.user_id}

    def test_saldo_do_extrato_fecha_com_o_saldo_da_conta(self, ana):
        _, cenario = ana
        for contas in cenario.contas.values():
            for conta in contas:
                txs = cenario.transacoes.get(conta["id"]) or []
                if conta["type"] == "BANK" and txs:
                    ultima = max(txs, key=lambda t: (t["date"], t.get("order", 0)))
                    assert ultima["balance"] == pytest.approx(conta["balance"])

    def test_investimento_nao_e_conta_e_soma_o_saldo_aplicado(self, ana):
        persona, cenario = ana
        banco = persona.bank_by_role("investment")
        from demo.pluggy_cenario import item_id_da_persona

        item_id = item_id_da_persona(persona.user_id, banco.institution)
        assert all(c["type"] != "INVESTMENT" for c in cenario.contas[item_id])
        bruto = sum(i["amount"] for i in cenario.investimentos[item_id])
        assert bruto == pytest.approx(banco.accounts[0].balance, abs=0.05)

    def test_ids_unicos_e_categorias_da_arvore_da_pluggy(self, ana):
        _, cenario = ana
        todas = [t for txs in cenario.transacoes.values() for t in txs]
        assert len({t["id"] for t in todas}) == len(todas)
        categorizadas = [t for t in todas if t["category"]]
        assert len(categorizadas) / len(todas) > 0.8
        assert all(t["categoryId"] in (None, pf.categoria_id(t["category"])) for t in todas)
