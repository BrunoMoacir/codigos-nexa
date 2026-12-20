import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.routes import auth
from app.core.config import settings
from app.core.database import get_db
from app.core.models.user import User
from app.main import app


@pytest.fixture
def cliente_google(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    User.__table__.create(bind=engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def obter_db():
        with factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, obter_db)
    monkeypatch.setattr(auth, "_verificar_credencial_google", lambda _: {
        "sub": "google-sub-test",
        "email": "google.user@example.test",
        "full_name": "Google User",
    })
    yield TestClient(app), factory
    engine.dispose()


def test_primeiro_login_google_cria_conta_verificada_e_sessao_nexa(cliente_google):
    client, factory = cliente_google

    response = client.post(
        "/api/v1/auth/google",
        json={"credential": "test-token", "accepted_terms": True},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["access_token"]
    assert body["refresh_token"]
    assert body["email"] == "google.user@example.test"
    with factory() as db:
        user = db.query(User).filter(User.google_sub == "google-sub-test").one()
        assert user.email_verified is True
        assert user.email_verified_at is not None
        assert user.terms_accepted_at is not None
        assert user.hashed_password != "test-token"


def test_login_google_existente_nao_exige_novo_aceite(cliente_google):
    client, _ = cliente_google
    payload = {"credential": "test-token", "accepted_terms": True}
    primeira = client.post("/api/v1/auth/google", json=payload)
    segunda = client.post(
        "/api/v1/auth/google",
        json={"credential": "test-token", "accepted_terms": False},
    )

    assert primeira.status_code == 200
    assert segunda.status_code == 200
    assert segunda.json()["user_id"] == primeira.json()["user_id"]


def test_nova_conta_google_exige_aceite_de_termos(cliente_google):
    client, factory = cliente_google

    response = client.post(
        "/api/v1/auth/google",
        json={"credential": "test-token", "accepted_terms": False},
    )

    assert response.status_code == 400
    with factory() as db:
        assert db.query(User).count() == 0


def test_nao_vincula_google_automaticamente_a_email_existente(cliente_google):
    client, factory = cliente_google
    with factory() as db:
        db.add(User(
            user_id=str(uuid.uuid4()),
            email="google.user@example.test",
            hashed_password="existing-password-hash",
        ))
        db.commit()

    response = client.post(
        "/api/v1/auth/google",
        json={"credential": "test-token", "accepted_terms": True},
    )

    assert response.status_code == 409
    assert "não são vinculadas automaticamente" in response.json()["detail"]
    with factory() as db:
        user = db.query(User).filter(func.lower(User.email) == "google.user@example.test").one()
        assert user.google_sub is None


def test_conta_google_desativada_nao_recebe_sessao(cliente_google):
    client, factory = cliente_google
    with factory() as db:
        db.add(User(
            user_id=str(uuid.uuid4()),
            email="google.user@example.test",
            hashed_password="unused",
            google_sub="google-sub-test",
            is_active=False,
        ))
        db.commit()

    response = client.post(
        "/api/v1/auth/google",
        json={"credential": "test-token", "accepted_terms": False},
    )

    assert response.status_code == 403


@pytest.fixture
def google_jwt(monkeypatch):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_key = private_key.public_key()
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "nexa-web-client-id")
    monkeypatch.setattr(
        auth,
        "_GOOGLE_JWKS_CLIENT",
        SimpleNamespace(
            get_signing_key_from_jwt=lambda _: SimpleNamespace(key=public_key),
        ),
    )

    def encode(**overrides):
        now = datetime.now(UTC)
        claims = {
            "iss": "https://accounts.google.com",
            "aud": "nexa-web-client-id",
            "sub": "google-sub-test",
            "email": "Google.User@example.test",
            "email_verified": True,
            "iat": now,
            "exp": now + timedelta(minutes=5),
            "name": "Google User",
        }
        claims.update(overrides)
        return jwt.encode(claims, private_key, algorithm="RS256", headers={"kid": "test-key"})

    return encode


def test_valida_assinatura_claims_audience_issuer_e_normaliza_email(google_jwt):
    claims = auth._verificar_credencial_google(google_jwt())

    assert claims == {
        "sub": "google-sub-test",
        "email": "google.user@example.test",
        "full_name": "Google User",
    }


def test_sem_client_id_configurado_falha_sem_consultar_chaves_google(monkeypatch):
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "")

    with pytest.raises(HTTPException) as erro:
        auth._verificar_credencial_google("not-a-token")

    assert erro.value.status_code == 503


@pytest.mark.parametrize(
    "overrides",
    [
        {"aud": "outro-client-id"},
        {"iss": "https://evil.example"},
        {"exp": datetime.now(UTC) - timedelta(minutes=1)},
    ],
)
def test_rejeita_token_com_claims_invalidos(google_jwt, overrides):
    with pytest.raises(HTTPException) as erro:
        auth._verificar_credencial_google(google_jwt(**overrides))

    assert erro.value.status_code == 401


def test_rejeita_email_google_nao_verificado(google_jwt):
    with pytest.raises(HTTPException) as erro:
        auth._verificar_credencial_google(google_jwt(email_verified=False))

    assert erro.value.status_code == 401
