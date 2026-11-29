"""
O seed das personas recria só a conversa de DEMONSTRAÇÃO.

`python3 -m demo.seed` (mesmo sem --reset) roda o seed_full, e o seed_chat
apagava TODO o histórico de chat da persona — levando junto as conversas de
quem testava o app com ela. Usa um usuário temporário para não tocar nas
personas de verdade do banco em que a suíte roda.
"""

import uuid
from types import SimpleNamespace

import pytest


@pytest.fixture
def usuario_temporario():
    from app.agent.models import ChatMessage
    from app.core.database import SessionLocal

    uid = f"teste-seed-{uuid.uuid4().hex[:10]}"
    yield uid
    with SessionLocal() as db:
        db.query(ChatMessage).filter(ChatMessage.user_id == uid).delete()
        db.commit()


def test_seed_chat_nao_apaga_conversas_reais(usuario_temporario):
    from app.agent.models import ChatMessage
    from app.core.database import SessionLocal
    from demo.seed_full import seed_chat

    uid = usuario_temporario
    with SessionLocal() as db:
        db.add(ChatMessage(user_id=uid, role="human", content="conversa real", session_id="minha-sessao"))
        db.add(ChatMessage(user_id=uid, role="human", content="demo antiga", session_id=f"demo-{uid}"))
        db.commit()

    seed_chat(SimpleNamespace(user_id=uid))

    with SessionLocal() as db:
        restantes = {
            (m.session_id, m.content)
            for m in db.query(ChatMessage).filter(ChatMessage.user_id == uid)
        }
    assert ("minha-sessao", "conversa real") in restantes
    assert ("demo-" + uid, "demo antiga") not in restantes
