"""Run the real HTTP application and graph with a deterministic provider."""

import asyncio
import json
import os
import socket

import uvicorn
from pydantic import SecretStr

from app.config import Settings
from app.main import create_app
from app.review.agents import TASKS
from app.review.contracts import Agent, ProviderName
from app.review.providers import Generation, ProviderError
from app.review.workflow import Workflow


class FixtureProvider:
    name: ProviderName = "groq"
    model = "deterministic-fixture"

    def __init__(self, delay: float = 0.12) -> None:
        self.delay = delay

    async def generate(self, system: str, source: str, tokens: int) -> Generation:
        if tokens != 768:
            raise ProviderError("INVALID_REQUEST")
        files = json.loads(source)["files"]
        file = next((item for item in files if item["language"] == "python"), files[0])
        contents = "\n".join(file["lines"])
        await asyncio.sleep(self.delay)
        if "all-fail" in contents or (
            "partial" in contents and system.startswith(TASKS[Agent.SECURITY_ANALYSIS])
        ):
            raise ProviderError("UNAVAILABLE")
        finding = {
            "fileId": file["fileId"],
            "version": file["version"],
            "category": "logic",
            "severity": "MEDIUM",
            "title": "Deterministic review",
            "explanation": "Reviewed exact source: " + contents,
            "remediation": "Check the example.",
            "startLine": 1,
            "endLine": 1,
        }
        return Generation(
            json.dumps({"findings": [] if "empty" in contents else [finding]}), 120, 60
        )


def main() -> None:
    settings = Settings(
        _env_file=None,
        primary_provider="groq",
        live_enabled=False,
        internal_secret=SecretStr(os.environ["DEVCOLAB_WORKER_TEST_SECRET"]),
    )
    if os.environ.get("DEVCOLAB_WORKER_TEST_MODE") == "live":
        local = Settings()
        if (
            not local.live_enabled
            or not local.live_test_enabled
            or not local.groq_api_key
        ):
            raise RuntimeError("Live smoke settings are incomplete")
        settings = settings.model_copy(
            update={
                "live_enabled": True,
                "groq_api_key": local.groq_api_key,
                "groq_model": "openai/gpt-oss-20b",
                "max_attempts": 1,
            }
        )
        app = create_app(settings)
    else:
        delay = (
            3.25 if os.environ.get("DEVCOLAB_WORKER_TEST_MODE") == "browser" else 0.12
        )
        app = create_app(settings, Workflow(settings, {"groq": FixtureProvider(delay)}))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        print(listener.getsockname()[1], flush=True)
        server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
