import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.api_v1.router import router
from app.core.config import Settings, load_settings
from app.core.database import create_engine, create_session_factory
from app.core.http_security import SecurityMiddleware


def create_app(settings: Settings | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncGenerator[dict[str, object], None]:
        logging.getLogger("uvicorn.access").disabled = True
        configuration = settings if settings is not None else load_settings()
        engine = create_engine(configuration)
        try:
            yield {
                "settings": configuration,
                "session_factory": create_session_factory(engine),
            }
        finally:
            await engine.dispose()

    application = FastAPI(title="Норма API", version="0.1.0", lifespan=lifespan)

    application.add_middleware(SecurityMiddleware)
    application.state.document_workers = set()

    @application.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        if isinstance(exc.body, bytes):
            media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
            if media_type != "application/json" and not (
                media_type.startswith("application/") and media_type.endswith("+json")
            ):
                return JSONResponse(
                    status_code=415, content={"detail": "Expected application/json"}
                )
        # FastAPI's default error body echoes rejected inputs, including passwords.
        return JSONResponse(
            status_code=422,
            content={
                "detail": [
                    {"loc": error["loc"], "msg": error["msg"], "type": error["type"]}
                    for error in exc.errors()
                ]
            },
        )

    application.include_router(router)
    return application


app = create_app()
