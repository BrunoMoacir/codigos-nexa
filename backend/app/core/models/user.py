# app/models/user.py
from sqlalchemy import Boolean, Column, DateTime, String
from sqlalchemy.sql import func

from app.core.cifra import TextoCifrado
from app.core.database import Base


class User(Base):
    __tablename__ = "users"

    user_id = Column(String, primary_key=True, index=True)
    email = Column(String, unique=True, index=True, nullable=False)
    hashed_password = Column(String, nullable=False)
    google_sub = Column(String, nullable=True, unique=True, index=True)
    full_name = Column(String)
    is_active = Column(Boolean, default=True, nullable=False, server_default="true")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    email_verified = Column(Boolean, default=False, nullable=False, server_default="false")
    email_verified_at = Column(DateTime(timezone=True), nullable=True)
    # Corte de sessão: todo token emitido ANTES deste instante é rejeitado.
    # É o que faltava para "trocar a senha derruba as sessões abertas" — sem
    # isso, um access roubado sobrevivia à troca por até 30 min e um refresh
    # roubado por até 14 DIAS, que é a janela que importa.
    # Nulo = nunca houve corte (contas antigas seguem valendo).
    sessions_valid_from = Column(DateTime(timezone=True), nullable=True)

    # Telefone com DDI, só dígitos (opcional) e o instante do aceite dos
    # termos de uso e da política de privacidade — o registro do
    # consentimento que o cadastro passou a exigir.
    # Cifrado em repouso (app/core/cifra.py): a coluna é TEXT desde a
    # migração 7c3e9b1d5a20, porque o valor cifrado não cabia em 20.
    phone = Column(TextoCifrado("users.phone"), nullable=True)
    terms_accepted_at = Column(DateTime(timezone=True), nullable=True)
