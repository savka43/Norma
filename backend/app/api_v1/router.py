from fastapi import APIRouter, Depends

from app.api_v1.auth.dependencies import get_current_user
from app.api_v1.auth.views import account_router
from app.api_v1.auth.views import router as auth_router
from app.api_v1.comments.views import router as comments_router
from app.api_v1.documents.diff_views import router as document_diff_router
from app.api_v1.documents.import_views import router as document_import_router
from app.api_v1.documents.views import router as documents_router
from app.api_v1.formatting.document_views import router as document_formatting_router
from app.api_v1.formatting.views import router as formatting_router
from app.api_v1.health.views import router as health_router
from app.api_v1.plagiarism.views import router as plagiarism_router
from app.api_v1.stages.views import router as stages_router
from app.api_v1.supervisor_groups.views import router as groups_router
from app.api_v1.theses.views import router as theses_router
from app.api_v1.users.views import router as users_router

router = APIRouter(prefix="/api/v1")
router.include_router(health_router)
router.include_router(auth_router)

protected = APIRouter(dependencies=[Depends(get_current_user)])
protected.include_router(account_router)
protected.include_router(groups_router)
protected.include_router(users_router)
protected.include_router(theses_router)
protected.include_router(stages_router)
protected.include_router(formatting_router)
protected.include_router(documents_router)
protected.include_router(document_import_router)
protected.include_router(document_formatting_router)
protected.include_router(document_diff_router)
protected.include_router(comments_router)
protected.include_router(plagiarism_router)
router.include_router(protected)
