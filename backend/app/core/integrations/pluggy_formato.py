"""
app/core/integrations/pluggy_formato.py — Os objetos da Pluggy, campo a campo.

Cada função devolve o dict EXATO que a API da Pluggy (api.pluggy.ai) entrega:
mesmas chaves, camelCase, `null` onde a instituição não informa, datas ISO
8601 em UTC com milissegundos ("2026-11-28T03:00:00.000Z").

A fonte é a tipagem do SDK oficial (pluggyai/pluggy-node, src/types/*.ts) e a
documentação (docs.pluggy.ai). Convenções que importam para o ETL:

- Conta corrente/poupança: `amount` negativo é saída (type DEBIT), positivo é
  entrada (type CREDIT).
- Cartão de crédito: o sinal é o do SALDO DEVEDOR — compra é POSITIVA
  ("adds to the balance", type DEBIT), pagamento da fatura é NEGATIVO.
- Transação de cartão não traz saldo (`balance` nulo): o ETL já trata conta
  que nunca manda saldo (app/forecast/etl/ingestor.py).
- `primaryColor` do conector vem sem '#': "EC7000" (exemplo oficial do Itaú).
- Investimento: `amountOriginal` é o valor aplicado, `amount` o bruto atual,
  `balance` o líquido (depois de IR/IOF); `date` é a data de REFERÊNCIA do
  valor, não a da compra.

Categorias: a Pluggy manda `category` em inglês e `categoryId` de 8 dígitos.
Só os ids confirmados na documentação estão aqui; os demais vão como null
até serem conferidos em `GET /categories` (o Nexa não lê `categoryId`).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, time, timezone
from typing import Any, Optional

# ── datas ─────────────────────────────────────────────────────────────────


def iso(momento: datetime | date) -> str:
    """'2026-11-28T03:00:00.000Z' — o formato de data de toda resposta da Pluggy."""
    if not isinstance(momento, datetime):
        momento = datetime.combine(momento, time(3, 0), tzinfo=timezone.utc)  # meia-noite em Brasília
    if momento.tzinfo is None:
        momento = momento.replace(tzinfo=timezone.utc)
    momento = momento.astimezone(timezone.utc)
    return momento.strftime("%Y-%m-%dT%H:%M:%S.") + f"{momento.microsecond // 1000:03d}Z"


def id_estavel(*partes: object) -> str:
    """UUID determinístico — os ids da Pluggy são UUIDs; reexecutar dá o mesmo id."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "pluggy-simulador:" + ":".join(map(str, partes))))


# ── categorias ────────────────────────────────────────────────────────────

#: Ids de categoria confirmados em docs.pluggy.ai (categorization/categories-list).
CATEGORIA_ID_CONFIRMADO: dict[str, str] = {
    "Income": "01000000",
    "Salary": "01010000",
    "Transfers": "05000000",
    "Transfer - TED": "05080000",
    "Taxi and ride-hailing": "19050000",
}


def categoria_id(nome: Optional[str]) -> Optional[str]:
    return CATEGORIA_ID_CONFIRMADO.get(nome or "")


# ── paginação ─────────────────────────────────────────────────────────────


def pagina(resultados: list[dict], page: int = 1, page_size: int = 20) -> dict:
    """PageResponse<T> — {results, page, total, totalPages}."""
    total = len(resultados)
    total_pages = max(1, -(-total // page_size)) if total else 1
    inicio = (page - 1) * page_size
    return {
        "results": resultados[inicio:inicio + page_size],
        "page": page,
        "total": total,
        "totalPages": total_pages,
    }


# ── conector e item ───────────────────────────────────────────────────────

_PRODUTOS_BANCO = ["ACCOUNTS", "CREDIT_CARDS", "TRANSACTIONS", "PAYMENT_DATA", "INVESTMENTS", "IDENTITY", "LOANS"]


def conector(
    id: int,
    name: str,
    primary_color: str,
    institution_url: str,
    *,
    image_url: Optional[str] = None,
    type: str = "PERSONAL_BANK",
    products: Optional[list[str]] = None,
    is_open_finance: bool = True,
    criado_em: datetime = datetime(2023, 3, 1, tzinfo=timezone.utc),
) -> dict:
    """Connector — o banco por trás do item. `primaryColor` sem '#'."""
    return {
        "id": id,
        "name": name,
        "institutionUrl": institution_url,
        "imageUrl": image_url or f"https://cdn.pluggy.ai/assets/connector-icons/{id}.svg",
        "primaryColor": primary_color.lstrip("#").upper(),
        "type": type,
        "country": "BR",
        "credentials": [],
        "hasMFA": False,
        "oauth": is_open_finance,
        "health": {"status": "ONLINE", "stage": None},
        "isOpenFinance": is_open_finance,
        "isSandbox": False,
        "supportsPaymentInitiation": is_open_finance,
        "supportsScheduledPayments": is_open_finance,
        "supportsSmartTransfers": False,
        "supportsAutomaticPix": False,
        "supportsBoletoManagement": False,
        "products": list(products or _PRODUTOS_BANCO),
        "createdAt": iso(criado_em),
        "updatedAt": iso(criado_em),
    }


def item(
    id: str,
    connector: dict,
    client_user_id: str,
    *,
    status: str = "UPDATED",
    execution_status: str = "SUCCESS",
    criado_em: Optional[datetime] = None,
    atualizado_em: Optional[datetime] = None,
    consentimento_ate: Optional[datetime] = None,
) -> dict:
    """Item — uma conexão do usuário com um banco."""
    agora = datetime.now(timezone.utc)
    criado = criado_em or agora
    atualizado = atualizado_em or agora
    return {
        "id": id,
        "connector": connector,
        "status": status,
        "statusDetail": None,
        "error": None,
        "executionStatus": execution_status,
        "createdAt": iso(criado),
        "updatedAt": iso(atualizado),
        "lastUpdatedAt": iso(atualizado) if status == "UPDATED" else None,
        "parameter": None,
        "webhookUrl": None,
        "clientUserId": client_user_id,
        "userAction": None,
        "consecutiveFailedLoginAttempts": 0,
        "nextAutoSyncAt": None,
        "consentExpiresAt": iso(consentimento_ate) if consentimento_ate else None,
        "resourcesCollectedAt": iso(atualizado) if connector.get("isOpenFinance") else None,
        "hasResourcesPendingAuthorization": False if connector.get("isOpenFinance") else None,
    }


# ── contas ────────────────────────────────────────────────────────────────


def conta_bancaria(
    id: str,
    item_id: str,
    *,
    subtype: str = "CHECKING_ACCOUNT",
    number: str,
    balance: float,
    name: str,
    marketing_name: Optional[str] = None,
    owner: Optional[str] = None,
    tax_number: Optional[str] = None,
    limite_cheque_especial: Optional[float] = None,
) -> dict:
    """Account BANK (corrente ou poupança), com bankData."""
    usado = round(-balance, 2) if limite_cheque_especial and balance < 0 else (0.0 if limite_cheque_especial else None)
    return {
        "id": id,
        "itemId": item_id,
        "type": "BANK",
        "subtype": subtype,
        "number": number,
        "balance": round(balance, 2),
        "name": name,
        "marketingName": marketing_name,
        "owner": owner,
        "taxNumber": tax_number,
        "currencyCode": "BRL",
        "bankData": {
            "transferNumber": number,
            "closingBalance": round(balance, 2),
            "automaticallyInvestedBalance": 0.0 if subtype == "CHECKING_ACCOUNT" else None,
            "overdraftContractedLimit": limite_cheque_especial,
            "overdraftUsedLimit": usado,
            "unarrangedOverdraftAmount": None,
            "hasReservedBalance": False,
            "reservedBalances": None,
        },
        "creditData": None,
    }


def cartao_de_credito(
    id: str,
    item_id: str,
    *,
    number: str,
    balance: float,
    name: str,
    marketing_name: Optional[str],
    level: Optional[str],
    brand: Optional[str],
    credit_limit: float,
    available_credit_limit: float,
    fechamento: date,
    vencimento: date,
    minimum_payment: Optional[float] = None,
    owner: Optional[str] = None,
    tax_number: Optional[str] = None,
) -> dict:
    """Account CREDIT/CREDIT_CARD — `balance` é o saldo devedor (positivo)."""
    return {
        "id": id,
        "itemId": item_id,
        "type": "CREDIT",
        "subtype": "CREDIT_CARD",
        "number": number,
        "balance": round(balance, 2),
        "name": name,
        "marketingName": marketing_name,
        "owner": owner,
        "taxNumber": tax_number,
        "currencyCode": "BRL",
        "bankData": None,
        "creditData": {
            "level": level,
            "brand": brand,
            "balanceCloseDate": iso(fechamento),
            "balanceDueDate": iso(vencimento),
            "availableCreditLimit": round(available_credit_limit, 2),
            "balanceForeignCurrency": 0.0,
            "minimumPayment": round(minimum_payment, 2) if minimum_payment is not None else None,
            "creditLimit": round(credit_limit, 2),
            "isLimitFlexible": False,
            "status": "ACTIVE",
            "holderType": "MAIN",
            "additionalCards": None,
        },
    }


# ── transações ────────────────────────────────────────────────────────────


def participante(nome: str, *, documento: Optional[str] = None, tipo: str = "CPF") -> dict:
    """TransactionPaymentParticipant (pagador/recebedor de PIX/TED)."""
    p: dict[str, Any] = {"name": nome}
    if documento:
        p["documentNumber"] = {"type": tipo, "value": documento}
    return p


def dados_de_pagamento(
    metodo: str,
    *,
    pagador: Optional[dict] = None,
    recebedor: Optional[dict] = None,
    motivo: Optional[str] = None,
) -> dict:
    """TransactionPaymentData — PIX, TED, DOC ou BOLETO."""
    d: dict[str, Any] = {"paymentMethod": metodo, "boletoMetadata": None}
    if pagador:
        d["payer"] = pagador
    if recebedor:
        d["receiver"] = recebedor
    if motivo:
        d["reason"] = motivo
    return d


def comerciante(nome: str, *, razao_social: Optional[str] = None, cnpj: str = "", cnae: Optional[str] = None,
                categoria: Optional[str] = None) -> dict:
    """TransactionMerchantData — vem aninhado (o sync achata para o nome)."""
    m: dict[str, Any] = {"name": nome, "businessName": razao_social or nome.upper(), "cnpj": cnpj}
    if cnae:
        m["cnae"] = cnae
    if categoria:
        m["category"] = categoria
    return m


def metadados_de_cartao(
    *,
    numero_cartao: str,
    data_da_compra: Optional[datetime] = None,
    parcela: Optional[int] = None,
    total_de_parcelas: Optional[int] = None,
    valor_total: Optional[float] = None,
    mcc: Optional[int] = None,
    fatura: Optional[str] = None,
) -> dict:
    """CreditCardMetadata — parcela, MCC, cartão mascarado, fatura."""
    md: dict[str, Any] = {"cardNumber": numero_cartao}
    if data_da_compra is not None:
        md["purchaseDate"] = iso(data_da_compra)
    if parcela and total_de_parcelas:
        md["installmentNumber"] = parcela
        md["totalInstallments"] = total_de_parcelas
        md["paymentType"] = "INSTALLMENT"
        if valor_total is not None:
            md["totalAmount"] = round(valor_total, 2)
    else:
        md["paymentType"] = "SINGLE"
    if mcc is not None:
        md["payeeMCC"] = mcc
    if fatura:
        md["billForecastDate"] = fatura
    return md


def transacao(
    id: str,
    account_id: str,
    momento: datetime,
    descricao: str,
    amount: float,
    *,
    tipo: str,
    saldo: Optional[float],
    categoria: Optional[str] = None,
    descricao_crua: Optional[str] = None,
    status: str = "POSTED",
    codigo_do_provedor: Optional[str] = None,
    tipo_de_operacao: Optional[str] = None,
    pagamento: Optional[dict] = None,
    cartao: Optional[dict] = None,
    merchant: Optional[dict] = None,
    ordem: Optional[int] = None,
) -> dict:
    """
    Transaction. `amount` segue a convenção da conta (ver docstring do
    módulo) e `tipo` é DEBIT/CREDIT; quem chama decide os dois.
    """
    criado = iso(momento)
    tx: dict[str, Any] = {
        "id": id,
        "accountId": account_id,
        "date": iso(momento),
        "description": descricao,
        "descriptionRaw": descricao_crua,
        "type": tipo,
        "amount": round(amount, 2),
        "amountInAccountCurrency": None,
        "balance": round(saldo, 2) if saldo is not None else None,
        "currencyCode": "BRL",
        "category": categoria,
        "categoryId": categoria_id(categoria),
        "status": status,
        "providerCode": codigo_do_provedor,
        "creditCardMetadata": cartao,
        "operationType": tipo_de_operacao,
        "operationTypeAdditionalInfo": None,
        "providerId": None,
        "createdAt": criado,
        "updatedAt": criado,
    }
    if pagamento is not None:
        tx["paymentData"] = pagamento
    if merchant is not None:
        tx["merchant"] = merchant
    if ordem is not None:
        tx["order"] = ordem
    return tx


# ── investimentos ─────────────────────────────────────────────────────────


def investimento(
    id: str,
    item_id: str,
    *,
    type: str,
    subtype: Optional[str],
    name: str,
    valor_aplicado: float,
    bruto_atual: float,
    ir_estimado: float = 0.0,
    iof: float = 0.0,
    data_da_compra: Optional[date] = None,
    vencimento: Optional[date] = None,
    emissor: Optional[str] = None,
    cnpj_emissor: Optional[str] = None,
    taxa: Optional[float] = None,
    tipo_de_taxa: Optional[str] = None,
    taxa_anual_fixa: Optional[float] = None,
    cotas: Optional[float] = None,
    isento: Optional[bool] = None,
    referencia: Optional[date] = None,
) -> dict:
    """
    Investment. `balance` = bruto − IR − IOF (o líquido de resgate);
    `amount` = bruto; `amountOriginal` = aplicado.
    """
    liquido = round(bruto_atual - ir_estimado - iof, 2)
    quantidade = cotas if cotas is not None else 1.0
    return {
        "id": id,
        "code": None,
        "issuerCNPJ": cnpj_emissor,
        "number": None,
        "isin": None,
        "itemId": item_id,
        "type": type,
        "subtype": subtype,
        "name": name,
        "currencyCode": "BRL",
        "date": iso(referencia or date.today()),
        "value": round(bruto_atual / quantidade, 6) if quantidade else round(bruto_atual, 2),
        "quantity": quantidade,
        "taxes": round(ir_estimado, 2),
        "taxes2": round(iof, 2),
        "balance": liquido,
        "amount": round(bruto_atual, 2),
        "amountWithdrawal": liquido,
        "amountProfit": None,           # Open Finance não informa
        "amountOriginal": round(valor_aplicado, 2),
        "dueDate": iso(vencimento) if vencimento else None,
        "issuer": emissor,
        "issueDate": iso(data_da_compra) if data_da_compra else None,
        "purchaseDate": iso(data_da_compra) if data_da_compra else None,
        "rate": taxa,
        "rateType": tipo_de_taxa,
        "fixedAnnualRate": taxa_anual_fixa,
        "lastMonthRate": None,
        "annualRate": None,
        "lastTwelveMonthsRate": None,
        "status": "ACTIVE",
        "transactions": None,
        "metadata": None,
        "owner": None,
        "institution": None,            # só o conector CEI/B3 preenche
        "taxExempt": isento,
    }
