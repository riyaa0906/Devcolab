import json

import httpx
import pytest
from pydantic import SecretStr

from app.review.contracts import Failure, ProviderName
from app.review.providers import ProviderError, RestProvider


@pytest.mark.parametrize(
    "name,strict", [("gemini", True), ("groq", True), ("groq", False)]
)
@pytest.mark.asyncio
async def test_native_request_and_usage(name: ProviderName, strict: bool) -> None:
    def reply(request: httpx.Request) -> httpx.Response:
        data = json.loads(request.content)
        assert "synthetic-value" not in str(
            request.url
        ) and "synthetic-value" not in str(data)
        if name == "gemini":
            assert request.headers["x-goog-api-key"] == "synthetic-value"
            assert data["systemInstruction"]["parts"][0]["text"] == "instructions"
            assert data["contents"][0]["parts"][0]["text"] == "source"
            assert data["generationConfig"]["responseMimeType"] == "application/json"
            assert data["generationConfig"]["maxOutputTokens"] == 512
            return httpx.Response(
                200,
                json={
                    "candidates": [
                        {"finishReason": "STOP", "content": {"parts": [{"text": "{}"}]}}
                    ],
                    "usageMetadata": {
                        "promptTokenCount": 12,
                        "candidatesTokenCount": 3,
                    },
                },
            )
        assert request.headers["authorization"] == "Bearer synthetic-value"
        assert data["max_completion_tokens"] == 512
        assert data["response_format"]["type"] == (
            "json_schema" if strict else "json_object"
        )
        assert data["messages"] == [
            {"role": "system", "content": "instructions"},
            {"role": "user", "content": "source"},
        ]
        return httpx.Response(
            200,
            json={
                "choices": [{"finish_reason": "stop", "message": {"content": "{}"}}],
                "usage": {"prompt_tokens": 12, "completion_tokens": 3},
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
        result = await RestProvider(
            name, "model", SecretStr("synthetic-value"), client, strict
        ).generate(
            "instructions",
            "source",
            512,
        )
    assert (result.text, result.input_tokens, result.output_tokens) == ("{}", 12, 3)


@pytest.mark.parametrize(
    "status,code",
    [
        (401, "AUTHENTICATION"),
        (403, "AUTHENTICATION"),
        (429, "RATE_LIMIT"),
        (503, "UNAVAILABLE"),
        (504, "TIMEOUT"),
        (400, "INVALID_REQUEST"),
        (200, "MALFORMED_OUTPUT"),
    ],
)
@pytest.mark.asyncio
async def test_status_classification_is_redacted(status: int, code: Failure) -> None:
    transport = httpx.MockTransport(
        lambda request: httpx.Response(
            status,
            text="synthetic upstream details",
            headers={"Retry-After": "3"},
        )
    )
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(ProviderError) as error:
            await RestProvider(
                "gemini", "model", SecretStr("synthetic-value"), client
            ).generate("", "", 512)
    assert str(error.value) == code
    assert error.value.retry_after == (3 if status == 429 else None)


@pytest.mark.parametrize(
    "name,body,code",
    [
        ("gemini", {"promptFeedback": {"blockReason": "SAFETY"}}, "REFUSAL"),
        ("groq", {"choices": [{"finish_reason": "content_filter"}]}, "REFUSAL"),
        ("groq", {"choices": []}, "MALFORMED_OUTPUT"),
        (
            "gemini",
            {"candidates": [{"finishReason": "MAX_TOKENS"}]},
            "MALFORMED_OUTPUT",
        ),
    ],
)
@pytest.mark.asyncio
async def test_sanitized_body_failures(
    name: ProviderName, body: object, code: Failure
) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=body))
    ) as client:
        with pytest.raises(ProviderError, match=f"^{code}$"):
            await RestProvider(
                name, "model", SecretStr("synthetic-value"), client
            ).generate("", "", 512)


@pytest.mark.asyncio
async def test_transport_timeout() -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("upstream sensitive details")

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout)) as client:
        with pytest.raises(ProviderError, match="^TIMEOUT$"):
            await RestProvider(
                "groq", "model", SecretStr("synthetic-value"), client
            ).generate("", "", 512)


@pytest.mark.parametrize(
    "payload,code",
    [
        ({"error": {"details": [{"reason": "API_KEY_INVALID"}]}}, "AUTHENTICATION"),
        ({"error": {"code": "content_policy_violation"}}, "REFUSAL"),
    ],
)
@pytest.mark.asyncio
async def test_structured_permanent_error(payload: object, code: Failure) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(400, json=payload))
    ) as client:
        with pytest.raises(ProviderError, match=f"^{code}$"):
            await RestProvider(
                "gemini", "model", SecretStr("synthetic-value"), client
            ).generate("", "", 512)


def test_strict_native_schema_preserves_nested_required_fields() -> None:
    from app.review.providers import native_schema

    schema = native_schema(strict=True)
    for node in (schema, schema["properties"]["findings"]["items"]):
        assert node["additionalProperties"] is False
        assert set(node["required"]) == set(node["properties"])
    finding = schema["properties"]["findings"]["items"]
    assert finding["properties"]["fileId"] == {"type": "string"}
    assert finding["properties"]["startLine"] == {"type": "integer"}
    assert "$ref" not in json.dumps(schema)


@pytest.mark.parametrize(
    "name,model,body,finish",
    [
        (
            "groq",
            "openai/gpt-oss-20b",
            {
                "choices": [
                    {
                        "finish_reason": "length",
                        "message": {"content": "{", "reasoning": "never emit"},
                    }
                ],
                "usage": {
                    "completion_tokens": 512,
                    "completion_tokens_details": {"reasoning_tokens": 480},
                },
            },
            "length",
        ),
        (
            "gemini",
            "gemini-3.8-flash",
            {
                "candidates": [
                    {
                        "finishReason": "MAX_TOKENS",
                        "content": {"parts": [{"thought": True, "text": "never emit"}]},
                    }
                ],
                "usageMetadata": {"thoughtsTokenCount": 480},
            },
            "MAX_TOKENS",
        ),
    ],
)
@pytest.mark.asyncio
async def test_reasoning_controls_and_truncation(
    name: ProviderName, model: str, body: object, finish: str
) -> None:
    def reply(request: httpx.Request) -> httpx.Response:
        data = json.loads(request.content)
        if name == "groq":
            assert (
                data["reasoning_effort"] == "low" and data["include_reasoning"] is False
            )
        else:
            assert data["generationConfig"]["thinkingConfig"] == {
                "thinkingLevel": "low"
            }
        return httpx.Response(200, json=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
        with pytest.raises(ProviderError) as error:
            await RestProvider(
                name, model, SecretStr("synthetic-value"), client
            ).generate("", "", 512)
    assert error.value.code == "MALFORMED_OUTPUT"
    info = error.value.diagnostic
    assert (
        info["finishReason"] == finish
        and info["truncated"] is True
        and info["reasoningTokens"] == 480
    )
    assert "never emit" not in json.dumps(info)


@pytest.mark.asyncio
async def test_groq_uses_final_content_and_excludes_reasoning() -> None:
    body = {
        "choices": [
            {
                "finish_reason": "stop",
                "message": {"content": '{"findings":[]}', "reasoning": "never emit"},
            }
        ]
    }
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=body))
    ) as client:
        result = await RestProvider(
            "groq", "openai/gpt-oss-20b", SecretStr("synthetic-value"), client
        ).generate("", "", 512)
    assert result.text == '{"findings":[]}'
    assert "never emit" not in json.dumps(result.diagnostic)


@pytest.mark.asyncio
async def test_provider_defaults_are_opt_in_and_fallback_is_explicit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.config import Settings
    from app.review.providers import configured_providers

    for key in (
        "AI_PRIMARY_PROVIDER",
        "AI_FALLBACK_PROVIDER",
        "AI_LIVE_ENABLED",
        "AI_LIVE_TEST_ENABLED",
        "GROQ_MODEL",
        "GEMINI_MODEL",
    ):
        monkeypatch.delenv(key, raising=False)
    settings = Settings(_env_file=None)
    assert settings.primary_provider == "groq"
    assert settings.groq_model == "openai/gpt-oss-20b"
    assert settings.gemini_model == "gemini-3.1-flash-lite"
    assert settings.fallback_provider is None
    assert not settings.live_enabled and not settings.live_test_enabled

    monkeypatch.setenv("AI_FALLBACK_PROVIDER", "gemini")
    monkeypatch.setenv("GROQ_API_KEY", "synthetic-value")
    settings = Settings(_env_file=None)
    assert settings.fallback_provider == "gemini"
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: pytest.fail("unexpected network"))
    ) as client:
        assert configured_providers(settings, client) == {}
