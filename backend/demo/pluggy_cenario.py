"""
demo/pluggy_cenario.py — As personas do demo como a Pluggy as entregaria.

O gerador de personas produz lançamentos num formato próprio (`id`,
`accountId`, `transaction_date`, `amount`) que entrava direto no ETL. Aqui
cada persona vira o que a API da Pluggy devolveria para ela: um Item por banco
(com o conector, nome e cor), Accounts BANK/CREDIT com bankData/creditData,
Transactions com type, categoria, saldo, paymentData e creditCardMetadata, e
Investments. Servido pelo `PluggySimulador`, esse cenário entra no Nexa pelo
mesmo caminho de produção: POST /pluggy/items → job de sync → ETL.

    PYTHONPATH=. python -m demo.pluggy_cenario --persona ana --porta 8787

Ids de conector e cores: o do Itaú (601, EC7000) é o do exemplo oficial da
Pluggy; os demais são ilustrativos — o Nexa resolve o banco pelo NOME.
"""

from __future__ import annotations

import argparse
import calendar
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from app.core.integrations import pluggy_formato as pf
from app.core.integrations.pluggy_simulador import CenarioPluggy, PluggySimulador

# ── bancos ────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Banco:
    connector_id: int
    nome: str
    cor: str
    site: str
    agencia: str


BANCOS: dict[str, Banco] = {
    "itau":     Banco(601, "Itaú", "EC7000", "https://www.itau.com.br", "0341"),
    "nubank":   Banco(612, "Nubank", "820AD1", "https://nubank.com.br", "0001"),
    "inter":    Banco(615, "Inter", "FF7A00", "https://www.bancointer.com.br", "0001"),
    "bradesco": Banco(603, "Bradesco", "CC092F", "https://banco.bradesco", "2290"),
    "caixa":    Banco(619, "Caixa Econômica Federal", "005CA9", "https://www.caixa.gov.br", "1679"),
    "pagbank":  Banco(625, "PagBank", "1BB99A", "https://pagbank.com.br", "0001"),
    "pan":      Banco(631, "Banco Pan", "00AEEF", "https://www.bancopan.com.br", "0001"),
    "santander": Banco(608, "Santander", "EC0000", "https://www.santander.com.br", "3003"),
    "bb":       Banco(604, "Banco do Brasil", "FCFC30", "https://www.bb.com.br", "1234"),
    "c6":       Banco(628, "C6 Bank", "242424", "https://www.c6bank.com.br", "0001"),
}


# ── categorias (nomes da árvore de categorias da Pluggy, em inglês) ────────

_REGRAS_DE_CATEGORIA: list[tuple[str, str]] = [
    (r"PAGAMENTO FATURA|PAGTO FATURA|FATURA CARTAO|CARTAO CREDITO PAGAMENTO", "Credit card payment"),
    (r"SALARIO|FOLHA|PROVENTOS", "Salary"),
    (r"MAQUININHA|PIX RECEBIDO CLIENTE", "Entrepreneurial activities"),
    (r"DEPOSITO POUPANCA", "Same person transfer"),
    (r"\bPIX\b", "Transfer - PIX"),
    (r"\bTED\b", "Transfer - TED"),
    (r"IFOOD|RAPPI|UBER ?EATS|ZE DELIVERY|DELIVERY", "Food delivery"),
    (r"RESTAURANTE|LANCHONETE|PADARIA|CAFETERIA|PIZZARIA|BURGER|OUTBACK|BAR ", "Eating out"),
    (r"MERCADO LIVRE|SHOPEE|AMAZON|MAGALU|AMERICANAS|ALIEXPRESS", "Online shopping"),
    (r"SUPERMERCADO|MERCADO|ATACADAO|ASSAI|CARREFOUR|HORTIFRUTI", "Groceries"),
    (r"UBER|99POP|CABIFY|TAXI", "Taxi and ride-hailing"),
    (r"POSTO|SHELL|IPIRANGA|PETROBRAS|COMBUSTIVEL", "Gas stations"),
    (r"ESTACIONAMENTO|ESTAPAR", "Parking"),
    (r"PEDAGIO|SEM PARAR|CONECTCAR", "Tolls and in-vehicle payment"),
    (r"FARMACIA|DROGA|DROGASIL|RAIA", "Pharmacy"),
    (r"NETFLIX|DISNEY|HBO|PRIME VIDEO|GLOBOPLAY|YOUTUBE", "Video streaming"),
    (r"SPOTIFY|DEEZER|APPLE MUSIC", "Music streaming"),
    (r"ALUGUEL", "Rent"),
    (r"CONDOMINIO", "Housing"),
    (r"ENEL|CEMIG|COPEL|ENERGIA|CPFL|LIGHT SA", "Electricity"),
    (r"SABESP|SANEAMENTO|COPASA|AGUA", "Water"),
    (r"VIVO|CLARO|\bTIM\b", "Mobile"),
    (r"INTERNET|FIBRA", "Internet"),
    (r"ACADEMIA|SMART ?FIT|WELLHUB|GYMPASS", "Wellness and fitness"),
    (r"FACULDADE|UNIVERSIDADE|ESCOLA|CURSO|UDEMY|ALURA", "Education"),
    (r"ANUIDADE", "Credit card fees"),
    (r"\bIOF\b", "Tax on financial operations"),
    (r"JUROS|ENCARGOS|CHEQUE ESPECIAL|ROTATIVO", "Interests charged"),
    (r"TARIFA|PACOTE|CESTA", "Account fees"),
    (r"SEGURO", "Insurance"),
    (r"DAS MEI|SIMPLES NACIONAL|DARF|IPVA|IPTU", "Taxes"),
    (r"RENDIMENTO", "Proceeds interests and dividends"),
    (r"APLICACAO|RESGATE|\bCDB\b|TESOURO|CAPITALIZACAO", "Fixed income"),
]
_REGRAS_COMPILADAS = [(re.compile(p), c) for p, c in _REGRAS_DE_CATEGORIA]


def categoria_pluggy(descricao: str) -> Optional[str]:
    """Categoria que a Pluggy daria ao lançamento (None = não categorizado)."""
    texto = (descricao or "").upper()
    for regra, categoria in _REGRAS_COMPILADAS:
        if regra.search(texto):
            return categoria
    return None


# "LOJA X 3/10" — a marca k/n no fim da descrição, como o extrato brasileiro usa.
_PARCELA = re.compile(r"(\d{1,2})\s*/\s*(\d{1,2})\s*$")
# Lançamentos que, num extrato real, saem na FATURA do cartão, não na conta.
_SO_NO_CARTAO = re.compile(r"ROTATIVO CARTAO|ANUIDADE")


# ── cartões ───────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Cartao:
    """O que o creditData da Pluggy conta de um cartão."""
    nome_comercial: str
    bandeira: str        # MASTERCARD | VISA | ELO | AMEX | HIPERCARD
    nivel: str           # GOLD | PLATINUM | BLACK | INFINITE ...
    final: str
    limite: float
    disponivel: Optional[float] = None


def _cartao_padrao(banco: Banco, devido: float, semente: int) -> Cartao:
    limite = max(3000.0, round((devido * 4) / 500) * 500)
    return Cartao(f"{banco.nome} Mastercard Gold", "MASTERCARD", "GOLD", f"{1000 + semente % 9000}", limite)


# ── conversão ─────────────────────────────────────────────────────────────


def _momento(raw: dict) -> datetime:
    bruto = raw.get("date") or raw.get("transaction_date")
    m = datetime.fromisoformat(str(bruto).replace("Z", "+00:00"))
    return m if m.tzinfo else m.replace(tzinfo=timezone.utc)


def _numero_da_conta(banco: Banco, semente: str) -> str:
    n = int(pf.id_estavel(semente).replace("-", "")[:12], 16) % 10_000_000
    return f"{banco.agencia}/{n:07d}-{n % 9}"


def _proximo_dia(hoje: date, dia: int) -> date:
    ano, mes = (hoje.year, hoje.month) if hoje.day < dia else (
        (hoje.year + (hoje.month == 12)), (hoje.month % 12) + 1)
    return date(ano, mes, min(dia, calendar.monthrange(ano, mes)[1]))


def _pagamento_e_contraparte(descricao: str, valor: float, dono: str) -> Optional[dict]:
    texto = descricao.upper()
    metodo = "PIX" if "PIX" in texto else "TED" if re.search(r"\bTED\b", texto) else None
    if metodo is None:
        return None
    outro = re.sub(r"\b(PIX|TED|ENVIADO|RECEBIDO|RECEBIDA|TRANSF(ERENCIA)?)\b", "", texto).strip(" *-") or "CONTRAPARTE"
    eu = pf.participante(dono)
    lado = pf.participante(outro.title())
    return pf.dados_de_pagamento(metodo, pagador=lado if valor > 0 else eu, recebedor=eu if valor > 0 else lado)


def _transacoes_da_conta_bancaria(
    brutas: list[dict], conta: dict, uid: str, dono: str,
) -> list[dict]:
    """Conta corrente/poupança: sinal do extrato, saldo após cada lançamento."""
    ordenadas = sorted(brutas, key=_momento)
    saldo = conta["balance"] - sum(float(r["amount"]) for r in ordenadas)   # saldo antes do 1º
    saida = []
    for i, r in enumerate(ordenadas):
        valor = round(float(r["amount"]), 2)
        saldo = round(saldo + valor, 2)
        desc = str(r.get("description") or "")
        saida.append(pf.transacao(
            pf.id_estavel(uid, r["id"]), conta["id"], _momento(r), desc, valor,
            tipo="DEBIT" if valor < 0 else "CREDIT",
            saldo=saldo,
            categoria=categoria_pluggy(desc),
            descricao_crua=desc,
            pagamento=_pagamento_e_contraparte(desc, valor, dono),
            ordem=i,
        ))
    return saida


def _transacoes_do_cartao(brutas: list[dict], conta: dict, uid: str, final: str) -> list[dict]:
    """
    Cartão: compra é POSITIVA (aumenta o saldo devedor, type DEBIT);
    pagamento/estorno é NEGATIVO (type CREDIT). Sem saldo por transação.
    """
    saida = []
    for r in sorted(brutas, key=_momento):
        valor_da_conta = round(float(r["amount"]), 2)          # perspectiva do bolso: compra < 0
        momento = _momento(r)
        desc = str(r.get("description") or "")
        parcela = _PARCELA.search(desc.upper())
        n, total = (int(parcela.group(1)), int(parcela.group(2))) if parcela else (None, None)
        if n and total and not (1 <= n <= total):
            n = total = None
        saida.append(pf.transacao(
            pf.id_estavel(uid, r["id"]), conta["id"], momento, desc, -valor_da_conta,
            tipo="DEBIT" if valor_da_conta < 0 else "CREDIT",
            saldo=None,
            categoria=categoria_pluggy(desc),
            cartao=pf.metadados_de_cartao(
                numero_cartao=final,
                data_da_compra=momento,
                parcela=n, total_de_parcelas=total,
                valor_total=abs(valor_da_conta) * total if n and total else None,
                fatura=f"{momento.year}-{momento.month:02d}",
            ),
        ))
    return saida


def _carteira(item_id: str, uid: str, total: float, banco: Banco, hoje: date) -> list[dict]:
    """Uma carteira plausível que soma `total` em valor bruto."""
    # (fração, type, subtype, nome, meses aplicado, rendimento a.a., isento, taxa, tipo de taxa)
    composicao = [
        (0.45, "FIXED_INCOME", "CDB", f"CDB {banco.nome} 110% CDI", 14, 0.135, False, 110.0, "CDI"),
        (0.25, "FIXED_INCOME", "LCI", f"LCI {banco.nome} 95% CDI", 9, 0.115, True, 95.0, "CDI"),
        (0.20, "MUTUAL_FUND", "MULTIMARKET_FUND", "Fundo Multimercado Macro FIC FIM", 20, 0.12, False, None, None),
        (0.10, "FIXED_INCOME", "TREASURY", "Tesouro Selic 2029", 6, 0.14, False, 100.0, "SELIC"),
    ]
    carteira = []
    for i, (fracao, tipo, subtipo, nome, meses, rendimento, isento, taxa, tipo_taxa) in enumerate(composicao):
        bruto = round(total * fracao, 2)
        aplicado = round(bruto / (1 + rendimento * meses / 12), 2)
        dias = meses * 30
        aliquota = 0.0 if isento else (0.225 if dias <= 180 else 0.20 if dias <= 360 else 0.175 if dias <= 720 else 0.15)
        carteira.append(pf.investimento(
            pf.id_estavel(uid, item_id, "inv", i), item_id,
            type=tipo, subtype=subtipo, name=nome,
            valor_aplicado=aplicado, bruto_atual=bruto,
            ir_estimado=round((bruto - aplicado) * aliquota, 2),
            data_da_compra=hoje - timedelta(days=dias),
            vencimento=(hoje + timedelta(days=720)) if tipo == "FIXED_INCOME" else None,
            emissor=banco.nome if subtipo in ("CDB", "LCI") else ("Tesouro Nacional" if subtipo == "TREASURY" else None),
            taxa=taxa, tipo_de_taxa=tipo_taxa,
            cotas=round(bruto / 3.5124, 4) if tipo == "MUTUAL_FUND" else None,
            isento=isento,
            referencia=hoje,
        ))
    return carteira


def item_id_da_persona(user_id: str, instituicao: str) -> str:
    """UUID estável do item daquele banco para aquele usuário."""
    return pf.id_estavel(user_id, instituicao, "item")


def cenario_da_persona(
    persona,
    grupos: Optional[dict[str, list[dict]]] = None,
    cartoes: Optional[dict[str, Cartao]] = None,
    hoje: Optional[date] = None,
) -> CenarioPluggy:
    """
    Persona → o que a Pluggy entregaria para ela.

    `grupos` são os lançamentos crus por banco (padrão: generate_raw_transactions);
    `cartoes` detalha o creditData por banco (padrão: um Gold genérico).
    O id do item é um UUID, como na Pluggy — a rota POST /pluggy/items recusa
    qualquer outra coisa (ver `item_id_da_persona`).
    """
    from demo.personas import generate_raw_transactions

    hoje = hoje or date.today()
    agora = datetime.now(timezone.utc)
    uid = persona.user_id
    grupos = grupos if grupos is not None else generate_raw_transactions(persona)
    cartoes = cartoes or {}
    cenario = CenarioPluggy()

    for banco_persona in persona.banks:
        inst = banco_persona.institution
        banco = BANCOS.get(inst) or Banco(699, banco_persona.name, "333333", "https://example.com.br", "0001")
        item_id = item_id_da_persona(uid, inst)
        conector = pf.conector(banco.connector_id, banco.nome, banco.cor, banco.site)
        cenario.itens[item_id] = pf.item(
            item_id, conector, uid,
            criado_em=agora - timedelta(days=30), atualizado_em=agora,
            consentimento_ate=agora + timedelta(days=335),
        )

        contas: list[dict] = []
        por_tipo: dict[str, dict] = {}
        for conta_persona in banco_persona.accounts:
            tipo = conta_persona.type.upper()
            acc_id = pf.id_estavel(uid, inst, tipo)
            if tipo in ("CHECKING", "SAVINGS"):
                conta = pf.conta_bancaria(
                    acc_id, item_id,
                    subtype="CHECKING_ACCOUNT" if tipo == "CHECKING" else "SAVINGS_ACCOUNT",
                    number=_numero_da_conta(banco, acc_id),
                    balance=conta_persona.balance,
                    name="Conta Corrente" if tipo == "CHECKING" else "Conta Poupança",
                    owner=persona.full_name,
                    limite_cheque_especial=2000.0 if tipo == "CHECKING" and conta_persona.balance < 0 else None,
                )
            elif tipo == "CREDIT":
                devido = abs(conta_persona.balance)
                spec = cartoes.get(inst) or _cartao_padrao(banco, devido, int(acc_id.replace("-", "")[:8], 16))
                disponivel = spec.disponivel if spec.disponivel is not None else max(spec.limite - devido, 0.0)
                conta = pf.cartao_de_credito(
                    acc_id, item_id,
                    number=spec.final, balance=devido,
                    name=f"{spec.bandeira.title()} {spec.nivel.title()}",
                    marketing_name=spec.nome_comercial,
                    level=spec.nivel, brand=spec.bandeira,
                    credit_limit=spec.limite, available_credit_limit=disponivel,
                    fechamento=_proximo_dia(hoje, 3), vencimento=_proximo_dia(hoje, 10),
                    minimum_payment=round(devido * 0.15, 2),
                    owner=persona.full_name,
                )
            elif tipo == "INVESTMENT":
                # Na Pluggy, investimento não é Account: vem em GET /investments.
                cenario.investimentos.setdefault(item_id, []).extend(
                    _carteira(item_id, uid, conta_persona.balance, banco, hoje))
                continue
            else:
                continue
            contas.append(conta)
            por_tipo[tipo] = conta
        cenario.contas[item_id] = contas

        # Lançamentos: cada um na conta onde sairia num extrato real.
        brutas = grupos.get(inst, [])
        cartao = por_tipo.get("CREDIT")
        conta_mov = por_tipo.get("CHECKING") or por_tipo.get("SAVINGS")
        no_cartao, na_conta = [], []
        for r in brutas:
            desc = str(r.get("description") or "").upper()
            vai_pro_cartao = cartao is not None and (
                banco_persona.role == "spending" or _SO_NO_CARTAO.search(desc) or conta_mov is None)
            (no_cartao if vai_pro_cartao else na_conta).append(r)
        if conta_mov is not None and na_conta:
            cenario.transacoes[conta_mov["id"]] = _transacoes_da_conta_bancaria(
                na_conta, conta_mov, uid, persona.full_name)
        if cartao is not None and no_cartao:
            cenario.transacoes[cartao["id"]] = _transacoes_do_cartao(
                no_cartao, cartao, uid, cartao["number"])

    return cenario


# ── linha de comando ──────────────────────────────────────────────────────


def main() -> None:  # pragma: no cover - uso manual
    from demo.personas import PERSONAS

    parser = argparse.ArgumentParser(description="Serve uma persona como a API da Pluggy.")
    parser.add_argument("--persona", choices=sorted(PERSONAS), action="append", required=True)
    parser.add_argument("--porta", type=int, default=8787)
    parser.add_argument("--client-id", default="simulador")
    parser.add_argument("--client-secret", default="simulador")
    args = parser.parse_args()

    cenario = CenarioPluggy(client_id=args.client_id, client_secret=args.client_secret)
    for nome in args.persona:
        cenario.juntar(cenario_da_persona(PERSONAS[nome]))
    sim = PluggySimulador(cenario, porta=args.porta)
    print(f"Pluggy simulada em {sim.url} — {len(cenario.itens)} itens:")
    for item_id, item in cenario.itens.items():
        print(f"  {item_id}  ({item['connector']['name']}, clientUserId={item['clientUserId']})")
    print(f"Backend: PLUGGY_BASE_URL={sim.url} PLUGGY_CLIENT_ID={args.client_id} PLUGGY_CLIENT_SECRET=…")
    sim.servir_para_sempre()


if __name__ == "__main__":  # pragma: no cover
    main()
