# app/main.py
import logging
import re
import time
import os
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from slowapi import Limiter, _rate_limit_exceeded_handler
from app.core.ip_cliente import ip_do_cliente
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from app.api.v1.router import router as api_router
from app.api.v1.routes.dashboard import router as dashboard_router
from app.core.borda import LimiteDeCorpo, RedirecionaParaHttps
from app.core.config import settings
from app.core.observabilidade import iniciar_observabilidade
from app.core.database import Base, engine
from app.core import audit
from fastapi.middleware.cors import CORSMiddleware

# Importa modelos para registrar no metadata (necessário para create_all)
from app.core.models.user import User  # noqa: F401
from app.core.models.transaction import Transaction  # noqa: F401
from app.goals.models import FinancialGoal  # noqa: F401
from app.health_score.models import HealthScoreHistory  # noqa: F401
from app.divider.models import ContextOverride  # noqa: F401
from app.optimizer.models_orm import OptimizationReport  # noqa: F401
from app.architect.models_orm import ArchitectSimulation, ArchitectSimulationMetrics  # noqa: F401
from app.core.models.pluggy_item import PluggyItem  # noqa: F401
from app.pluggy_sync.models_orm import PluggySyncJob  # noqa: F401
from app.billing.models_orm import BillingWebhookEvent, UserSubscription  # noqa: F401
from app.notifications.models_orm import PushDevice  # noqa: F401
from app.widget.models_orm import WidgetToken  # noqa: F401
from app.core.models.auth_token import AuthToken  # noqa: F401
from app.jobs.models_orm import IntelligenceMetric  # noqa: F401

# Configurar logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

iniciar_observabilidade()
logger.info("Starting Nexa API")
logger.info("APP_ENV: %s", os.getenv("APP_ENV", "not set"))
logger.info("DATABASE_URL configured: %s", bool(os.getenv("DATABASE_URL")))
logger.info("SECRET_KEY configured: %s", bool(os.getenv("SECRET_KEY")))
logger.info("LLM_PROVIDER: %s", os.getenv("LLM_PROVIDER", "not set"))


def _create_db_tables() -> None:
    """
    Garante que o schema mínimo existe no Postgres. Backoff exponencial.

    ATENÇÃO: `create_all` é adequado apenas para desenvolvimento e ambientes
    de teste. Em produção, use migrações Alembic (`alembic upgrade head`) para
    controlar mudanças de schema de forma incremental e rastreável.
    """
    last_err: Exception | None = None
    for attempt in range(20):
        try:
            Base.metadata.create_all(bind=engine)
            logger.info("DB schema ready (attempt %d)", attempt + 1)
            return
        except Exception as e:
            last_err = e
            wait = min(2 ** attempt, 30)
            logger.warning("DB connection attempt %d/20 failed: %s — retry in %ds", attempt + 1, e, wait)
            time.sleep(wait)
    logger.error("Failed to connect to database after 20 attempts: %s", last_err)


def _avisar_se_banco_atras_das_migracoes() -> None:
    """
    Loga em ERROR quando o banco não está no head das migrações.

    `create_all` só cria tabelas que têm modelo ORM. As que existem apenas em
    migração (user_settings, push_subscriptions, viral_share_log…) ficavam de
    fora num banco de dev montado por create_all e depois carimbado — e o
    sintoma era um 500 em GET /settings, sem nada dizendo por quê.
    """
    try:
        from pathlib import Path

        from alembic.config import Config
        from alembic.runtime.migration import MigrationContext
        from alembic.script import ScriptDirectory

        ini = Path(__file__).resolve().parents[1] / "alembic.ini"
        if not ini.exists():
            return
        cfg = Config(str(ini))
        cfg.set_main_option("script_location", str(ini.parent / "alembic"))
        heads = set(ScriptDirectory.from_config(cfg).get_heads())
        with engine.connect() as conn:
            atuais = set(MigrationContext.configure(conn).get_current_heads())
        if atuais != heads:
            logger.error(
                "Banco nas revisões %s, código no head %s. Rode `alembic upgrade head` — "
                "tabelas que só existem em migração estarão faltando.",
                sorted(atuais) or "nenhuma", sorted(heads),
            )
    except Exception as e:  # nunca impede a subida
        logger.debug("Checagem de migrações indisponível: %s", e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # ── Startup ──────────────────────────────────────────────────────
    _create_db_tables()
    _avisar_se_banco_atras_das_migracoes()

    # Jobs de sync Pluggy que ficaram sem executor (deploy/crash no meio do
    # sync) voltam a rodar aqui — senão o usuário fica olhando uma barra
    # parada até o stale de 15 min. Reexecutar é seguro (upsert por
    # transaction_id) e o teto de concorrência evita avalanche pós-deploy.
    try:
        from app.pluggy_sync.service import resume_orphan_jobs
        resume_orphan_jobs()
    except Exception as e:
        logger.warning("[PluggySync] Retomada de jobs órfãos falhou: %s", e)

    from app.core.scheduler import scheduler, register_jobs
    if settings.SCHEDULER_ENABLED:
        register_jobs()
        scheduler.start()
        logger.info("[Scheduler] Iniciado com %d jobs", len(scheduler.get_jobs()))
    else:
        logger.info("[Scheduler] Desativado (SCHEDULER_ENABLED=false)")

    yield
    # ── Shutdown ─────────────────────────────────────────────────────
    logger.info("Shutting down Nexa API — closing DB and cache connections")

    from app.core.scheduler import scheduler as _scheduler
    if _scheduler.running:
        _scheduler.shutdown(wait=False)
        logger.info("[Scheduler] Encerrado")
    try:
        engine.dispose()
        logger.info("DB connection pool closed")
    except Exception as e:
        logger.warning("Error closing DB pool: %s", e)
    try:
        from app.core.cache import get_redis
        redis_client = get_redis()
        if redis_client:
            redis_client.close()
            logger.info("Redis connection closed")
    except Exception as e:
        logger.warning("Error closing Redis: %s", e)


def _criar_limiter(storage_uri: str | None) -> Limiter:
    """
    Rate limiter global (por IP), com storage Redis para valer entre instâncias.

    `default_limits` aplica-se a TODAS as rotas sem @limiter.limit() próprio;
    rotas pesadas (forecast, agent) definem limites mais restritivos.

    Redis fora do ar NÃO pode derrubar a API. Criar o Limiter não conecta em
    nada, então um try/except em volta da criação nunca via a queda: ela
    estourava em cada request, e o SlowAPIMiddleware respondia 500 em toda
    rota limitada (`'ConnectionError' object has no attribute 'detail'`).
    Agora a queda troca o limite para memória do processo (o slowapi volta
    para o Redis sozinho quando ele se recupera) e, em último caso, o erro é
    logado e a request segue.
    """
    try:
        limiter = Limiter(
            key_func=ip_do_cliente,
            storage_uri=storage_uri,
            default_limits=["60/minute"],
            in_memory_fallback_enabled=True,
            swallow_errors=True,
        )
        logger.info("Rate limiter: Redis storage (%s), default=60/min, fallback em memória", storage_uri)
        return limiter
    except Exception:
        logger.warning("Rate limiter: in-memory storage (Redis inválido), default=60/min")
        return Limiter(key_func=ip_do_cliente, default_limits=["60/minute"])


limiter = _criar_limiter(settings.REDIS_URL)

# Swagger, ReDoc e o openapi.json entregavam o mapa completo da API — 150
# rotas, parâmetros, modelos — a quem abrisse /docs em produção.
_DOCS_LIGADOS = settings.APP_ENV != "production" or settings.API_DOCS_IN_PRODUCTION

app = FastAPI(
    title="Nexa API",
    version="0.1.0",
    lifespan=lifespan,
    docs_url="/docs" if _DOCS_LIGADOS else None,
    redoc_url="/redoc" if _DOCS_LIGADOS else None,
    openapi_url="/openapi.json" if _DOCS_LIGADOS else None,
)

# Registra o limiter e o handler de erro 429
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
# Sem o middleware, `default_limits` não vale para nada: só as rotas com
# @limiter.limit() próprio eram limitadas, e o "60/min" anunciado acima era
# letra morta. A chave é o IP do cliente lido por `ip_do_cliente`, da
# direita para a esquerda no X-Forwarded-For: o `client.host` que o uvicorn
# monta com --forwarded-allow-ips="*" é o item que o CLIENTE escreveu, e
# trocá-lo a cada requisição dava um balde novo por tentativa.
app.add_middleware(SlowAPIMiddleware)

# Teto de corpo DENTRO do CORS: o 413 precisa sair com os headers de CORS,
# senão o navegador mostra "erro de CORS" no lugar de "grande demais".
app.add_middleware(LimiteDeCorpo, max_bytes=settings.MAX_REQUEST_BODY_BYTES)

# CORS — qualquer origem permitida para suportar frontend local e no Railway
# Para restringir em produção, defina ALLOWED_ORIGINS no Railway:
#   ALLOWED_ORIGINS=https://seu-frontend.up.railway.app
_cors_origins = settings.ALLOWED_ORIGINS
if _cors_origins == ["*"] or not _cors_origins:
    _cors_origins = ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["*"],
)

# Registra as rotas da API v1
app.include_router(api_router, prefix="/api/v1")
app.include_router(dashboard_router)


# Caminhos da documentação interativa — o Swagger UI carrega JS/CSS do
# jsdelivr, então recebem um CSP relaxado (o resto da API recebe o estrito)
_DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")

_CSP_STRICT = "default-src 'none'; frame-ancestors 'none'"
_CSP_DOCS = (
    "default-src 'self'; "
    "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
    "img-src 'self' data: https://fastapi.tiangolo.com; "
    "frame-ancestors 'none'"
)

_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    """
    Security headers em toda resposta (auditoria 2026-07).

    - HSTS apenas em produção (em dev não há TLS e o header envenenaria
      o localhost do navegador por max-age).
    - CSP estrito para a API (default-src 'none' — respostas JSON não
      executam nada); relaxado só em /docs e /redoc (Swagger UI usa CDN).
    """
    response = await call_next(request)
    headers = response.headers

    headers.setdefault("X-Content-Type-Options", "nosniff")
    headers.setdefault("X-Frame-Options", "DENY")
    headers.setdefault("Referrer-Policy", "no-referrer")
    headers.setdefault("Permissions-Policy", "geolocation=(), microphone=(), camera=()")
    headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")

    is_docs = any(request.url.path.startswith(p) for p in _DOCS_PATHS)
    headers.setdefault("Content-Security-Policy", _CSP_DOCS if is_docs else _CSP_STRICT)

    if settings.APP_ENV == "production":
        headers.setdefault(
            "Strict-Transport-Security", "max-age=63072000; includeSubDomains"
        )

    return response


@app.middleware("http")
async def request_logging_middleware(request: Request, call_next):
    """
    Middleware de logging estruturado com correlation ID.

    Adiciona X-Request-ID a cada request (gerado ou propagado do cliente)
    e loga método, path, status e tempo de resposta para cada chamada.
    Requests autenticados (Bearer token presente) também geram entrada de auditoria.
    """
    # O id vem do cliente e é ecoado no header, no log e na auditoria: só
    # passa adiante se tiver cara de id (sem espaço, sem texto livre, curto).
    request_id = request.headers.get("X-Request-ID") or ""
    if not _REQUEST_ID_RE.match(request_id):
        request_id = str(uuid.uuid4())
    request.state.request_id = request_id
    start = time.monotonic()

    response = await call_next(request)

    elapsed_ms = (time.monotonic() - start) * 1000
    logger.info(
        "%s %s → %d  (%.0fms) [req=%s]",
        request.method,
        request.url.path,
        response.status_code,
        elapsed_ms,
        request_id,
    )
    response.headers["X-Request-ID"] = request_id

    # Gera entrada de auditoria para qualquer request autenticado com Bearer token.
    # O user_id aqui é opaco (não decodificamos o JWT no middleware para evitar
    # duplicação de lógica) — os eventos de auth detalhados ficam em audit.py.
    # Caminhos públicos (/health, /readiness, /version, /auth/*) são excluídos.
    path = request.url.path
    _PUBLIC_PREFIXES = ("/health", "/readiness", "/version", "/api/v1/auth/")
    is_public = any(path.startswith(p) for p in _PUBLIC_PREFIXES)
    has_token = request.headers.get("Authorization", "").startswith("Bearer ")
    if has_token and not is_public:
        ip = ip_do_cliente(request)
        audit.log_data_access(
            user_id="<token>",
            endpoint=path,
            method=request.method,
            ip=ip,
            status_code=response.status_code,
            request_id=request_id,
        )

    return response


# Registrado por ÚLTIMO para ser a camada mais externa: em produção, nada
# atende uma requisição que chegou em HTTP antes de ela ser mandada ao HTTPS.
if settings.APP_ENV == "production":
    app.add_middleware(RedirecionaParaHttps)


@app.get("/health")
@limiter.exempt
def health():
    """Liveness probe — verifica se o processo está de pé (não depende do banco)."""
    return {"status": "ok", "service": "nexa-api"}


@app.get("/readiness")
@limiter.exempt
def readiness():
    """Readiness probe — retorna 503 se o banco não estiver acessível."""
    try:
        from sqlalchemy import text
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return {"status": "ready", "database": "connected"}
    except Exception as e:
        logger.error("Readiness check failed: %s", e)
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "database": "disconnected"},
        )


@app.get("/version")
@limiter.exempt
def version():
    return {"version": "0.1.0"}