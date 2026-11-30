import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.config import Settings
from app.main import BODY_LIMIT, create_app
from app.review.agents import TASKS
from app.review.contracts import Agent
from app.review.providers import Generation, ProviderError
from app.review.workflow import Workflow

from .test_workflow import EMPTY, Fake, make_request

SECRET = "synthetic-internal-test-value-only"
AUTH = {"Authorization": f"Bearer {SECRET}"}
URL = "/internal/v1/reviews/execute"


@pytest.mark.parametrize(
    "case,status",
    [
        ("missing-auth", 401),
        ("incorrect-auth", 401),
        ("bad-body", 422),
        ("no-provider", 503),
        ("too-large", 413),
        ("wrong-content-type", 415),
    ],
)
def test_http_boundaries(case: str, status: int) -> None:
    settings = Settings(
        _env_file=None, internal_secret=SecretStr(SECRET), live_enabled=False
    )
    with TestClient(create_app(settings)) as client:
        if case == "too-large":
            response = client.post(
                URL,
                headers={**AUTH, "Content-Type": "application/json"},
                content=" " * (BODY_LIMIT + 1),
            )
        elif case == "wrong-content-type":
            response = client.post(URL, headers=AUTH, content="text")
        else:
            headers = {} if case == "missing-auth" else AUTH
            if case == "incorrect-auth":
                headers = {"Authorization": "Bearer incorrect"}
            payload = (
                {"source": "synthetic rejected input"}
                if case == "bad-body"
                else make_request().model_dump(mode="json")
            )
            response = client.post(URL, headers=headers, json=payload)
        assert response.status_code == status
        assert "synthetic rejected input" not in response.text


def test_health_remains_available() -> None:
    with TestClient(
        create_app(Settings(_env_file=None, primary_provider="gemini"))
    ) as client:
        assert client.get("/health").json() == {"status": "ok", "service": "ai-service"}


@pytest.mark.parametrize("partial", [False, True])
def test_authenticated_execution(partial: bool) -> None:
    async def handle(system: str, source: str) -> Generation:
        if partial and system.startswith(TASKS[Agent.SECURITY_ANALYSIS]):
            raise ProviderError("REFUSAL")
        return EMPTY

    settings = Settings(
        _env_file=None, primary_provider="gemini", internal_secret=SecretStr(SECRET)
    )
    runner = Workflow(settings, {"gemini": Fake(handle)})
    request = make_request()
    with TestClient(create_app(settings, runner)) as client:
        response = client.post(URL, headers=AUTH, json=request.model_dump(mode="json"))
    assert response.status_code == 200
    body = response.json()
    assert body["executionId"] == str(request.executionId)
    assert body["status"] == ("PARTIAL" if partial else "COMPLETED")
    assert len(body["agents"]) == 4
    assert set(body["severityCounts"].values()) == {0}


def test_openapi_describes_snapshot_schema() -> None:
    with TestClient(
        create_app(Settings(_env_file=None, primary_provider="gemini"))
    ) as client:
        document = client.get("/openapi.json").json()
    operation = document["paths"][URL]["post"]
    schema = operation["requestBody"]["content"]["application/json"]["schema"]
    assert operation["security"] == [{"InternalBearer": []}]
    assert schema["$ref"] == "#/components/schemas/ReviewRequest"
    assert {"ReviewRequest", "Snapshot", "ReviewResult"} <= document["components"][
        "schemas"
    ].keys()
