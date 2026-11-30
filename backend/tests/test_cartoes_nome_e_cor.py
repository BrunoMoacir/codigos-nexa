"""
Cartões: nome comercial do produto e cor do banco vindos da Pluggy.

O app desenha o cartão no visual do emissor; `marketingName` distingue a linha
(Personnalité, Ultravioleta…) e `connector.primaryColor` dá a cor a qualquer
banco. A cor vai para o estilo do cartão, então só passa "#RRGGBB".
"""

import uuid

import pytest
from fastapi.testclient import TestClient

from app.core.db.cards import cor_hex, get_cards, nome_comercial, save_credit_cards

BASE = "/api/v1"


class TestCorHex:
    @pytest.mark.parametrize("entrada,esperado", [
        ("820AD1", "#820AD1"),          # a Pluggy manda sem "#"
        ("#ec7000", "#EC7000"),
        ("  #CC092F  ", "#CC092F"),
    ])
    def test_aceita_hexadecimal_de_seis_digitos(self, entrada, esperado):
        assert cor_hex(entrada) == esperado

    @pytest.mark.parametrize("entrada", [
        "red", "#12345", "#1234567", "rgb(0,0,0)",
        "820AD1; background: url(https://evil.example/x.png)",
        "#820AD1\" onload=\"x", "", None, 820, ["#820AD1"],
    ])
    def test_recusa_o_resto(self, entrada):
        assert cor_hex(entrada) is None


class TestNomeComercial:
    def test_apara_e_limita(self):
        assert nome_comercial({"marketingName": "  Nubank   Ultravioleta  "}) == "Nubank Ultravioleta"
        assert len(nome_comercial({"marketingName": "x" * 500})) == 120

    def test_ausente_ou_invalido(self):
        assert nome_comercial({}) is None
        assert nome_comercial({"marketingName": "   "}) is None
        assert nome_comercial({"marketingName": 123}) is None


def _conta_credito(**extra):
    conta = {"id": f"acc-{uuid.uuid4().hex[:8]}", "type": "CREDIT", "marketingName": "Nubank Ultravioleta",
             "number": "5162xxxxxxxx4821", "creditData": {"brand": "MASTERCARD", "level": "BLACK",
                                                         "creditLimit": 18000, "availableCreditLimit": 15160}}
    conta.update(extra)
    return conta


class TestSyncGrava:
    def test_grava_nome_comercial_cor_e_banco_do_conector(self):
        uid = f"cartao-{uuid.uuid4().hex[:10]}"
        assert save_credit_cards(uid, "item-1", [_conta_credito()],
                                 conector={"name": "Nubank", "primaryColor": "820AD1"}) == 1
        [c] = get_cards(uid)
        assert c.bank_name == "Nubank"                 # não "Nubank Ultravioleta"
        assert c.marketing_name == "Nubank Ultravioleta"
        assert c.primary_color == "#820AD1"
        assert c.last4 == "4821" and c.level == "BLACK"

    def test_cor_invalida_do_conector_nao_e_gravada(self):
        uid = f"cartao-{uuid.uuid4().hex[:10]}"
        save_credit_cards(uid, "item-1", [_conta_credito()],
                          conector={"name": "Banco X", "primaryColor": "red;background:url(x)"})
        [c] = get_cards(uid)
        assert c.primary_color is None and c.bank_name == "Banco X"

    def test_sem_conector_continua_como_antes(self):
        uid = f"cartao-{uuid.uuid4().hex[:10]}"
        save_credit_cards(uid, "item-1", [_conta_credito(institutionName="Itaú")])
        [c] = get_cards(uid)
        assert c.bank_name == "Itaú" and c.primary_color is None
        assert c.marketing_name == "Nubank Ultravioleta"


class TestRota:
    def test_get_cards_devolve_nome_comercial_e_cor(self):
        from app.main import app

        cliente = TestClient(app)
        email = f"cc_{uuid.uuid4().hex[:8]}@nexa.test"
        r = cliente.post(f"{BASE}/auth/register", json={"email": email, "password": "SenhaForte@2026", "accepted_terms": True})
        uid = r.json()["user_id"]
        token = cliente.post(f"{BASE}/auth/token", data={"username": email, "password": "SenhaForte@2026"}).json()["access_token"]
        save_credit_cards(uid, "item-1", [_conta_credito(marketingName="Itaú Personnalité Visa Infinite")],
                          conector={"name": "Itaú", "primaryColor": "#ec7000"})
        [card] = cliente.get(f"{BASE}/pluggy/cards", headers={"Authorization": f"Bearer {token}"}).json()
        assert card["marketing_name"] == "Itaú Personnalité Visa Infinite"
        assert card["primary_color"] == "#EC7000"
        assert card["bank_name"] == "Itaú"


class TestSyncBuscaOItemUmaVez:
    def test_resolve_institution_reaproveita_o_item(self):
        from app.pluggy_sync import runner

        class _Pluggy:
            chamadas = 0

            def get_item(self, item_id):
                self.chamadas += 1
                return {"connector": {"id": 212, "name": "Nubank", "primaryColor": "820AD1"}}

        pluggy = _Pluggy()
        item = runner._buscar_item(pluggy, "item-1")
        runner._resolve_institution(pluggy, "item-1", item=item)
        assert pluggy.chamadas == 1

    def test_item_que_falha_nao_derruba(self):
        from app.pluggy_sync import runner

        class _Fora:
            def get_item(self, item_id):
                raise RuntimeError("pluggy fora")

        assert runner._buscar_item(_Fora(), "item-1") is None
        assert runner._resolve_institution(_Fora(), "item-1") == runner.DESCONHECIDO
