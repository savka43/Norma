from collections.abc import AsyncIterator
from typing import Annotated, cast
from uuid import UUID

from fastapi import Depends, HTTPException, Request

from app.api_v1.auth.dependencies import CurrentUserDep
from app.api_v1.dependencies import SettingsDep


async def document_work_slot(
    request: Request, user: CurrentUserDep, settings: SettingsDep
) -> AsyncIterator[None]:
    active = cast(set[UUID], request.app.state.document_workers)
    if user.id in active or len(active) >= settings.document_work_slots:
        raise HTTPException(429, "Document processing is busy", headers={"Retry-After": "1"})
    active.add(user.id)
    try:
        yield
    finally:
        active.remove(user.id)


DocumentWorkSlot = Annotated[None, Depends(document_work_slot)]
