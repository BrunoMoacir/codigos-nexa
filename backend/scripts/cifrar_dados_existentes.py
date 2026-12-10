#!/usr/bin/env python3
"""
Cifra o que foi gravado em claro antes de DATA_ENCRYPTION_KEYS existir.

    python3 scripts/cifrar_dados_existentes.py            # SIMULA: só conta
    python3 scripts/cifrar_dados_existentes.py --aplicar  # grava

Idempotente: o que já está cifrado é pulado, então dá para rodar de novo
(depois de uma queda, ou a cada deploy) sem efeito colateral. Lotes de 500
linhas, um commit por lote.

Cobre:
  * colunas de app/core/cifra.py::COLUNAS_CIFRADAS (telefone, chat);
  * checkpoints do agente: `checkpoint_blobs.blob` e `checkpoint_writes.blob`
    (o blob gravado É o que o EncryptedSerializer cifraria: cifra os bytes e
    acrescenta `+hive-aesgcm` ao tipo) e `checkpoints.metadata->'writes'`
    (vira o envelope de app/agent/checkpoint_cifrado.py).

ANTES de --aplicar: a chave precisa estar guardada FORA do servidor. Dado
cifrado com chave perdida não volta.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import text  # noqa: E402

from app.agent import checkpoint_cifrado as cc  # noqa: E402
from app.core import cifra  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402

_LOTE = 500
_CHAVE_PRIMARIA = {"users": "user_id", "chat_messages": "id"}


def _colunas(db, aplicar: bool) -> dict[str, int]:
    feitos: dict[str, int] = {}
    for (tabela, coluna), contexto in cifra.COLUNAS_CIFRADAS.items():
        pk = _CHAVE_PRIMARIA[tabela]
        total = 0
        while True:
            linhas = db.execute(text(
                f"SELECT {pk}, {coluna} FROM {tabela} "  # noqa: S608 — nomes fixos acima
                f"WHERE {coluna} IS NOT NULL AND {coluna} NOT LIKE 'enc:v1:%' "
                f"ORDER BY {pk} LIMIT :n"
            ), {"n": _LOTE}).all()
            if not linhas:
                break
            if not aplicar:
                total += db.execute(text(
                    f"SELECT count(*) FROM {tabela} "  # noqa: S608
                    f"WHERE {coluna} IS NOT NULL AND {coluna} NOT LIKE 'enc:v1:%'"
                )).scalar()
                break
            for chave, valor in linhas:
                db.execute(
                    text(f"UPDATE {tabela} SET {coluna} = :v WHERE {pk} = :k"),  # noqa: S608
                    {"v": cifra.cifrar(valor, contexto), "k": chave},
                )
            db.commit()
            total += len(linhas)
        feitos[f"{tabela}.{coluna}"] = total
    return feitos


def _blobs(db, tabela: str, chaves: str, aplicar: bool) -> int:
    """checkpoint_blobs / checkpoint_writes: cifra os bytes, marca o tipo."""
    filtro = "type IS NOT NULL AND type <> 'empty' AND position('+' in type) = 0 AND blob IS NOT NULL"
    if not aplicar:
        return db.execute(text(f"SELECT count(*) FROM {tabela} WHERE {filtro}")).scalar()  # noqa: S608
    cifrador = cc._CifraDoChaveiro()
    total = 0
    while True:
        linhas = db.execute(text(
            f"SELECT {chaves}, type, blob FROM {tabela} WHERE {filtro} LIMIT :n"  # noqa: S608
        ), {"n": _LOTE}).mappings().all()
        if not linhas:
            return total
        for linha in linhas:
            nome, cifrado = cifrador.encrypt(bytes(linha["blob"]))
            onde = " AND ".join(f"{c} = :{c}" for c in chaves.split(", "))
            db.execute(
                text(f"UPDATE {tabela} SET type = :t, blob = :b WHERE {onde}"),  # noqa: S608
                {**{c: linha[c] for c in chaves.split(", ")}, "t": f"{linha['type']}+{nome}", "b": cifrado},
            )
        db.commit()
        total += len(linhas)


def _metadata(db, aplicar: bool) -> int:
    filtro = (
        "metadata ? 'writes' AND jsonb_typeof(metadata->'writes') = 'object' "
        f"AND NOT (metadata->'writes' ? '{cc._ENVELOPE}')"
    )
    if not aplicar:
        return db.execute(text(f"SELECT count(*) FROM checkpoints WHERE {filtro}")).scalar()  # noqa: S608
    total = 0
    while True:
        linhas = db.execute(text(
            "SELECT thread_id, checkpoint_ns, checkpoint_id, metadata->'writes' AS w "
            f"FROM checkpoints WHERE {filtro} LIMIT :n"  # noqa: S608
        ), {"n": _LOTE}).mappings().all()
        if not linhas:
            return total
        for linha in linhas:
            dados = json.dumps(linha["w"]).encode()
            envelope = {cc._ENVELOPE: cifra.cifrar_bytes(dados, cc._CONTEXTO_WRITES)}
            db.execute(text(
                "UPDATE checkpoints SET metadata = jsonb_set(metadata, '{writes}', CAST(:e AS jsonb)) "
                "WHERE thread_id = :t AND checkpoint_ns = :ns AND checkpoint_id = :id"
            ), {"e": json.dumps(envelope), "t": linha["thread_id"], "ns": linha["checkpoint_ns"],
                "id": linha["checkpoint_id"]})
        db.commit()
        total += len(linhas)


def _tabela_existe(db, nome: str) -> bool:
    return bool(db.execute(text("SELECT to_regclass(:n)"), {"n": nome}).scalar())


def main(argv: list[str]) -> int:
    aplicar = "--aplicar" in argv
    if not cifra.ativa():
        print("DATA_ENCRYPTION_KEYS não está configurada: nada a fazer.")
        return 1
    with SessionLocal() as db:
        resultado = _colunas(db, aplicar)
        if _tabela_existe(db, "checkpoint_blobs"):
            resultado["checkpoint_blobs"] = _blobs(
                db, "checkpoint_blobs", "thread_id, checkpoint_ns, channel, version", aplicar
            )
        if _tabela_existe(db, "checkpoint_writes"):
            resultado["checkpoint_writes"] = _blobs(
                db, "checkpoint_writes", "thread_id, checkpoint_ns, checkpoint_id, task_id, idx", aplicar
            )
        if _tabela_existe(db, "checkpoints"):
            resultado["checkpoints.metadata.writes"] = _metadata(db, aplicar)
    verbo = "cifrados" if aplicar else "A CIFRAR (simulação — rode com --aplicar)"
    for alvo, n in resultado.items():
        print(f"  {alvo}: {n} {verbo}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
