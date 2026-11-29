from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.models import AuthSession, User


async def find_user_by_email(session: AsyncSession, email: str) -> User | None:
    return await session.scalar(select(User).where(func.lower(User.email) == func.lower(email)))


async def find_session_user(session: AsyncSession, token_hash: str, now: datetime) -> User | None:
    return await session.scalar(
        select(User)
        .join(AuthSession, AuthSession.user_id == User.id)
        .where(AuthSession.token_hash == token_hash, AuthSession.expires_at > now)
    )


async def delete_session(session: AsyncSession, token_hash: str) -> UUID | None:
    return await session.scalar(
        delete(AuthSession)
        .where(AuthSession.token_hash == token_hash)
        .returning(AuthSession.user_id)
    )
