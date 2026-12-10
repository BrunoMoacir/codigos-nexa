"""
app/core/db/cards.py — persistência e leitura de dados de cartão de crédito (Pluggy).

Gravação: save_credit_cards() é chamado no sync de item (app/pluggy_sync/runner.py),
logo após save_account_balances() — mesmo payload cru de get_accounts(), mesmo
padrão append-only, mesma tolerância a falha (nunca derruba o sync de transações).

Leitura: get_cards() devolve o snapshot mais recente por conta CREDIT do usuário,
usado pela seção "Cartões" do app.
"""

from __future__ import annotations

import logging
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

from app.core.db.balances import _extract_bank_name, normalize_account_type

logger = logging.getLogger(__name__)


_COR_HEX = re.compile(r"^#?([0-9A-Fa-f]{6})$")


def cor_hex(valor) -> Optional[str]:
    """
    Cor institucional como "#RRGGBB" — ou None.

    A cor vai direto para o estilo do cartão no app: aceitar qualquer string
    deixaria um valor como `red; background: url(https://…)` virar CSS
    arbitrário (e uma imagem de fora carregada no navegador do usuário).
    Só passam seis dígitos hexadecimais, com ou sem `#` (a Pluggy manda sem).
    """
    if not isinstance(valor, str):
        return None
    m = _COR_HEX.match(valor.strip())
    return f"#{m.group(1).upper()}" if m else None


def nome_comercial(account: dict) -> Optional[str]:
    """Nome do produto do cartão (`marketingName`), aparado e limitado."""
    valor = account.get("marketingName")
    if not isinstance(valor, str):
        return None
    valor = " ".join(valor.split())[:120]
    return valor or None


def _to_float(v) -> Optional[float]:
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


@dataclass
class CardSnapshot:
    account_id: str
    bank_name: Optional[str]
    brand: Optional[str]
    level: Optional[str]
    last4: Optional[str]
    credit_limit: Optional[float]
    available_credit_limit: Optional[float]
    balance_close_date: Optional[str]
    balance_due_date: Optional[str]
    currency: str
    captured_at: datetime
    marketing_name: Optional[str] = None
    primary_color: Optional[str] = None


def save_credit_cards(user_id: str, item_id: str | None, accounts: list[dict],
                      conector: dict | None = None) -> int:
    """
    Persiste um snapshot de cartão por conta CREDIT. Retorna quantos gravou.

    `conector` é o `connector` do item (GET /items/{id}): o objeto Account não
    traz o banco, então sem ele o nome caía no `marketingName` do cartão
    ("Nubank Ultravioleta" como nome de banco) e a cor do banco se perdia.
    """
    credit_accounts = [a for a in accounts if normalize_account_type(a) == "CREDIT"]
    if not credit_accounts:
        return 0
    saved = 0
    try:
        from app.core.database import SessionLocal
        from app.core.models.credit_card import CreditCard

        conector = conector if isinstance(conector, dict) else {}
        banco_do_conector = conector.get("name") if isinstance(conector.get("name"), str) else None
        cor = cor_hex(conector.get("primaryColor"))
        now = datetime.now(timezone.utc)
        with SessionLocal() as db:
            for account in credit_accounts:
                account_id = account.get("id")
                if not account_id:
                    continue
                credit_data = account.get("creditData") or {}
                number = account.get("number") or credit_data.get("cardNumber") or ""
                last4 = str(number)[-4:] if number else None
                db.add(CreditCard(
                    id=str(uuid.uuid4()),
                    user_id=user_id,
                    item_id=item_id,
                    account_id=str(account_id),
                    bank_name=banco_do_conector or _extract_bank_name(account),
                    brand=credit_data.get("brand"),
                    level=credit_data.get("level"),
                    last4=last4,
                    credit_limit=_to_float(credit_data.get("creditLimit")),
                    available_credit_limit=_to_float(credit_data.get("availableCreditLimit")),
                    balance_close_date=credit_data.get("balanceCloseDate"),
                    balance_due_date=credit_data.get("balanceDueDate"),
                    marketing_name=nome_comercial(account),
                    primary_color=cor,
                    currency=str(account.get("currencyCode") or "BRL"),
                    captured_at=now,
                ))
                saved += 1
            db.commit()
    except Exception as exc:
        logger.warning("[cards] save user=%s item=%s: %s", user_id, item_id, exc)
        return 0
    return saved


def save_manual_card(
    user_id: str,
    bank_name: str,
    brand: Optional[str],
    level: Optional[str],
    last4: Optional[str],
    credit_limit: Optional[float],
    available_credit_limit: Optional[float],
) -> str:
    """Cartão cadastrado manualmente pelo usuário (banco não coberto pelo Open Finance).

    Reaproveita a mesma tabela dos cartões sincronizados via Pluggy — só que
    com item_id nulo e um account_id sintético, já que não existe conta Pluggy
    por trás. get_cards() lê os dois tipos igual, sem distinção na UI.
    """
    from app.core.database import SessionLocal
    from app.core.models.credit_card import CreditCard

    account_id = f"manual-{uuid.uuid4()}"
    with SessionLocal() as db:
        db.add(CreditCard(
            id=str(uuid.uuid4()),
            user_id=user_id,
            item_id=None,
            account_id=account_id,
            bank_name=bank_name,
            brand=brand,
            level=level,
            last4=last4,
            credit_limit=credit_limit,
            available_credit_limit=available_credit_limit,
            currency="BRL",
            captured_at=datetime.now(timezone.utc),
        ))
        db.commit()
    return account_id


def get_cards(user_id: str) -> list[CardSnapshot]:
    """Cartões do usuário — snapshot mais recente por conta CREDIT."""
    try:
        from sqlalchemy import text

        from app.core.database import SessionLocal

        with SessionLocal() as db:
            rows = db.execute(
                text(
                    "SELECT cc.account_id, cc.bank_name, cc.brand, cc.level, cc.last4,"
                    "       cc.credit_limit, cc.available_credit_limit,"
                    "       cc.balance_close_date, cc.balance_due_date, cc.currency, cc.captured_at,"
                    "       cc.marketing_name, cc.primary_color"
                    " FROM credit_cards cc"
                    " JOIN ("
                    "   SELECT account_id, MAX(captured_at) AS max_at"
                    "   FROM credit_cards WHERE user_id = :uid GROUP BY account_id"
                    " ) latest ON latest.account_id = cc.account_id AND latest.max_at = cc.captured_at"
                    " WHERE cc.user_id = :uid"
                    " ORDER BY cc.captured_at DESC"
                ),
                {"uid": user_id},
            ).fetchall()
        return [
            CardSnapshot(
                account_id=r[0], bank_name=r[1], brand=r[2], level=r[3], last4=r[4],
                credit_limit=r[5], available_credit_limit=r[6],
                balance_close_date=r[7], balance_due_date=r[8], currency=r[9], captured_at=r[10],
                marketing_name=r[11], primary_color=cor_hex(r[12]),
            )
            for r in rows
        ]
    except Exception as exc:
        logger.warning("[cards] get user=%s: %s", user_id, exc)
        return []


__all__ = ["CardSnapshot", "cor_hex", "nome_comercial", "save_credit_cards", "save_manual_card", "get_cards"]
