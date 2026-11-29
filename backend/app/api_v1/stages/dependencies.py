from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, status

from app.api_v1.auth.dependencies import CurrentUserDep
from app.api_v1.dependencies import SessionDep
from app.api_v1.stages.crud import find_accessible_stage
from app.core.models import ThesisStage


async def get_accessible_stage(
    stage_id: UUID, user: CurrentUserDep, session: SessionDep
) -> ThesisStage:
    stage = await find_accessible_stage(session, stage_id, user)
    if stage is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Stage not found")
    return stage


AccessibleStageDep = Annotated[ThesisStage, Depends(get_accessible_stage)]
