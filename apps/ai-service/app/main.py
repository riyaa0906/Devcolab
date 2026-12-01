import asyncio
import hmac
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal, TypedDict

import httpx
from fastapi import FastAPI, HTTPException, Request
from pydantic import ValidationError
from starlette.requests import ClientDisconnect

from .config import Settings
from .review.contracts import ReviewRequest, ReviewResult
from .review.providers import ProviderError, configured_providers
from .review.telemetry import observe_progress
from .review.workflow import Workflow

BODY_LIMIT = 320_000


class HealthResponse(TypedDict):
    status: Literal["ok"]
    service: Literal["ai-service"]


def create_app(
    settings: Settings | None = None, workflow: Workflow | None = None
) -> FastAPI:
    settings = settings or Settings()
    slots = asyncio.Semaphore(settings.max_reviews)

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        async with httpx.AsyncClient(
            timeout=settings.attempt_timeout,
            follow_redirects=False,
            trust_env=False,
            limits=httpx.Limits(max_connections=settings.max_provider_requests),
        ) as client:
            application.state.workflow = workflow or Workflow(
                settings, configured_providers(settings, client)
            )
            yield

    application = FastAPI(title="DevColab AI Service", lifespan=lifespan)

    @application.get("/health")
    async def health() -> HealthResponse:
        return {"status": "ok", "service": "ai-service"}

    @application.post(
        "/internal/v1/reviews/execute",
        openapi_extra={
            "security": [{"InternalBearer": []}],
            "requestBody": {
                "required": True,
                "content": {
                    "application/json": {
                        "schema": {"$ref": "#/components/schemas/ReviewRequest"}
                    },
                },
            },
        },
    )
    async def execute(request: Request) -> ReviewResult:
        secret = settings.internal_secret
        authorization = request.headers.get("authorization", "")
        expected = f"Bearer {secret.get_secret_value()}" if secret else ""
        if not expected or not hmac.compare_digest(
            authorization.encode(), expected.encode()
        ):
            raise HTTPException(
                401, "UNAUTHORIZED", headers={"WWW-Authenticate": "Bearer"}
            )
        if (
            request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            != "application/json"
        ):
            raise HTTPException(415, "EXPECTED_JSON")
        if slots.locked():
            raise HTTPException(503, "REVIEW_CAPACITY")
        async with slots:
            try:
                async with asyncio.timeout(5):
                    body = bytearray()
                    async for chunk in request.stream():
                        if len(body) + len(chunk) > BODY_LIMIT:
                            raise HTTPException(413, "BODY_TOO_LARGE")
                        body.extend(chunk)
            except TimeoutError:
                raise HTTPException(408, "REQUEST_TIMEOUT") from None
            except ClientDisconnect:
                raise HTTPException(400, "CLIENT_DISCONNECTED") from None
            try:
                payload = ReviewRequest.model_validate_json(body)
            except ValidationError:
                raise HTTPException(422, "INVALID_REVIEW_REQUEST") from None

            runner: Workflow = request.app.state.workflow

            async def wait_for_disconnect() -> None:
                while (await request.receive())["type"] != "http.disconnect":
                    pass

            execution = asyncio.create_task(
                runner.execute(
                    payload, observe_progress if settings.review_log_json else None
                )
            )
            disconnected = asyncio.create_task(wait_for_disconnect())
            try:
                await asyncio.wait(
                    (execution, disconnected), return_when=asyncio.FIRST_COMPLETED
                )
                if not execution.done():
                    raise HTTPException(400, "CLIENT_DISCONNECTED")
                return execution.result()
            except ProviderError as error:
                if error.code == "INPUT_LIMIT":
                    raise HTTPException(413, error.code) from None
                raise HTTPException(503, "PROVIDER_UNCONFIGURED") from None
            finally:
                for task in (execution, disconnected):
                    task.cancel()
                await asyncio.gather(execution, disconnected, return_exceptions=True)

    build_openapi = application.openapi

    def openapi() -> dict[str, object]:
        document = build_openapi()
        components = document.setdefault("components", {})
        components.setdefault("securitySchemes", {})["InternalBearer"] = {
            "type": "http",
            "scheme": "bearer",
        }
        schemas = components.setdefault("schemas", {})
        payload = ReviewRequest.model_json_schema(
            ref_template="#/components/schemas/{model}"
        )
        schemas.update(payload.pop("$defs", {}))
        schemas["ReviewRequest"] = payload
        return document

    application.openapi = openapi  # type: ignore[method-assign]
    return application


app = create_app()
