"""
Checkpoints do agente cifrados em repouso.

`chat_messages` é o que a tela mostra; os checkpoints do LangGraph são o que
o agente RELÊ — a conversa inteira, com as respostas das ferramentas (saldo,
dívidas, gastos por categoria). Cifrar só `chat_messages` deixaria a mesma
conversa em claro três tabelas ao lado.

O texto mora em três lugares, e os três são cobertos:

  * `checkpoint_blobs` e `checkpoint_writes` — passam por `serde.dumps_typed`,
    e o `EncryptedSerializer` do próprio LangGraph cifra com a cifra daqui;
  * `checkpoints.metadata` → `writes` — JSONB gravado por `_dump_metadata`,
    que NÃO passa pelo serde. Em 388 de 548 checkpoints do banco de dev, a
    última resposta do agente estava ali em claro. A subclasse troca o
    `writes` por um envelope cifrado e o devolve aberto na leitura.

Sem DATA_ENCRYPTION_KEYS (dev, testes) tudo é gravado como antes. Checkpoint
antigo, em claro, continua legível: o `EncryptedSerializer` só decifra o que
tem o sufixo de cifra no tipo, e o `writes` só é aberto se for o envelope.
"""
from __future__ import annotations

from typing import Any

from app.core import cifra

_CONTEXTO_BLOB = "langgraph.checkpoint"
_CONTEXTO_WRITES = "langgraph.metadata.writes"
_NOME = "hive-aesgcm"
_ENVELOPE = "__hive_cifrado__"


class _CifraDoChaveiro:
    """CipherProtocol do LangGraph sobre o AES-GCM de app/core/cifra.py."""

    def encrypt(self, plaintext: bytes) -> tuple[str, bytes]:
        return _NOME, cifra.cifrar_bytes(plaintext, _CONTEXTO_BLOB).encode("ascii")

    def decrypt(self, ciphername: str, ciphertext: bytes) -> bytes:
        if ciphername != _NOME:
            raise cifra.ErroDeCifra(f"cifra de checkpoint desconhecida: {ciphername}")
        return cifra.decifrar_bytes(ciphertext.decode("ascii"), _CONTEXTO_BLOB)


def _serializador():
    """O serde padrão quando não há chave; o cifrado quando há."""
    from langgraph.checkpoint.serde.encrypted import EncryptedSerializer
    from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer

    if not cifra.ativa():
        return JsonPlusSerializer()
    return EncryptedSerializer(_CifraDoChaveiro(), JsonPlusSerializer())


def criar_postgres_saver(pool):
    """`PostgresSaver(pool)` com conversas cifradas em repouso."""
    from langgraph.checkpoint.postgres import PostgresSaver

    class PostgresSaverCifrado(PostgresSaver):
        def _dump_metadata(self, metadata) -> str:
            writes = metadata.get("writes") if isinstance(metadata, dict) else None
            if writes is not None and cifra.ativa():
                dados = self.jsonplus_serde.dumps(writes)
                metadata = {
                    **metadata,
                    "writes": {_ENVELOPE: cifra.cifrar_bytes(dados, _CONTEXTO_WRITES)},
                }
            return super()._dump_metadata(metadata)

        def _load_metadata(self, metadata: dict[str, Any]):
            aberto = super()._load_metadata(metadata)
            writes = aberto.get("writes") if isinstance(aberto, dict) else None
            if isinstance(writes, dict) and set(writes) == {_ENVELOPE}:
                dados = cifra.decifrar_bytes(writes[_ENVELOPE], _CONTEXTO_WRITES)
                aberto = {**aberto, "writes": self.jsonplus_serde.loads(dados)}
            return aberto

    return PostgresSaverCifrado(pool, serde=_serializador())
