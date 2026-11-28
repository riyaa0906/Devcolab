from typing import Literal, TypedDict

from fastapi import FastAPI

app = FastAPI(title="DevColab AI Service")


class HealthResponse(TypedDict):
    status: Literal["ok"]
    service: Literal["ai-service"]


@app.get("/health")
async def health() -> HealthResponse:
    return {"status": "ok", "service": "ai-service"}
