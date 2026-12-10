"""
Criptografia de campos em repouso (app/core/cifra.py) e dos checkpoints do
agente (app/agent/checkpoint_cifrado.py).
"""
from __future__ import annotations

import base64
import json
import os
import uuid

import pytest
from sqlalchemy import text

from app.core import cifra
from app.core.config import settings


def _chave() -> str:
    return base64.b64encode(os.urandom(32)).decode()


@pytest.fixture
def com_chave(monkeypatch):
    chaves = f"k1:{_chave()}"
    monkeypatch.setattr(settings, "DATA_ENCRYPTION_KEYS", chaves)
    return chaves


class TestCifra:

    def test_ida_e_volta(self, com_chave):
        c = cifra.cifrar("+55 11 99999-0000", "users.phone")
        assert c.startswith("enc:v1:k1:") and "99999" not in c
        assert cifra.decifrar(c, "users.phone") == "+55 11 99999-0000"

    def test_mesmo_texto_cifra_diferente_a_cada_vez(self, com_chave):
        """Nonce aleatório: o cifrado não revela que dois valores são iguais."""
        assert cifra.cifrar("igual", "x") != cifra.cifrar("igual", "x")

    def test_cifrado_de_uma_coluna_nao_abre_em_outra(self, com_chave):
        c = cifra.cifrar("segredo", "users.phone")
        with pytest.raises(cifra.ErroDeCifra):
            cifra.decifrar(c, "chat_messages.content")

    def test_adulteracao_vira_erro_e_nao_texto_errado(self, com_chave):
        c = cifra.cifrar("valor", "ctx")
        corpo = c.rsplit(":", 1)[1]
        trocado = corpo[:-2] + ("A" if corpo[-2] != "A" else "B") + corpo[-1]
        with pytest.raises(cifra.ErroDeCifra):
            cifra.decifrar(c.rsplit(":", 1)[0] + ":" + trocado, "ctx")

    def test_legado_em_claro_continua_legivel(self, com_chave):
        assert cifra.decifrar("11999990000", "users.phone") == "11999990000"
        assert cifra.decifrar(None, "users.phone") is None

    def test_sem_chave_grava_em_claro_e_nao_finge_cifrar(self, monkeypatch):
        monkeypatch.setattr(settings, "DATA_ENCRYPTION_KEYS", "")
        assert cifra.ativa() is False
        assert cifra.cifrar("texto", "ctx") == "texto"

    def test_valor_cifrado_sem_a_chave_falha_alto(self, monkeypatch, com_chave):
        c = cifra.cifrar("texto", "ctx")
        monkeypatch.setattr(settings, "DATA_ENCRYPTION_KEYS", f"k9:{_chave()}")
        with pytest.raises(cifra.ErroDeCifra, match="k1"):
            cifra.decifrar(c, "ctx")

    def test_rotacao_nova_chave_cifra_antiga_continua_abrindo(self, monkeypatch, com_chave):
        antigo = cifra.cifrar("texto", "ctx")
        monkeypatch.setattr(settings, "DATA_ENCRYPTION_KEYS", f"k2:{_chave()},{com_chave}")
        assert cifra.decifrar(antigo, "ctx") == "texto"
        assert cifra.cifrar("texto", "ctx").startswith("enc:v1:k2:")

    @pytest.mark.parametrize("ruim", [
        "semdoispontos", "k1:nao-e-base64!!", f"k1:{base64.b64encode(b'curta').decode()}",
    ])
    def test_configuracao_invalida_e_recusada(self, monkeypatch, ruim):
        monkeypatch.setattr(settings, "DATA_ENCRYPTION_KEYS", ruim)
        with pytest.raises(cifra.ErroDeCifra):
            cifra.ativa()

    def test_producao_exige_a_chave(self):
        from app.core.config import Settings

        with pytest.raises(ValueError, match="DATA_ENCRYPTION_KEYS"):
            Settings(
                APP_ENV="production", SECRET_KEY="x" * 64,
                ALLOWED_ORIGINS=["https://app.exemplo.com"],
                FRONTEND_BASE_URL="https://app.exemplo.com",
                DATA_ENCRYPTION_KEYS="",
            )


# ── no banco ──────────────────────────────────────────────────────────────

def _postgres():
    from app.core.database import engine

    if engine.dialect.name != "postgresql":
        pytest.skip("precisa de Postgres")
    try:
        with engine.connect() as c:
            c.execute(text("SELECT 1"))
    except Exception:
        pytest.skip("Postgres indisponível")
    return engine


class TestNoBanco:

    def test_chat_vai_cifrado_para_o_banco_e_volta_aberto_pelo_orm(self, com_chave):
        _postgres()
        from app.agent.models import ChatMessage
        from app.core.database import SessionLocal

        uid = f"cifra-{uuid.uuid4().hex[:10]}"
        try:
            with SessionLocal() as db:
                db.add(ChatMessage(user_id=uid, role="human", content="minha dívida no cartão é 8 mil"))
                db.commit()
            with SessionLocal() as db:
                cru = db.execute(text("SELECT content FROM chat_messages WHERE user_id = :u"), {"u": uid}).scalar()
                assert cru.startswith("enc:v1:") and "dívida" not in cru
                lido = db.query(ChatMessage).filter(ChatMessage.user_id == uid).one()
                assert lido.content == "minha dívida no cartão é 8 mil"
        finally:
            with SessionLocal() as db:
                db.execute(text("DELETE FROM chat_messages WHERE user_id = :u"), {"u": uid})
                db.commit()

    def test_telefone_cifrado_cabe_na_coluna(self, com_chave):
        """A coluna era VARCHAR(20); o cifrado tem ~70 caracteres."""
        _postgres()
        from app.core.database import SessionLocal
        from app.core.models.user import User

        uid = str(uuid.uuid4())
        try:
            with SessionLocal() as db:
                db.add(User(user_id=uid, email=f"{uid}@cifra.test", hashed_password="x", phone="5511999990000"))
                db.commit()
            with SessionLocal() as db:
                cru = db.execute(text("SELECT phone FROM users WHERE user_id = :u"), {"u": uid}).scalar()
                assert cru.startswith("enc:v1:")
                assert db.get(User, uid).phone == "5511999990000"
        finally:
            with SessionLocal() as db:
                db.execute(text("DELETE FROM users WHERE user_id = :u"), {"u": uid})
                db.commit()

    def test_export_lgpd_entrega_o_dado_legivel(self, com_chave):
        _postgres()
        from app.core.database import SessionLocal
        from app.core.models.user import User
        from app.privacy.service import export_user_data

        uid = str(uuid.uuid4())
        try:
            with SessionLocal() as db:
                db.add(User(user_id=uid, email=f"{uid}@cifra.test", hashed_password="x", phone="5511988887777"))
                db.commit()
            dados = export_user_data(uid)
            assert dados["data"]["users"][0]["phone"] == "5511988887777"
        finally:
            with SessionLocal() as db:
                db.execute(text("DELETE FROM users WHERE user_id = :u"), {"u": uid})
                db.commit()


# ── checkpoints do agente ─────────────────────────────────────────────────

class TestCheckpointCifrado:

    @pytest.fixture
    def saver(self, com_chave):
        from app.agent.checkpoint_cifrado import criar_postgres_saver

        return criar_postgres_saver(None)  # sem conexão: só a serialização

    def test_blob_e_cifrado_e_volta(self, saver):
        from langchain_core.messages import HumanMessage

        msgs = [HumanMessage(content="devo 8 mil no rotativo")]
        tipo, dados = saver.serde.dumps_typed(msgs)
        assert tipo.endswith("+hive-aesgcm") and b"rotativo" not in dados
        assert saver.serde.loads_typed((tipo, dados))[0].content == "devo 8 mil no rotativo"

    def test_blob_antigo_em_claro_continua_legivel(self, saver):
        from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer

        legado = JsonPlusSerializer().dumps_typed({"a": 1})
        assert saver.serde.loads_typed(legado) == {"a": 1}

    def test_metadata_writes_sai_cifrado_e_volta(self, saver):
        from langchain_core.messages import AIMessage

        metadata = {"step": 3, "source": "loop",
                    "writes": {"agent": {"messages": [AIMessage(content="seu saldo é R$ 1.234")]}}}
        gravado = saver._dump_metadata(metadata)
        assert "1.234" not in gravado and "saldo" not in gravado
        lido = saver._load_metadata(json.loads(gravado))
        assert lido["step"] == 3
        assert lido["writes"]["agent"]["messages"][0].content == "seu saldo é R$ 1.234"

    def test_metadata_antigo_em_claro_continua_legivel(self, saver):
        antigo = {"step": 1, "writes": {"agent": {"x": "texto"}}}
        assert saver._load_metadata(antigo)["writes"] == {"agent": {"x": "texto"}}

    def test_sem_chave_o_checkpoint_e_gravado_como_antes(self, monkeypatch):
        from app.agent.checkpoint_cifrado import criar_postgres_saver

        monkeypatch.setattr(settings, "DATA_ENCRYPTION_KEYS", "")
        saver = criar_postgres_saver(None)
        tipo, _ = saver.serde.dumps_typed({"a": 1})
        assert "+" not in tipo
        assert "texto" in saver._dump_metadata({"writes": {"x": "texto"}})
