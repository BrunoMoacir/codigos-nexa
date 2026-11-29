"""
Redis fora do ar não pode derrubar a API.

O limiter global era criado dentro de um try/except que "caía para memória" —
mas criar o Limiter não conecta em nada, então a queda do Redis só aparecia
em cada request, e o SlowAPIMiddleware respondia 500 em toda rota limitada
(`'ConnectionError' object has no attribute 'detail'`), inclusive /docs.
"""

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

# porta 1: nada escuta, a conexão é recusada na hora
_REDIS_FORA = "redis://127.0.0.1:1/0"


def _app_com_limiter_do_projeto():
    from slowapi import _rate_limit_exceeded_handler

    from app.main import _criar_limiter

    limiter = _criar_limiter(_REDIS_FORA)
    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
    app.add_middleware(SlowAPIMiddleware)

    @app.get("/livre")
    def livre():
        return {"ok": True}

    @app.get("/limitada")
    @limiter.limit("2/minute")
    def limitada(request: Request):
        return {"ok": True}

    return app


def test_sem_redis_as_rotas_respondem():
    cliente = TestClient(_app_com_limiter_do_projeto())
    assert cliente.get("/livre").status_code == 200
    assert cliente.get("/livre").status_code == 200


def test_sem_redis_o_limite_continua_valendo_em_memoria():
    cliente = TestClient(_app_com_limiter_do_projeto())
    codigos = [cliente.get("/limitada").status_code for _ in range(3)]
    assert codigos == [200, 200, 429], codigos


def test_limiter_global_tem_fallback_configurado():
    from app.main import limiter

    assert limiter._in_memory_fallback_enabled is True
    assert limiter._swallow_errors is True
