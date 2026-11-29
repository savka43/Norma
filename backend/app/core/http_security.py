import logging
from typing import Any
from uuid import uuid4

from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger("uvicorn.error.norma.security")
MAX_REQUEST_BYTES = 10 * 1024 * 1024


class SecurityMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = uuid4().hex
        headers = Headers(scope=scope)
        received = 0
        started = False

        async def bounded_receive() -> Message:
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > MAX_REQUEST_BYTES:
                raise HTTPException(413, "Request body exceeds 10 MiB")
            return message

        async def secure_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                status: int = message["status"]
                response_headers = MutableHeaders(scope=message)
                response_headers["X-Request-ID"] = request_id
                response_headers["X-Content-Type-Options"] = "nosniff"
                response_headers["Referrer-Policy"] = "no-referrer"
                response_headers["X-Frame-Options"] = "DENY"
                if scope["path"].startswith("/api/"):
                    response_headers["Cache-Control"] = "no-store"
                if status == 401:
                    response_headers["WWW-Authenticate"] = 'APIKey realm="norma_session"'
                record_security_event(scope, status, request_id)
            await send(message)

        length = headers.get("content-length")
        try:
            if length is not None and (
                not length.isascii() or not length.isdecimal() or len(length) > 20
            ):
                raise HTTPException(400, "Invalid Content-Length")
            if length is not None and int(length) > MAX_REQUEST_BYTES:
                raise HTTPException(413, "Request body exceeds 10 MiB")
            if headers.get("content-encoding", "identity").lower() != "identity":
                raise HTTPException(415, "Encoded request bodies are not supported")
            await self.app(scope, bounded_receive, secure_send)
        except HTTPException as exc:
            if started:
                raise
            await JSONResponse(
                {"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers
            )(scope, receive, secure_send)
        except Exception as exc:
            logger.error(
                "request_error request_id=%s error_type=%s", request_id, type(exc).__name__
            )
            if started:
                raise
            await JSONResponse({"detail": "Internal server error"}, status_code=500)(
                scope, receive, secure_send
            )


def record_security_event(scope: Scope, status: int, request_id: str) -> None:
    operation = getattr(scope.get("endpoint"), "__name__", "unmatched")
    state: dict[str, Any] = scope.get("state", {})
    if operation in {"login", "logout", "register"}:
        event = operation
    elif status in {401, 403, 404, 429}:
        event = "access_denied"
    else:
        return
    logger.info(
        "security_event=%s operation=%s status=%d actor=%s request_id=%s",
        event,
        operation,
        status,
        state.get("actor_id") or "-",
        request_id,
    )
