"""
Catraca: SQL do app não é montado com dado de fora.

Valor vai sempre como parâmetro (`:uid`, `?`). Interpolar no texto do SQL
(f-string, `+`, `%`, `.format`) só é aceito para o que não vem do usuário —
nome de tabela do catálogo, lista de placeholders gerada, constante do
módulo — e cada caso aprovado fica em PERMITIDOS com o porquê.

Uma interpolação nova reprova esta suíte até alguém a ler e decidir: ou vira
parâmetro, ou entra na lista com justificativa. A chave é o trecho
interpolado (não a linha), para a lista não quebrar a cada edição do arquivo.
"""

from __future__ import annotations

import ast
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
PASTAS = ("app", "demo")

_EXECUTORES = {"execute", "exec_driver_sql", "executemany", "executescript"}

# (arquivo, trecho interpolado) → por que é seguro
PERMITIDOS: dict[tuple[str, str], str] = {
    ("app/defense/services/tied_sale_detector.py", "', '.join(repr(k) for k in _TIED_FEE_TYPES)"):
        "tupla constante do módulo, sem entrada do usuário",
    ("app/forecast/router_alerts.py", "marcadores"):
        "só '?' repetidos; os valores vão como parâmetros",
    ("app/goals/tracker.py", "columns"):
        "chaves de um dict literal do próprio método",
    ("app/goals/tracker.py", "placeholders"):
        "':chave' das mesmas chaves fixas; os valores vão como parâmetros",
    ("app/notifications/state_store.py", "placeholders"):
        "só '?' repetidos; os valores vão como parâmetros",
    ("app/privacy/service.py", "table"):
        "nome vindo do inspetor do banco (inventario_de_dados), não do pedido",
    ("app/privacy/service.py", "key_col"):
        "coluna vinda do inspetor do banco (inventario_de_dados)",
    ("app/seasonality/profile_probe.py", "_like_clause('description', _DAS_SQL_PREFILTER)"):
        "padrões LIKE constantes do módulo",
    ("app/seasonality/profile_probe.py", "_like_clause('description', _SALARY_LIKE_PATTERNS)"):
        "padrões LIKE constantes do módulo",
    ("app/seasonality/profile_probe.py", "_like_clause('description', _IPVA_IPTU_PATTERNS)"):
        "padrões LIKE constantes do módulo",
}


def _eh_sql(func: ast.expr) -> bool:
    if isinstance(func, ast.Name):
        return func.id == "text"
    if isinstance(func, ast.Attribute):
        if func.attr == "text":  # sa.text / sqlalchemy.text; ddgs.text não é SQL
            return isinstance(func.value, ast.Name) and func.value.id in {"sa", "sqlalchemy"}
        return func.attr in _EXECUTORES
    return False


def _interpolados(no: ast.expr, fonte: str) -> list[str]:
    """Trechos de código que entram no texto do SQL. Vazio = string fixa."""
    if isinstance(no, ast.Constant):
        return []
    if isinstance(no, ast.JoinedStr):
        return [ast.get_source_segment(fonte, v.value) or "?" for v in no.values
                if isinstance(v, ast.FormattedValue)]
    if isinstance(no, ast.BinOp) and isinstance(no.op, ast.Add):
        return _operando(no.left, fonte) + _operando(no.right, fonte)
    if isinstance(no, ast.BinOp) and isinstance(no.op, ast.Mod):
        return [f"% {ast.get_source_segment(fonte, no.right)}"]
    if isinstance(no, ast.Call) and isinstance(no.func, ast.Attribute) and no.func.attr == "format":
        return [f".format({ast.get_source_segment(fonte, a)})" for a in [*no.args, *(k.value for k in no.keywords)]]
    return []


def _operando(no: ast.expr, fonte: str) -> list[str]:
    """Lado de um `+`: string fixa não conta; qualquer outra coisa entra no SQL."""
    if isinstance(no, (ast.Constant, ast.JoinedStr, ast.BinOp)) or (
        isinstance(no, ast.Call) and isinstance(no.func, ast.Attribute) and no.func.attr == "format"
    ):
        return _interpolados(no, fonte)
    return [ast.get_source_segment(fonte, no) or "?"]


def _montagens_dinamicas(fn: ast.AST, fonte: str) -> dict[str, list[str]]:
    """Variáveis da função que recebem string montada: `q = f"..."`, `q += x`."""
    achados: dict[str, list[str]] = {}
    for n in ast.walk(fn):
        if isinstance(n, ast.Assign):
            pedacos = _interpolados(n.value, fonte)
            for alvo in n.targets:
                if pedacos and isinstance(alvo, ast.Name):
                    achados.setdefault(alvo.id, []).extend(pedacos)
        elif isinstance(n, ast.AugAssign) and isinstance(n.op, ast.Add) and isinstance(n.target, ast.Name):
            pedacos = _interpolados(n.value, fonte) if not isinstance(n.value, ast.Name) else [n.value.id]
            if pedacos:
                achados.setdefault(n.target.id, []).extend(pedacos)
    return achados


def varrer(fonte: str) -> list[tuple[int, str]]:
    """(linha, trecho interpolado) de cada SQL dinâmico na fonte."""
    arvore = ast.parse(fonte)
    achados: set[tuple[int, str]] = set()
    escopos = [arvore] + [n for n in ast.walk(arvore) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    for escopo in escopos:
        variaveis = _montagens_dinamicas(escopo, fonte)
        for n in ast.walk(escopo):
            if not (isinstance(n, ast.Call) and _eh_sql(n.func) and n.args):
                continue
            arg = n.args[0]
            if isinstance(arg, ast.Name) and arg.id in variaveis:
                achados.update((n.lineno, p) for p in variaveis[arg.id])
            else:
                achados.update((n.lineno, p) for p in _interpolados(arg, fonte))
    return sorted(achados)


def _arquivos():
    for pasta in PASTAS:
        yield from sorted((RAIZ / pasta).rglob("*.py"))


def test_nenhum_sql_interpola_dado_sem_justificativa():
    novos, vistos = [], set()
    for arq in _arquivos():
        rel = arq.relative_to(RAIZ).as_posix()
        for linha, trecho in varrer(arq.read_text(encoding="utf-8")):
            if (rel, trecho) in PERMITIDOS:
                vistos.add((rel, trecho))
            else:
                novos.append(f"{rel}:{linha} interpola {trecho!r}")
    assert not novos, (
        "SQL montado com interpolação. Passe o valor como parâmetro (:nome / ?) "
        "ou, se for nome fixo do código, acrescente em PERMITIDOS com o porquê:\n  "
        + "\n  ".join(novos)
    )
    obsoletos = set(PERMITIDOS) - vistos
    assert not obsoletos, f"Entradas de PERMITIDOS que não existem mais (remova): {sorted(obsoletos)}"


class TestDetector:
    """O detector em si: se ele parar de ver, a catraca vira enfeite."""

    def test_ve_fstring_no_text(self):
        assert varrer('db.execute(text(f"SELECT * FROM t WHERE nome = \'{nome}\'"))') == [(1, "nome")]

    def test_ve_concatenacao_e_format_e_porcentagem(self):
        fonte = (
            'cur.execute("SELECT * FROM t WHERE id = " + uid)\n'
            'cur.execute("SELECT * FROM t WHERE id = {}".format(uid))\n'
            'cur.execute("SELECT * FROM t WHERE id = %s" % uid)\n'
        )
        assert [t for _, t in varrer(fonte)] == ["uid", ".format(uid)", "% uid"]

    def test_ve_fstrings_concatenadas(self):
        fonte = 'db.execute(text("SELECT * FROM t" + f" WHERE a = {a}" + " AND b = " + b))'
        assert sorted(t for _, t in varrer(fonte)) == ["a", "b"]

    def test_ve_sql_montado_numa_variavel(self):
        fonte = (
            "def f(db, termo):\n"
            "    q = 'SELECT * FROM t WHERE 1=1'\n"
            "    q += f\" AND nome LIKE '{termo}'\"\n"
            "    return db.execute(text(q))\n"
        )
        assert [t for _, t in varrer(fonte)] == ["termo"]

    def test_parametro_nao_e_achado(self):
        assert varrer('db.execute(text("SELECT * FROM t WHERE id = :id"), {"id": uid})') == []

    def test_busca_web_nao_e_sql(self):
        assert varrer('ddgs.text(query + " cartão")') == []
