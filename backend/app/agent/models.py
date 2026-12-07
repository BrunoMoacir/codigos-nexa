from sqlalchemy import Column, String, DateTime, Integer
from sqlalchemy.sql import func
from app.core.cifra import TextoCifrado
from app.core.database import Base


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id = Column(Integer, primary_key=True, autoincrement=True)
    user_id = Column(String(100), nullable=False, index=True)
    role = Column(String(20), nullable=False)  # "human" or "assistant"
    # Cifrado em repouso (app/core/cifra.py): é o que a pessoa conta ao agente
    # sobre a própria vida financeira. A coluna já é TEXT.
    content = Column(TextoCifrado("chat_messages.content"), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    # Agrupa mensagens em conversas distintas (lista "Conversas" no chat) e é
    # a mesma sessão do thread do agente (dono::sessão). Nulo para linhas
    # gravadas antes desta coluna existir.
    session_id = Column(String(100), nullable=True, index=True)
