import asyncio
import logging
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, Field, field_validator
from slowapi import Limiter
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core import audit
from app.core.antibot import exigir_humano
from app.core.config import settings
from app.core.database import get_db
from app.core.db.users import create_user, get_user_by_email, get_user_by_id
from app.core.ip_cliente import ip_do_cliente
from app.core.models.user import User
from app.core.security import (
    ACCESS_TOKEN_EXPIRE_MINUTES,
    TokenData,
    create_access_token,
    create_refresh_token,
    decode_refresh_token,
    get_current_token_data,
    get_current_user,
    get_password_hash,
    revoke_token,
    verify_password,
)

router = APIRouter(prefix="/auth", tags=["Auth"])
limiter = Limiter(key_func=ip_do_cliente)
logger_auth = logging.getLogger(__name__)
_GOOGLE_JWKS_CLIENT = jwt.PyJWKClient(
    "https://www.googleapis.com/oauth2/v3/certs",
    cache_jwk_set=True,
    lifespan=300,
    timeout=5,
)

# Hash fictício usado para equalizar o tempo de resposta quando o usuário
# não é encontrado — evita timing attack / enumeração de contas.
_DUMMY_HASH = get_password_hash("__nexa_dummy_password_never_used__")

_MIN_PASSWORD_LEN = 8
# O bcrypt só lê os primeiros 72 BYTES: "A"*72+"x" e "A"*72+"y" viravam a
# mesma senha, em silêncio. Recusar é honesto; truncar não é.
_MAX_PASSWORD_BYTES = 72
# Acima disto nem se tenta o hash: o passlib levanta PasswordSizeError com
# 4096+ caracteres e o login respondia 500 a quem mandasse um corpo gigante.
_MAX_PASSWORD_LOGIN_BYTES = 1024
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

# As primeiras de qualquer lista de vazamento com 8+ caracteres. Não é um
# dicionário completo — é o piso que um ataque de dicionário testa primeiro.
_SENHAS_OBVIAS = frozenset({
    "12345678", "123456789", "1234567890", "12341234", "87654321", "11111111",
    "00000000", "11223344", "abc12345", "abcd1234", "aa123456", "password",
    "password1", "passw0rd", "qwerty123", "qwertyui", "asdfghjk", "iloveyou",
    "senha123", "senha1234", "mudar123", "brasil123", "123mudar", "admin123",
})


def problema_na_senha(senha: str, email: str | None = None) -> str | None:
    """Motivo para recusar a senha, ou None. Usado no cadastro e no reset."""
    senha = senha or ""
    if len(senha) < _MIN_PASSWORD_LEN:
        return f"A senha precisa ter pelo menos {_MIN_PASSWORD_LEN} caracteres"
    if len(senha.encode("utf-8")) > _MAX_PASSWORD_BYTES:
        return (
            f"A senha pode ter no máximo {_MAX_PASSWORD_BYTES} caracteres "
            "(letras acentuadas contam como dois)"
        )
    minuscula = senha.lower()
    if minuscula in _SENHAS_OBVIAS:
        return "Essa senha está entre as mais usadas em vazamentos. Escolha outra."
    if email:
        email = email.strip().lower()
        if minuscula in {email, email.split("@", 1)[0]}:
            return "A senha não pode ser o seu e-mail."
    return None


def normalizar_email(email: str) -> str:
    """E-mail como é guardado e comparado: sem espaços, em minúsculas."""
    return (email or "").strip().lower()


class UserCreate(BaseModel):
    """
    Cadastro. Antes: e-mail sem validação nenhuma ('x' passava), senha de um
    caractere aceita (o reset já exigia 8 — era possível criar conta com uma
    senha que a própria redefinição recusaria), e o cadastro multi-etapas do
    app mandava telefone e aceite de termos que eram descartados em silêncio.
    """

    email: str
    password: str
    full_name: str | None = None
    phone: str | None = None
    # validate_default: omitir o campo também é recusa (o validador não rodaria)
    accepted_terms: bool = Field(default=False, validate_default=True)

    @field_validator("email")
    @classmethod
    def _email_valido(cls, v: str) -> str:
        v = normalizar_email(v)
        if not _EMAIL_RE.match(v) or len(v) > 254:
            raise ValueError("E-mail inválido")
        return v

    @field_validator("password")
    @classmethod
    def _senha_minima(cls, v: str, info) -> str:
        # `email` é declarado antes, então já foi validado quando chega aqui
        problema = problema_na_senha(v, (info.data or {}).get("email"))
        if problema:
            raise ValueError(problema)
        return v

    @field_validator("full_name")
    @classmethod
    def _nome(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if len(v) > 120:
            raise ValueError("Nome muito longo (máx. 120 caracteres)")
        return v or None

    @field_validator("phone")
    @classmethod
    def _telefone(cls, v: str | None) -> str | None:
        if v is None or not str(v).strip():
            return None
        digitos = re.sub(r"\D", "", str(v))
        if not 10 <= len(digitos) <= 15:
            raise ValueError("Telefone inválido: use DDI + DDD + número (10 a 15 dígitos)")
        return digitos

    @field_validator("accepted_terms")
    @classmethod
    def _termos(cls, v: bool) -> bool:
        # Registro do consentimento (LGPD art. 8º): sem aceite, não há conta.
        if v is not True:
            raise ValueError("É preciso aceitar os termos de uso e a política de privacidade")
        return v


class LogoutRequest(BaseModel):
    """Corpo opcional do logout: o refresh desta sessão, para revogá-lo também."""

    refresh_token: str | None = None

class Token(BaseModel):
    access_token: str
    token_type: str
    user_id: str
    full_name: str | None = None
    refresh_token: str | None = None   # sessão longa vive aqui; access dura 30min


class GoogleToken(Token):
    email: str


class GoogleAuthRequest(BaseModel):
    credential: str = Field(min_length=1, max_length=8192)
    accepted_terms: bool = False


def _verificar_credencial_google(credential: str) -> dict[str, Any]:
    """Valida assinatura e claims do ID token usando as chaves públicas do Google."""
    client_id = settings.GOOGLE_CLIENT_ID.strip()
    if not client_id:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Login Google não está configurado no servidor.",
        )

    try:
        signing_key = _GOOGLE_JWKS_CLIENT.get_signing_key_from_jwt(credential)
        claims = jwt.decode(
            credential,
            signing_key.key,
            algorithms=["RS256"],
            audience=client_id,
            issuer=("accounts.google.com", "https://accounts.google.com"),
            options={"require": ["exp", "iat", "sub", "aud", "iss", "email", "email_verified"]},
        )
    except jwt.PyJWKClientConnectionError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Não foi possível validar a credencial Google no momento.",
        ) from None
    except jwt.PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Credencial Google inválida ou expirada.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None

    subject = claims.get("sub")
    email = claims.get("email")
    if (
        not isinstance(subject, str)
        or not subject
        or len(subject) > 255
        or not isinstance(email, str)
        or not _EMAIL_RE.fullmatch(normalizar_email(email))
        or claims.get("email_verified") is not True
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="A conta Google precisa ter um e-mail verificado.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    name = claims.get("name")
    if not isinstance(name, str) or len(name.strip()) > 120:
        name = None
    return {
        "sub": subject,
        "email": normalizar_email(email),
        "full_name": name.strip() if name else None,
    }


def _resposta_sessao_google(user: User, ip: str, request_id: str | None) -> dict[str, Any]:
    audit.log_login_success(user_id=user.user_id, ip=ip, request_id=request_id)
    return {
        "access_token": create_access_token(
            data={"sub": user.user_id},
            expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
        ),
        "token_type": "bearer",
        "user_id": user.user_id,
        "full_name": user.full_name,
        "refresh_token": create_refresh_token(user.user_id),
        "email": user.email,
    }


def _email_google_ja_cadastrado(db: Session, email: str) -> User | None:
    return db.query(User).filter(func.lower(User.email) == email).first()


def _conflito_conta_google(email: str, ip: str, request_id: str | None) -> HTTPException:
    audit.log_login_failure(
        email=email,
        ip=ip,
        reason="google_email_already_registered",
        request_id=request_id,
    )
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail=(
            "Já existe uma conta com este e-mail. Entre com e-mail e senha; "
            "as contas não são vinculadas automaticamente."
        ),
    )


class RefreshRequest(BaseModel):
    refresh_token: str


class ForgotPasswordRequest(BaseModel):
    email: str


class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str


class VerifyEmailRequest(BaseModel):
    token: str


class ResendVerificationRequest(BaseModel):
    email: str




def _frontend_url(path: str) -> str:
    from app.core.config import settings

    base = (getattr(settings, "FRONTEND_BASE_URL", "") or "http://localhost:3000").rstrip("/")
    return f"{base}{path}"


def _send_reset_email(email: str, token: str) -> None:
    from app.core.notifications.email_sender import send_email

    link = _frontend_url(f"/reset-password?token={token}")
    send_email(
        to=email,
        subject="HIVE — redefinição de senha",
        html_body=(
            "<p>Recebemos um pedido para redefinir a senha da sua conta HIVE.</p>"
            f'<p><a href="{link}">Clique aqui para criar uma nova senha</a> '
            "(o link vale por 60 minutos e só pode ser usado uma vez).</p>"
            "<p>Se você não pediu a redefinição, ignore este e-mail — sua senha "
            "continua a mesma. O HIVE nunca pede sua senha por e-mail.</p>"
        ),
    )


def _send_verification_email(email: str, token: str) -> None:
    from app.core.notifications.email_sender import send_email

    link = _frontend_url(f"/verify-email?token={token}")
    send_email(
        to=email,
        subject="HIVE — confirme seu e-mail",
        html_body=(
            "<p>Bem-vindo(a) ao HIVE! Confirme seu e-mail para proteger sua conta:</p>"
            f'<p><a href="{link}">Confirmar meu e-mail</a> (o link vale por 48 horas).</p>'
            "<p>Se você não criou uma conta no HIVE, ignore este e-mail.</p>"
        ),
    )

class EmailAvailabilityResponse(BaseModel):
    available: bool


@router.get("/check-email", response_model=EmailAvailabilityResponse)
@limiter.limit("20/minute")
async def check_email_availability(request: Request, email: str, db: Session = Depends(get_db)):
    """
    Verifica se um e-mail já está cadastrado — usado no passo 1 do cadastro
    para avisar antes de a pessoa preencher o resto do formulário.
    """
    db_user = get_user_by_email(db, email)
    return EmailAvailabilityResponse(available=db_user is None)


@router.post("/register", response_model=dict, status_code=status.HTTP_201_CREATED)
@limiter.limit("5/minute")
async def register(request: Request, user: UserCreate, db: Session = Depends(get_db)):
    await exigir_humano(request, "register")
    ip = ip_do_cliente(request)
    req_id = getattr(request.state, "request_id", None)

    db_user = get_user_by_email(db, user.email)
    if db_user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email já registrado",
        )

    hashed_password = get_password_hash(user.password)
    new_user = create_user(
        db=db,
        email=user.email,
        hashed_password=hashed_password,
        full_name=user.full_name,
        phone=user.phone,
        terms_accepted_at=datetime.now(timezone.utc),
    )

    if not new_user:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Erro ao criar usuário",
        )

    audit.log_register(
        user_id=new_user["user_id"],
        email=user.email,
        ip=ip,
        request_id=req_id,
    )

    # Cria linha de preferências padrão para o novo usuário
    try:
        from app.settings.router import create_default_settings
        create_default_settings(user_id=new_user["user_id"], db=db)
    except Exception:
        pass  # nunca bloqueia o cadastro

    # Dispara verificação de e-mail (best-effort — nunca bloqueia o cadastro)
    try:
        from app.core.account_tokens import PURPOSE_EMAIL_VERIFY, issue_token
        _send_verification_email(user.email, issue_token(new_user["user_id"], PURPOSE_EMAIL_VERIFY))
    except Exception:
        pass

    return {"message": "Usuário criado com sucesso", "user_id": new_user["user_id"]}


@router.post("/token", response_model=Token)
@limiter.limit("10/minute")
async def login_for_access_token(request: Request, form_data: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    ip = ip_do_cliente(request)
    req_id = getattr(request.state, "request_id", None)

    # Segunda camada, POR CONTA. O @limiter acima é por IP e não segura
    # credential stuffing distribuído: mil IPs testando dez senhas por minuto
    # na mesma conta passam inteiros por baixo dele. Ver core/login_throttle.py
    # — a contagem é pelo e-mail SUBMETIDO, exista ele ou não, para o bloqueio
    # não virar oráculo de existência de conta.
    from app.core import login_throttle

    # Normalizado uma vez: a comparação de e-mail é case-insensitive, e o
    # contador de tentativas por conta era por texto cru — "Ana@x" e "ana@x"
    # tinham baldes separados, o que multiplicava as tentativas permitidas.
    email_login = normalizar_email(form_data.username)

    if len((form_data.password or "").encode("utf-8")) > _MAX_PASSWORD_LOGIN_BYTES:
        # Nenhuma senha válida passa de 72 bytes; isto só barra o corpo que
        # derrubaria o passlib. Conta como falha, como qualquer senha errada.
        login_throttle.registrar_falha(email_login)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Email ou senha incorretos",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if login_throttle.esta_bloqueada(email_login):
        audit.log_login_failure(
            email=email_login, ip=ip, reason="account_throttled", request_id=req_id
        )
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                "Muitas tentativas de login. Aguarde alguns minutos ou "
                "redefina sua senha."
            ),
        )

    user = get_user_by_email(db, email_login)
    if not user:
        # Executa verify_password com hash fictício para equalizar tempo de resposta.
        # Sem isso, o tempo de retorno quando o email não existe é visivelmente menor,
        # permitindo enumeração de usuários cadastrados (timing attack).
        verify_password(form_data.password, _DUMMY_HASH)
        login_throttle.registrar_falha(email_login)
        audit.log_login_failure(
            email=email_login,
            ip=ip,
            reason="email_not_found",
            request_id=req_id,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Email ou senha incorretos",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not verify_password(form_data.password, user["hashed_password"]):
        login_throttle.registrar_falha(email_login)
        audit.log_login_failure(
            email=email_login,
            ip=ip,
            reason="wrong_password",
            request_id=req_id,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Email ou senha incorretos",
            headers={"WWW-Authenticate": "Bearer"},
        )

    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(
        data={"sub": user["user_id"]}, expires_delta=access_token_expires
    )

    login_throttle.limpar(email_login)
    audit.log_login_success(user_id=user["user_id"], ip=ip, request_id=req_id)

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "user_id": user["user_id"],
        "full_name": user.get("full_name"),
        "refresh_token": create_refresh_token(user["user_id"]),
    }


@router.post("/google", response_model=GoogleToken)
@limiter.limit("10/minute")
async def login_with_google(
    request: Request,
    body: GoogleAuthRequest,
    db: Session = Depends(get_db),
):
    """Valida uma credencial GIS e autentica/cria a conta Nexa correspondente."""
    claims = await asyncio.to_thread(_verificar_credencial_google, body.credential)
    google_sub = claims["sub"]
    email = claims["email"]
    ip = ip_do_cliente(request)
    request_id = getattr(request.state, "request_id", None)

    user = db.query(User).filter(User.google_sub == google_sub).first()
    if user is not None:
        if not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Esta conta está desativada.",
            )
        return _resposta_sessao_google(user, ip, request_id)

    if _email_google_ja_cadastrado(db, email) is not None:
        raise _conflito_conta_google(email, ip, request_id)
    if not body.accepted_terms:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Aceite os termos de uso e a política de privacidade para criar sua conta.",
        )

    agora = datetime.now(UTC)
    user = User(
        user_id=str(uuid.uuid4()),
        email=email,
        # A conta Google não tem senha local até que o usuário defina uma.
        # A senha aleatória e não armazenada impede autenticação por senha.
        hashed_password=get_password_hash(secrets.token_urlsafe(32)),
        google_sub=google_sub,
        full_name=claims["full_name"] or email.split("@", 1)[0],
        is_active=True,
        email_verified=True,
        email_verified_at=agora,
        terms_accepted_at=agora,
    )
    db.add(user)
    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        # Dois callbacks simultâneos do mesmo Google podem tentar criar a
        # conta. A unicidade no banco decide a corrida; a segunda request
        # autentica a conta vencedora, sem criar duplicata.
        user = db.query(User).filter(User.google_sub == google_sub).first()
        if user is not None:
            if not user.is_active:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Esta conta está desativada.",
                )
            return _resposta_sessao_google(user, ip, request_id)
        if _email_google_ja_cadastrado(db, email) is not None:
            raise _conflito_conta_google(email, ip, request_id)
        logger_auth.error("Falha de integridade ao criar conta Google sem conflito identificável.")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Não foi possível criar a conta. Tente novamente.",
        ) from None

    audit.log_register(user_id=user.user_id, email=email, ip=ip, request_id=request_id)
    try:
        from app.settings.router import create_default_settings

        create_default_settings(user_id=user.user_id, db=db)
    except Exception:
        logger_auth.exception("Não foi possível criar configurações padrão para conta Google.")

    return _resposta_sessao_google(user, ip, request_id)


@router.post("/refresh", response_model=Token)
@limiter.limit("20/minute")
async def refresh_access_token(
    request: Request,
    body: RefreshRequest,
    db: Session = Depends(get_db),
):
    """
    Troca um refresh token válido por um novo par access + refresh.

    Rotação: o refresh token usado é revogado (blacklist) no mesmo ato —
    cada refresh vale exatamente um uso. Reuso de um token já rotacionado
    retorna 401 (indício de vazamento; o portador legítimo refaz login).
    """
    token_data = decode_refresh_token(body.refresh_token)

    user = get_user_by_id(db, token_data.user_id)
    if user is None or not user.get("is_active", True):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuário inexistente ou inativo",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # O corte de sessão vale para o refresh também — e aqui é onde mais importa:
    # o refresh vive 14 dias, contra 30 min do access. Trocar a senha sem isto
    # derrubaria a sessão por meia hora e a devolveria no próximo refresh.
    from app.core.security import sessao_invalidada

    if sessao_invalidada(token_data.iat, user.get("sessions_valid_from")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessão encerrada. Faça login novamente.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Rotação: revoga o refresh usado pelo tempo de vida restante dele
    if token_data.jti and token_data.exp:
        from datetime import datetime, timezone
        remaining = max(0, token_data.exp - int(datetime.now(timezone.utc).timestamp()))
        revoke_token(token_data.jti, remaining or 60)

    access_token = create_access_token(
        data={"sub": token_data.user_id},
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "user_id": token_data.user_id,
        "full_name": user.get("full_name"),
        "refresh_token": create_refresh_token(token_data.user_id),
    }


@router.post("/forgot-password", status_code=status.HTTP_202_ACCEPTED)
@limiter.limit("5/minute")
async def forgot_password(
    request: Request,
    body: ForgotPasswordRequest,
    db: Session = Depends(get_db),
):
    """
    Inicia o fluxo "esqueci minha senha".

    Anti-enumeração: a resposta é SEMPRE 202 com a mesma mensagem, exista ou
    não a conta — quem pergunta não descobre quais e-mails estão cadastrados.
    O e-mail com o link (token de uso único, 60min) só é enviado se a conta
    existir.
    """
    await exigir_humano(request, "forgot_password")
    ip = ip_do_cliente(request)
    req_id = getattr(request.state, "request_id", None)

    user = get_user_by_email(db, normalizar_email(body.email))
    if user:
        try:
            from app.core.account_tokens import PURPOSE_PASSWORD_RESET, issue_token

            # Para o endereço CADASTRADO, nunca para o digitado: a busca
            # normaliza o e-mail, e mandar o link para o texto do pedido abria
            # a porta para uma variação que casa na busca e entrega o token
            # numa caixa que não é a do dono (classe do CVE-2023-7028).
            _send_reset_email(user["email"], issue_token(user["user_id"], PURPOSE_PASSWORD_RESET))
            audit.log_password_reset_requested(
                user_id=user["user_id"], ip=ip, request_id=req_id
            )
        except Exception:
            logger_auth.exception("forgot-password: envio falhou (resposta segue 202)")

    return {"message": "Se o e-mail estiver cadastrado, enviamos as instruções de redefinição."}


def _desligar_aparelhos(user_id: str) -> None:
    """
    Revoga as credenciais de aparelho, que vivem fora do JWT: o token do
    widget (90 dias), os aparelhos de push nativo e as inscrições de Web Push
    (sem validade).

    O corte por `sessions_valid_from` não alcança nenhuma delas. Quem encerra
    todas as sessões (reset de senha, "sair de todos os aparelhos") chama esta
    função, para o widget parar de ler a margem e nenhum aparelho ou navegador
    continuar recebendo os alertas desta conta. No login seguinte, o app e o
    navegador da própria pessoa reenviam o push que estava ligado.
    """
    from app.core.notifications import fcm_sender, push_sender
    from app.widget import service as widget_service

    widget_service.revogar(user_id)
    fcm_sender.remover_aparelho(user_id)
    push_sender.remover_inscricoes(user_id)


@router.post("/reset-password", status_code=status.HTTP_200_OK)
@limiter.limit("5/minute")
async def reset_password(
    request: Request,
    body: ResetPasswordRequest,
    db: Session = Depends(get_db),
):
    """
    Conclui o reset: valida o token (uso único, 60min) e troca a senha.
    Token inválido/expirado/reusado → 400 genérico (sem oráculo de estado).
    """
    problema = problema_na_senha(body.new_password)
    if problema:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"{problema}.",
        )

    from app.core.account_tokens import PURPOSE_PASSWORD_RESET, consume_token

    user_id = consume_token(body.token, PURPOSE_PASSWORD_RESET)
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Link inválido ou expirado. Solicite uma nova redefinição.",
        )

    from app.core.db.users import update_user_password

    if not update_user_password(db, user_id, get_password_hash(body.new_password)):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Erro ao atualizar a senha. Tente novamente.",
        )

    # O reset existe para expulsar um intruso: as credenciais dos aparelhos
    # (widget e push nativo) saem junto com as sessões.
    _desligar_aparelhos(user_id)

    ip = ip_do_cliente(request)
    req_id = getattr(request.state, "request_id", None)
    audit.log_password_reset_completed(user_id=user_id, ip=ip, request_id=req_id)

    return {"message": "Senha redefinida com sucesso. Faça login com a nova senha."}


@router.post("/verify-email", status_code=status.HTTP_200_OK)
@limiter.limit("10/minute")
async def verify_email(
    request: Request,
    body: VerifyEmailRequest,
    db: Session = Depends(get_db),
):
    """Confirma o e-mail do usuário via token de uso único (48h)."""
    from app.core.account_tokens import PURPOSE_EMAIL_VERIFY, consume_token

    user_id = consume_token(body.token, PURPOSE_EMAIL_VERIFY)
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Link inválido ou expirado. Peça um novo e-mail de confirmação.",
        )

    from app.core.db.users import mark_email_verified

    mark_email_verified(db, user_id)

    ip = ip_do_cliente(request)
    req_id = getattr(request.state, "request_id", None)
    audit.log_email_verified(user_id=user_id, ip=ip, request_id=req_id)

    return {"message": "E-mail confirmado com sucesso."}


@router.post("/resend-verification", status_code=status.HTTP_202_ACCEPTED)
@limiter.limit("3/minute")
async def resend_verification(
    request: Request,
    body: ResendVerificationRequest,
    db: Session = Depends(get_db),
):
    """Reenvia o e-mail de confirmação. Sempre 202 (anti-enumeração)."""
    await exigir_humano(request, "resend_verification")
    user = get_user_by_email(db, normalizar_email(body.email))
    if user:
        try:
            from app.core.account_tokens import PURPOSE_EMAIL_VERIFY, issue_token

            _send_verification_email(user["email"], issue_token(user["user_id"], PURPOSE_EMAIL_VERIFY))
        except Exception:
            logger_auth.exception("resend-verification: envio falhou (resposta segue 202)")

    return {"message": "Se o e-mail estiver cadastrado, enviamos um novo link de confirmação."}


@router.post("/logout-all", status_code=status.HTTP_204_NO_CONTENT)
async def logout_all_devices(
    request: Request,
    current_user: str = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Encerra TODAS as sessões do usuário, em todo dispositivo.

    Diferente de `/logout`, que revoga só o token da requisição pelo `jti`:
    aqui o corte é `users.sessions_valid_from`, e todo token já emitido —
    access e refresh, deste e de qualquer outro aparelho — passa a ser
    recusado por `security.sessao_invalidada`.

    Duas propriedades que o logout comum não tem:
      * alcança o REFRESH, que vive 14 dias (o access morre em 30 min sozinho);
      * vive no banco, então NÃO tem fail-open — a blacklist por `jti` depende
        do Redis e aceita tokens revogados enquanto ele estiver fora.

    É o mesmo mecanismo que o reset de senha aciona. Aqui ele fica disponível
    sem exigir troca de senha: quem perdeu o celular não precisa mudar a senha
    para expulsar o aparelho.
    """
    from app.core.db.users import encerrar_sessoes

    if not encerrar_sessoes(db, current_user):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Não foi possível encerrar as sessões. Tente novamente.",
        )

    _desligar_aparelhos(current_user)

    ip = ip_do_cliente(request)
    req_id = getattr(request.state, "request_id", None)
    audit.log_logout(user_id=current_user, ip=ip, request_id=req_id)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    body: LogoutRequest | None = None,
    token_data: TokenData = Depends(get_current_token_data),
):
    """
    Revoga o access atual (jti na blacklist) e, se vier no corpo, o refresh
    desta sessão.

    Revogar só o access deixava o refresh de 14 dias de pé: depois do
    "sair", ele ainda gerava um par novo em /auth/refresh. O refresh só é
    revogado se for do MESMO usuário do access — o logout de um não derruba
    a sessão de outro.
    """
    if body and body.refresh_token:
        try:
            refresh = decode_refresh_token(body.refresh_token)
            if refresh.user_id == token_data.user_id and refresh.jti:
                from datetime import datetime, timezone
                agora = int(datetime.now(timezone.utc).timestamp())
                restante = max(0, (refresh.exp or agora) - agora)
                revoke_token(refresh.jti, restante or 60)
        except HTTPException:
            pass  # refresh já inválido/revogado: nada a revogar

    if token_data.jti:
        exp = token_data.__dict__.get("exp")
        remaining = 0
        if exp:
            from datetime import datetime, timezone
            remaining = max(0, exp - int(datetime.now(timezone.utc).timestamp()))
        revoke_token(token_data.jti, remaining or ACCESS_TOKEN_EXPIRE_MINUTES * 60)

    ip = ip_do_cliente(request)
    req_id = getattr(request.state, "request_id", None)
    audit.log_logout(user_id=token_data.user_id, ip=ip, request_id=req_id)
