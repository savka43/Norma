import hashlib
import math
from datetime import datetime
from typing import Literal

from fastapi import HTTPException, Request
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.models import AuthLimit


async def admit_auth(
    request: Request,
    session: AsyncSession,
    settings: Settings,
    operation: Literal["login", "register"],
    email: str,
) -> None:
    now: datetime
    normalized_email: str
    now, normalized_email = (
        await session.execute(select(func.clock_timestamp(), func.lower(email)))
    ).one()
    window = int(now.timestamp()) // 60
    await session.execute(delete(AuthLimit).where(AuthLimit.window < window))
    limits: list[tuple[str, str, int]] = []
    if not settings.auth_source_at_proxy:
        source = request.client.host if request.client else "local"
        limits.append(("source", source, settings.auth_source_per_minute))
    limits.append(("account", normalized_email, settings.auth_account_per_minute))
    for kind, identity, limit in limits:
        key = hashlib.sha256(f"{operation}/{kind}/{identity}".encode()).hexdigest()
        increment = insert(AuthLimit).values(window=window, key=key, attempts=1)
        count = await session.scalar(
            increment.on_conflict_do_update(
                index_elements=[AuthLimit.window, AuthLimit.key],
                set_={"attempts": AuthLimit.attempts + 1},
                where=AuthLimit.attempts < limit,
            ).returning(AuthLimit.attempts)
        )
        if count is None:
            await session.commit()
            retry = max(1, math.ceil((window + 1) * 60 - now.timestamp()))
            raise HTTPException(429, "Too many requests", headers={"Retry-After": str(retry)})
    await session.commit()
