from collections.abc import Generator
from contextlib import contextmanager
from datetime import date
from uuid import UUID

import pytest
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api_v1.comments import service as comments
from app.api_v1.comments.schemas import CommentAnchor, CommentCreate
from app.api_v1.documents import import_service
from app.api_v1.documents import service as documents
from app.api_v1.documents.docx_import import convert_docx
from app.api_v1.documents.images import NormalizedImage
from app.api_v1.documents.schemas import DocumentSave, RestoreRequest, VersionCreate
from app.api_v1.formatting import document_service
from app.api_v1.formatting import service as templates
from app.api_v1.formatting.document_schemas import FormattingApply
from app.api_v1.formatting.presets import gost_parameters
from app.api_v1.formatting.schemas import TemplateCreate, TemplateVersionCreate
from app.api_v1.plagiarism import service as plagiarism
from app.api_v1.stages import service as stages
from app.api_v1.stages import workflow
from app.api_v1.stages.schemas import StageDecision, StageSubmit, StageWrite
from app.api_v1.supervisor_groups import service as groups
from app.api_v1.supervisor_groups.schemas import GroupCreate
from app.api_v1.theses import service as theses
from app.api_v1.theses.schemas import ThesisCreate
from app.core.config import Settings
from app.core.models import Base
from tests.docx_helpers import image_docx
from tests.integration.test_documents import Workspace, save_payload
from tests.integration.test_documents import workspace as workspace
from tests.integration.test_stage_review import stage_plan

pytestmark = pytest.mark.integration


@contextmanager
def denied(status: int) -> Generator[None]:
    with pytest.raises(HTTPException) as error:
        yield
    assert error.value.status_code == status


async def persisted_state(session: AsyncSession) -> dict[str, list[tuple[object, ...]]]:
    state: dict[str, list[tuple[object, ...]]] = {}
    for table in Base.metadata.sorted_tables:
        rows = await session.execute(select(table).order_by(*table.primary_key.columns))
        state[table.name] = [tuple(row) for row in rows]
    return state


async def test_group_thesis_template_and_stage_commands(
    db_session: AsyncSession, workspace: Workspace
) -> None:
    actors = workspace.actors
    group_data = GroupCreate(name="Группа", academic_year=2026)
    thesis_data = ThesisCreate(
        student_id=actors.peer.id,
        title="Практика",
        start_date=date(2026, 1, 1),
        due_date=date(2027, 1, 1),
    )
    template_data = TemplateCreate(name="Шаблон группы", parameters=gost_parameters())
    version_data = TemplateVersionCreate(expected_version=1, parameters=template_data.parameters)
    stage_data = StageWrite(
        name="Глава", position=1, due_date=date(2026, 6, 1), expected_revision=1
    )
    thesis_id = UUID(workspace.thesis_id)
    template_id = UUID(workspace.template_id)
    before = await persisted_state(db_session)
    with denied(403):
        await groups.create_group(db_session, actors.student, group_data)
    with denied(403):
        await theses.create_thesis(db_session, actors.student, thesis_data)
    with pytest.raises(theses.StudentNotFoundError):
        await theses.create_thesis(db_session, actors.other, thesis_data)
    with denied(403):
        await templates.create_template(db_session, actors.student, template_data)
    for actor, status in ((actors.student, 403), (actors.other, 404)):
        with denied(status):
            await groups.add_student(db_session, actors.group.id, actor, actors.free.id)
        with denied(status):
            await templates.create_version(db_session, template_id, actor, version_data)
        with denied(status):
            await stages.write_stage(db_session, thesis_id, actor, stage_data)
    assert await persisted_state(db_session) == before

    group = await groups.create_group(db_session, actors.owner, group_data)
    membership = await groups.add_student(db_session, group.id, actors.owner, actors.free.id)
    assert membership.group_id == group.id and membership.student_id == actors.free.id
    assert (
        await theses.create_thesis(db_session, actors.owner, thesis_data)
    ).student_id == actors.peer.id
    template, _ = await templates.create_template(db_session, actors.owner, template_data)
    assert (
        await templates.create_version(db_session, template.id, actors.owner, version_data)
    ).number == 2
    thesis, plan = await stages.write_stage(db_session, thesis_id, actors.owner, stage_data)
    assert thesis.revision == 2 and [stage.name for stage in plan] == ["Глава"]


async def test_document_commands_check_student_and_ownership(
    db_session: AsyncSession, workspace: Workspace, integration_settings: Settings
) -> None:
    actors = workspace.actors
    document_id = UUID(workspace.document_id)
    template_id = UUID(workspace.template_version_id)
    lease = await documents.acquire_lease(db_session, document_id, actors.student, 600)
    lease_id = lease.lease_id
    data = DocumentSave.model_validate(save_payload(workspace))
    saved = await documents.save_document(db_session, document_id, actors.student, lease_id, data)
    snapshot = VersionCreate(expected_revision=saved.revision)
    version = await documents.create_version(
        db_session, document_id, actors.student, lease_id, snapshot
    )
    restore = RestoreRequest(expected_revision=saved.revision, version_id=version.id)
    formatting = FormattingApply(
        expected_revision=saved.revision, template_version_id=template_id, confirm_apply=True
    )
    source = image_docx()
    imported = convert_docx(source)
    first_image = imported.assets[0]
    image = NormalizedImage(first_image.data, first_image.width, first_image.height)
    before = await persisted_state(db_session)
    for actor, status in ((actors.owner, 403), (actors.peer, 404)):
        with denied(status):
            await documents.create_document(
                db_session, UUID(workspace.thesis_id), actor, template_id
            )
        with denied(status):
            await documents.acquire_lease(db_session, document_id, actor, 600)
        with denied(status):
            await documents.renew_lease(db_session, document_id, actor, lease_id, 600)
        with denied(status):
            await documents.release_lease(db_session, document_id, actor, lease_id)
        with denied(status):
            await documents.save_document(db_session, document_id, actor, lease_id, data)
        with denied(status):
            await documents.create_version(db_session, document_id, actor, lease_id, snapshot)
        with denied(status):
            await documents.restore_version(db_session, document_id, actor, lease_id, restore)
        with denied(status):
            await documents.create_image_asset(db_session, document_id, actor, lease_id, 2, image)
        with denied(status):
            await import_service.apply_import(
                db_session, document_id, actor, lease_id, 2, source, imported
            )
        with denied(status):
            await document_service.apply_formatting(
                db_session, document_id, actor, lease_id, formatting
            )
        with denied(status):
            await plagiarism.enqueue(db_session, version.id, actor, integration_settings)
    assert await persisted_state(db_session) == before
    student = actors.student
    renewed = await documents.renew_lease(db_session, document_id, student, lease_id, 600)
    assert renewed.holder_id == student.id
    check = await plagiarism.enqueue(
        db_session,
        version.id,
        student,
        integration_settings.model_copy(update={"plagiarism_enabled": True}),
    )
    assert check.version_id == version.id and check.requested_by_id == student.id
    asset = await documents.create_image_asset(db_session, document_id, student, lease_id, 2, image)
    assert asset.document_id == document_id
    restored, copy = await documents.restore_version(
        db_session, document_id, student, lease_id, restore
    )
    assert copy.restored_from_id == version.id
    formatting = formatting.model_copy(update={"expected_revision": restored.revision})
    formatted, _, _, _ = await document_service.apply_formatting(
        db_session, document_id, student, lease_id, formatting
    )
    _, imported_version, record = await import_service.apply_import(
        db_session, document_id, student, lease_id, formatted.revision, source, imported
    )
    assert record.version_id == imported_version.id and record.created_by_id == student.id
    await documents.release_lease(db_session, document_id, student, lease_id)


async def test_comments_and_workflow_commands(
    api_client: AsyncClient, db_session: AsyncSession, workspace: Workspace
) -> None:
    actors = workspace.actors
    stage_id = UUID((await stage_plan(api_client, workspace))[0])
    doc = UUID(workspace.document_id)
    lease = await documents.acquire_lease(db_session, doc, actors.student, 600)
    await documents.save_document(
        db_session,
        doc,
        actors.student,
        lease.lease_id,
        DocumentSave.model_validate(save_payload(workspace)),
    )
    submission = StageSubmit(expected_revision=2, expected_document_revision=2)
    before = await persisted_state(db_session)
    for actor, status in ((actors.owner, 403), (actors.peer, 404)):
        with denied(status):
            await workflow.submit(db_session, stage_id, actor, lease.lease_id, submission)
    assert await persisted_state(db_session) == before
    review = await workflow.submit(db_session, stage_id, actors.student, lease.lease_id, submission)
    version = review.stage.submitted_version_id
    assert version is not None
    decision = StageDecision(expected_revision=review.revision, submitted_version_id=version)
    annotation = CommentCreate(
        body="Уточнить",
        quote="Первая",
        anchor=CommentAnchor(block_id="0", offset_start=0, offset_end=6),
    )
    comment, _ = await comments.create_comment(db_session, version, actors.owner, annotation)
    before = await persisted_state(db_session)
    for actor, status in ((actors.student, 403), (actors.other, 404)):
        with denied(status):
            await workflow.decide(db_session, stage_id, actor, decision, "confirm")
        with denied(status):
            await workflow.decide(db_session, stage_id, actor, decision, "request-changes")
        with denied(status):
            await comments.create_comment(db_session, version, actor, annotation)
    for outsider in (actors.peer, actors.other):
        with denied(404):
            await comments.resolve_comment(db_session, comment.id, outsider, 1)
    assert await persisted_state(db_session) == before
    assert (
        await comments.resolve_comment(db_session, comment.id, actors.student, 1)
    ).status == "resolved"
    changes = await workflow.decide(db_session, stage_id, actors.owner, decision, "request-changes")
    resume = decision.model_copy(update={"expected_revision": changes.revision})
    before = await persisted_state(db_session)
    for actor, status in ((actors.owner, 403), (actors.peer, 404)):
        with denied(status):
            await workflow.decide(db_session, stage_id, actor, resume, "resume")
    assert await persisted_state(db_session) == before
    resumed = await workflow.decide(db_session, stage_id, actors.student, resume, "resume")
    assert resumed.stage.status == "in_progress"
