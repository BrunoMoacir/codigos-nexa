#!/usr/bin/env python3
"""
Varredura de segredos no repositório — roda no CI e reprova o build.

Contexto: o repositório é PÚBLICO e o histórico já tem chaves reais da
OpenAI, da Anthropic e da Pluggy (docs/SEGURANCA.md §8). O .gitignore impede
o `.env`, mas não impede a chave colada num README, num teste ou num script
— que é como várias delas entraram.

Só padrões de ALTA confiança (formato de chave real, com o comprimento
real): um falso positivo a cada PR ensina a ignorar o job. Placeholders como
`sk-ant-api03-...` ou `sk_live_x` não casam.

Uso:
    python3 backend/scripts/varrer_segredos.py              # arquivos versionados (CI)
    python3 backend/scripts/varrer_segredos.py --historico  # todo o histórico do git

Saída: arquivo:linha e o NOME do padrão — nunca o valor.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

PADROES: dict[str, re.Pattern[str]] = {
    "Anthropic API key": re.compile(r"sk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{40,}"),
    "OpenAI API key": re.compile(r"sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}|\bsk-[A-Za-z0-9]{48}\b"),
    "Stripe secret/restricted key": re.compile(r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{24,}"),
    "Stripe webhook secret": re.compile(r"\bwhsec_[A-Za-z0-9]{32,}"),
    "AWS access key": re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    "Chave privada (PEM)": re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----"),
    "Google API key": re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"),
    "GitHub token": re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{60,}"),
    "Slack token": re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{20,}"),
    "SendGrid API key": re.compile(r"\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b"),
    "Sentry DSN com segredo": re.compile(r"https://[0-9a-f]{32}:[0-9a-f]{32}@[\w.-]*sentry\.io"),
    # URL de banco com senha apontando para host GERENCIADO (os de exemplo
    # usam localhost/postgres/db e não casam)
    "URL de banco gerenciado com senha": re.compile(
        r"postgres(?:ql)?(?:\+\w+)?://[^:\s/@]+:[^@\s]{6,}@[\w.-]*"
        r"(?:rlwy\.net|railway\.app|railway\.internal|amazonaws\.com|supabase\.co|neon\.tech|render\.com)"
    ),
}

# Arquivos .env versionados que podem existir (modelos, sem valor real)
_ENV_PERMITIDOS = {
    ".env.example", ".env.railway.example", "backend/.env.example",
    "frontend-react/.env.example", "frontend-react/.env.mobile.example",
    "frontend-react/.env.development",
}
_ENV_RE = re.compile(r"(^|/)\.env(\.|$)")

# Binários e artefatos: não são texto e não são escritos à mão
_PULAR_SUFIXOS = (
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz",
    ".duckdb", ".sqlite", ".db", ".parquet", ".woff", ".woff2", ".ttf", ".jar",
    ".keystore", ".lock",
)


def _git(*args: str) -> str:
    return subprocess.run(
        ["git", *args], check=True, capture_output=True, text=True, errors="replace"
    ).stdout


def varrer_texto(texto: str) -> list[tuple[int, str]]:
    achados = []
    for n, linha in enumerate(texto.splitlines(), 1):
        for nome, padrao in PADROES.items():
            if padrao.search(linha):
                achados.append((n, nome))
    return achados


def varrer_arquivos_versionados(raiz: Path) -> list[str]:
    problemas: list[str] = []
    for caminho in _git("ls-files").splitlines():
        if _ENV_RE.search(caminho) and caminho not in _ENV_PERMITIDOS:
            problemas.append(f"{caminho}: arquivo .env versionado (deveria estar só no .gitignore)")
        if caminho.endswith(_PULAR_SUFIXOS) or caminho == "backend/scripts/varrer_segredos.py":
            continue
        arquivo = raiz / caminho
        try:
            texto = arquivo.read_text(errors="replace")
        except (OSError, UnicodeError):
            continue
        for n, nome in varrer_texto(texto):
            problemas.append(f"{caminho}:{n}: {nome}")
    return problemas


def varrer_historico() -> list[str]:
    problemas: set[str] = set()
    commit = "?"
    arquivo = "?"
    for linha in _git("log", "--all", "-p", "--no-color", "--format=commit %h").splitlines():
        if linha.startswith("commit "):
            commit = linha.split()[1]
        elif linha.startswith("+++ b/"):
            arquivo = linha[6:]
        elif linha.startswith("+") and not linha.startswith("+++"):
            for nome, padrao in PADROES.items():
                if padrao.search(linha):
                    problemas.add(f"{commit} {arquivo}: {nome}")
    return sorted(problemas)


def main(argv: list[str]) -> int:
    raiz = Path(_git("rev-parse", "--show-toplevel").strip())
    if "--historico" in argv:
        problemas = varrer_historico()
        onde = "no HISTÓRICO do git"
        formato = " (commit arquivo: tipo)"
    else:
        problemas = varrer_arquivos_versionados(raiz)
        onde = "em arquivos versionados"
        formato = ""
    if problemas:
        print(f"{len(problemas)} achado(s) de segredo {onde}{formato}:")
        for p in problemas:
            print(f"  {p}")
        print(
            "\nRemova o valor do arquivo E revogue a chave no provedor: o que chegou "
            "a um commit público deve ser tratado como vazado (docs/SEGURANCA.md §8)."
        )
        return 1
    print(f"Nenhum segredo encontrado {onde}.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
