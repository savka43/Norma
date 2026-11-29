import re
from collections.abc import Iterator
from typing import NamedTuple
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api_v1.auth.dependencies import get_current_user
from app.api_v1.documents.docx_import import DOCX_MEDIA_TYPE
from app.api_v1.documents.lexical import LexicalContent
from app.api_v1.stages import workflow
from app.api_v1.stages.schemas import StageDecision
from app.core.models import StageEvent, StageStatus, Thesis, ThesisStage
from app.main import create_app
from tests.docx_helpers import image_docx
from tests.integration.actors import authenticate
from tests.integration.test_documents import Workspace, acquire
from tests.integration.test_documents import workspace as workspace
from tests.integration.test_stage_review import stage_plan, submit

pytestmark = pytest.mark.integration

PUBLIC_API = {
    ("GET", "/api/v1/health"),
    ("GET", "/api/v1/health/ready"),
    ("POST", "/api/v1/auth/register"),
    ("POST", "/api/v1/auth/login"),
    ("POST", "/api/v1/auth/logout"),
}
DOCS = {"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"}


def dependency_tree(node: Dependant) -> Iterator[Dependant]:
    yield node
    for child in node.dependencies:
        yield from dependency_tree(child)


def registered_api() -> Iterator[tuple[str, str, Dependant]]:
    app = create_app()
    assert not app.dependency_overrides
    for route in iter_route_contexts(app.routes):
        if not isinstance(route.original_route, APIRoute):
            assert route.path in DOCS and route.methods == {"GET", "HEAD"}
            continue
        assert route.path and route.methods
        for method in sorted(route.methods):
            yield method, route.path, route.dependant


def test_private_routes_inherit_session_validation() -> None:
    public = {
        (method, path)
        for method, path, root in registered_api()
        if not any(node.call is get_current_user for node in dependency_tree(root))
    }
    assert public == PUBLIC_API
    for method, path, root in registered_api():
        if (method, path) not in PUBLIC_API:
            assert any(
                child.call is get_current_user and child.name is None for child in root.dependencies
            ), (method, path)


@pytest.mark.parametrize(
    "method,path",
    [(m, p) for m, p, _ in registered_api() if (m, p) not in PUBLIC_API],
)
async def test_anonymous_request_returns_only_auth_error(
    api_client: AsyncClient, method: str, path: str
) -> None:
    path = re.sub(r"\{\w+\}", lambda _: str(uuid4()), path)
    response = await api_client.request(method, path)
    assert response.status_code == 401
    assert response.json() == {"detail": "Authentication required"}


class ReviewState(NamedTuple):
    revision: int
    status: StageStatus
    version_id: UUID | None
    events: frozenset[UUID]


async def review_state(session: AsyncSession, stage_id: UUID) -> ReviewState:
    row = (
        await session.execute(
            select(Thesis.revision, ThesisStage.status, ThesisStage.submitted_version_id)
            .join(ThesisStage, ThesisStage.thesis_id == Thesis.id)
            .where(ThesisStage.id == stage_id)
        )
    ).one()
    events = await session.scalars(select(StageEvent.id).where(StageEvent.stage_id == stage_id))
    return ReviewState(row[0], row[1], row[2], frozenset(events))


async def test_review_decision_is_scoped_and_denials_preserve_state(
    api_client: AsyncClient, db_session: AsyncSession, workspace: Workspace
) -> None:
    stage = (await stage_plan(api_client, workspace))[0]
    submitted = await submit(api_client, stage, await acquire(api_client, workspace), 2)
    before = await review_state(db_session, UUID(stage))
    decision = {
        "expected_revision": submitted["revision"],
        "submitted_version_id": str(before.version_id),
    }
    path = f"/api/v1/stages/{stage}/confirm"
    actors = workspace.actors
    for actor, status, message in (
        (actors.student, 403, "Supervisor role required"),
        (actors.peer, 403, "Supervisor role required"),
        (actors.other, 404, "Stage not found"),
    ):
        authenticate(api_client, actors, actor)
        response = await api_client.post(path, json=decision)
        assert response.status_code == status
        assert response.json() == {"detail": message}
        assert await review_state(db_session, UUID(stage)) == before
    authenticate(api_client, actors, actors.owner)
    assert (await api_client.post(path, json=decision)).status_code == 200
    after = await review_state(db_session, UUID(stage))
    assert after[:3] == (4, "completed", before.version_id)
    assert len(after.events) == len(before.events) + 1


async def test_service_rejects_foreign_review_context(
    api_client: AsyncClient, db_session: AsyncSession, workspace: Workspace
) -> None:
    stage = UUID((await stage_plan(api_client, workspace))[0])
    before = await review_state(db_session, stage)
    with pytest.raises(HTTPException) as denied:
        await workflow.lock_context(db_session, stage, workspace.actors.other, 2)
    assert denied.value.status_code == 404
    assert await review_state(db_session, stage) == before


async def test_service_rejects_wrong_decision_role_before_state_validation(
    api_client: AsyncClient, db_session: AsyncSession, workspace: Workspace
) -> None:
    stage = UUID((await stage_plan(api_client, workspace))[0])
    before = await review_state(db_session, stage)
    # An unsubmitted stage cannot transition. Distinguish access denial from a state conflict.
    with pytest.raises(HTTPException) as denied:
        await workflow.decide(
            db_session,
            stage,
            workspace.actors.student,
            StageDecision(expected_revision=2, submitted_version_id=uuid4()),
            "confirm",
        )
    assert await review_state(db_session, stage) == before
    assert denied.value.status_code in {403, 404}, "Decision reached business-state validation"


async def test_import_reads_disclose_only_authorized_content(
    api_client: AsyncClient,
    workspace: Workspace,
) -> None:
    source = image_docx()
    doc = f"/api/v1/documents/{workspace.document_id}"
    lease = await acquire(api_client, workspace)
    imported = await api_client.post(
        f"{doc}/import?expected_revision=1&confirm_replace=true",
        headers={**lease, "Content-Type": DOCX_MEDIA_TYPE},
        content=source,
    )
    assert imported.status_code == 201
    record = imported.json()
    (asset,) = LexicalContent.model_validate(record["document"]["content"]).image_ids()
    paths = [
        f"{doc}/imports/{record['import_record']['id']}/source",
        f"{doc}/assets/{asset}",
        f"/api/v1/document-versions/{record['version']['id']}",
    ]
    actors = workspace.actors
    for participant in (actors.student, actors.owner):
        authenticate(api_client, actors, participant)
        original, image, version = [await api_client.get(path) for path in paths]
        assert original.status_code == image.status_code == version.status_code == 200
        assert original.content == source and image.content.startswith(b"\x89PNG")
        assert version.json()["content"] == record["version"]["content"]
    for unrelated in (actors.peer, actors.other, actors.outsider):
        authenticate(api_client, actors, unrelated)
        for path in paths:
            denied = await api_client.get(path)
            assert denied.status_code == 404
            assert denied.json() == {
                "detail": "Document version not found" if path == paths[2] else "Document not found"
            }
            assert "content-disposition" not in denied.headers
