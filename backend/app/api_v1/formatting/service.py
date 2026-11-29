from typing import cast
from uuid import UUID

from fastapi import HTTPException
from pydantic import JsonValue
from sqlalchemy.ext.asyncio import AsyncSession

from app.api_v1.auth.dependencies import get_supervisor
from app.api_v1.formatting.dependencies import get_locked_owned_template
from app.api_v1.formatting.schemas import TemplateCreate, TemplateVersionCreate
from app.core.models import FormattingTemplate, FormattingTemplateVersion, User


async def create_template(
    session: AsyncSession, supervisor: User, data: TemplateCreate
) -> tuple[FormattingTemplate, FormattingTemplateVersion]:
    get_supervisor(supervisor)
    template = FormattingTemplate(supervisor_id=supervisor.id, name=data.name)
    session.add(template)
    await session.flush()
    version = FormattingTemplateVersion(
        template_id=template.id,
        number=1,
        parameters=cast(dict[str, JsonValue], data.parameters.model_dump(mode="json")),
    )
    session.add(version)
    await session.commit()
    return template, version


async def create_version(
    session: AsyncSession, template_id: UUID, supervisor: User, data: TemplateVersionCreate
) -> FormattingTemplateVersion:
    template = await get_locked_owned_template(template_id, get_supervisor(supervisor), session)
    if template.latest_version != data.expected_version:
        raise HTTPException(409, "Template version conflict")
    template.latest_version += 1
    version = FormattingTemplateVersion(
        template_id=template.id,
        number=template.latest_version,
        parameters=cast(dict[str, JsonValue], data.parameters.model_dump(mode="json")),
    )
    session.add(version)
    await session.commit()
    return version
