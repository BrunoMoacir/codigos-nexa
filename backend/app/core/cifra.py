"""
Criptografia de campos sensíveis em repouso — AES-256-GCM com chaveiro.

O que é cifrado, e por quê só isso:

  * `users.phone` — dado pessoal que nunca é buscado por valor;
  * `chat_messages.content` e as conversas nos checkpoints do agente
    (app/agent/checkpoint_cifrado.py) — o texto mais sensível do produto: a
    pessoa conta a vida financeira dela ao agente.

As descrições de TRANSAÇÃO ficam em claro de propósito: toda a camada de
detecção (custos, defesa do consumidor, FSS) as varre com regex e LIKE no
banco, e cifrá-las desligaria o produto. Ver docs/SEGURANCA.md §11.

Formato de um valor cifrado (texto, cabe em coluna de texto):

    enc:v1:<id da chave>:<base64url(nonce de 12 bytes || cifrado || tag)>

  * GCM autentica: um byte trocado no banco vira erro, não texto errado;
  * o "contexto" (ex.: "users.phone") entra como dado associado (AAD): o
    cifrado de uma coluna não decifra se for copiado para outra;
  * valor SEM o prefixo é lido como está — dado gravado antes da chave
    existir continua legível, e o script `scripts/cifrar_dados_existentes.py`
    cifra o legado aos poucos.

Chaves em `DATA_ENCRYPTION_KEYS` ("k2:base64,k1:base64"): a PRIMEIRA cifra,
todas decifram. Rotação = pôr a nova na frente, rodar o script de
recifragem, tirar a antiga.
"""
from __future__ import annotations

import base64
import binascii
import logging
import os
from functools import lru_cache
from typing import Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy.types import Text, TypeDecorator

logger = logging.getLogger(__name__)

PREFIXO = "enc:v1:"
_NONCE = 12


class ErroDeCifra(Exception):
    """Chave ausente, desconhecida ou valor adulterado."""


@lru_cache(maxsize=4)
def _chaveiro(bruto: str) -> tuple[Optional[str], dict[str, bytes]]:
    chaves: dict[str, bytes] = {}
    ativa: Optional[str] = None
    for item in (p.strip() for p in (bruto or "").split(",")):
        if not item:
            continue
        kid, sep, b64 = item.partition(":")
        kid = kid.strip()
        if not sep or not kid or ":" in kid:
            raise ErroDeCifra("DATA_ENCRYPTION_KEYS: use o formato id:base64[,id2:base64]")
        try:
            chave = base64.b64decode(b64.strip(), validate=True)
        except (binascii.Error, ValueError) as e:
            raise ErroDeCifra(f"DATA_ENCRYPTION_KEYS: chave '{kid}' não é base64") from e
        if len(chave) != 32:
            raise ErroDeCifra(f"DATA_ENCRYPTION_KEYS: chave '{kid}' precisa de 32 bytes (AES-256)")
        if kid in chaves:
            raise ErroDeCifra(f"DATA_ENCRYPTION_KEYS: id de chave repetido '{kid}'")
        chaves[kid] = chave
        ativa = ativa or kid
    return ativa, chaves


def _config() -> tuple[Optional[str], dict[str, bytes]]:
    from app.core.config import settings

    return _chaveiro(getattr(settings, "DATA_ENCRYPTION_KEYS", "") or "")


def ativa() -> bool:
    """Há chave configurada (e portanto o que é gravado sai cifrado)?"""
    return _config()[0] is not None


def esta_cifrado(valor: object) -> bool:
    return isinstance(valor, str) and valor.startswith(PREFIXO)


def cifrar_bytes(dados: bytes, contexto: str) -> str:
    kid, chaves = _config()
    if kid is None:
        raise ErroDeCifra("Sem DATA_ENCRYPTION_KEYS: nada pode ser cifrado")
    nonce = os.urandom(_NONCE)
    corpo = AESGCM(chaves[kid]).encrypt(nonce, dados, contexto.encode())
    return f"{PREFIXO}{kid}:" + base64.urlsafe_b64encode(nonce + corpo).decode().rstrip("=")


def decifrar_bytes(valor: str, contexto: str) -> bytes:
    if not esta_cifrado(valor):
        raise ErroDeCifra("valor não está cifrado")
    kid, sep, b64 = valor[len(PREFIXO):].partition(":")
    _, chaves = _config()
    chave = chaves.get(kid)
    if not sep or chave is None:
        raise ErroDeCifra(
            f"Valor cifrado com a chave '{kid}', que não está em DATA_ENCRYPTION_KEYS"
        )
    try:
        bruto = base64.urlsafe_b64decode(b64 + "=" * (-len(b64) % 4))
        return AESGCM(chave).decrypt(bruto[:_NONCE], bruto[_NONCE:], contexto.encode())
    except Exception as e:  # InvalidTag, base64 inválido, tamanho errado
        raise ErroDeCifra(f"Valor cifrado inválido ou adulterado ({contexto})") from e


def cifrar(texto: Optional[str], contexto: str) -> Optional[str]:
    """Cifra se houver chave; sem chave (dev/testes), devolve o texto."""
    if texto is None or esta_cifrado(texto):
        return texto
    if not ativa():
        return texto
    return cifrar_bytes(texto.encode("utf-8"), contexto)


def decifrar(valor: Optional[str], contexto: str) -> Optional[str]:
    """Decifra o que tem o prefixo; o resto (legado em claro) volta como está."""
    if not esta_cifrado(valor):
        return valor
    return decifrar_bytes(valor, contexto).decode("utf-8")


class TextoCifrado(TypeDecorator):
    """
    Coluna de texto cifrada de forma transparente para o ORM.

    Só vale para leitura/escrita PELO ORM. SQL cru (`text(...)`) vê o valor
    cifrado — quem lê esta coluna por SQL cru precisa chamar `decifrar`
    (o export LGPD faz isso por `COLUNAS_CIFRADAS`). Não dá para filtrar
    por igualdade: o nonce aleatório muda o cifrado a cada gravação.
    """

    impl = Text
    cache_ok = True

    def __init__(self, contexto: str, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.contexto = contexto

    def process_bind_param(self, value, dialect):
        return cifrar(value, self.contexto)

    def process_result_value(self, value, dialect):
        return decifrar(value, self.contexto)


# (tabela, coluna) → contexto. Fonte única para o export LGPD e para o script
# que cifra o legado. Coluna nova cifrada entra aqui.
COLUNAS_CIFRADAS: dict[tuple[str, str], str] = {
    ("users", "phone"): "users.phone",
    ("chat_messages", "content"): "chat_messages.content",
}
