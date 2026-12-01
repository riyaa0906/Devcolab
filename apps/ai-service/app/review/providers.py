import json
import math
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any, Protocol

import httpx
from pydantic import SecretStr

from ..config import Settings
from .contracts import DraftOutput, Failure, ProviderName


class ProviderError(Exception):
    def __init__(
        self, code: Failure, retry_after: float | None = None, **diagnostic: object
    ) -> None:
        super().__init__(code)
        self.code = code
        self.retry_after = retry_after
        self.diagnostic = diagnostic


@dataclass(frozen=True)
class Generation:
    text: str
    input_tokens: int | None
    output_tokens: int | None
    model: str | None = None
    diagnostic: dict[str, object] | None = None


class Provider(Protocol):
    @property
    def name(self) -> ProviderName: ...
    @property
    def model(self) -> str: ...

    async def generate(self, system: str, source: str, tokens: int) -> Generation: ...


def native_schema(*, strict: bool) -> dict[str, Any]:
    raw = DraftOutput.model_json_schema()

    # Use the portable subset of JSON Schema. Local validation enforces all bounds.
    def simplify(value: Any) -> Any:
        if isinstance(value, list):
            return [simplify(item) for item in value]
        if isinstance(value, dict):
            if "$ref" in value:
                return simplify(raw["$defs"][value["$ref"].rsplit("/", 1)[-1]])
            return {
                key: {name: simplify(item) for name, item in child.items()}
                if key == "properties"
                else simplify(child)
                for key, child in value.items()
                if key in {"type", "properties", "required", "items", "enum"}
                or (strict and key == "additionalProperties")
            }
        return value

    schema: dict[str, Any] = simplify(raw)
    return schema


def usage(value: Any) -> int | None:
    return value if type(value) is int and value >= 0 else None


def reported_model(value: Any) -> str | None:
    if isinstance(value, str) and re.fullmatch(
        r"[a-zA-Z0-9_.-]{1,100}(?:/[a-zA-Z0-9_.-]{1,100})?", value
    ):
        return value
    return None


def retry_delay(value: str) -> float | None:
    try:
        delay = float(value)
    except ValueError:
        try:
            timestamp = parsedate_to_datetime(value)
            if timestamp.tzinfo is None:
                return None
            return max(0.0, (timestamp - datetime.now(UTC)).total_seconds())
        except (ValueError, OverflowError, TypeError):
            return None
    return delay if math.isfinite(delay) and delay >= 0 else None


def classify_bad_request(body: bytearray) -> Failure:
    try:
        error = json.loads(body)["error"]
        if error.get("code") in {"content_policy_violation", "content_filter"}:
            return "REFUSAL"
        if any(
            isinstance(detail, dict) and detail.get("reason") == "API_KEY_INVALID"
            for detail in error.get("details", [])
        ):
            return "AUTHENTICATION"
    except (AttributeError, KeyError, TypeError, ValueError):
        pass
    return "INVALID_REQUEST"


REFUSALS = {
    "SAFETY",
    "RECITATION",
    "BLOCKLIST",
    "PROHIBITED_CONTENT",
    "SPII",
    "IMAGE_SAFETY",
    "MODEL_ARMOR",
    "content_filter",
}
FINISH_REASONS = REFUSALS | {
    "STOP",
    "stop",
    "length",
    "MAX_TOKENS",
    "tool_calls",
    "OTHER",
}


def bad_request_marker(body: bytearray) -> str | None:
    try:
        error = json.loads(body)["error"]
        code = error.get("code")
        if code in (
            "json_validate_failed",
            "structured_outputs_invalid_schema",
            "content_policy_violation",
            "content_filter",
            "model_not_found",
        ):
            return str(code)
        # Upstream may include the invalid payload in its message. Inspect locally only.
        message = error.get("message")
        if isinstance(message, str):
            lower = message.lower()
            if "schema" in lower and ("invalid" in lower or "unsupported" in lower):
                return "SCHEMA_REJECTED"
    except (AttributeError, KeyError, TypeError, ValueError, RecursionError):
        pass
    return None


@dataclass(frozen=True)
class RestProvider:
    name: ProviderName
    model: str
    key: SecretStr
    client: httpx.AsyncClient
    strict: bool = True
    baseline_reasoning: bool = False

    async def generate(self, system: str, source: str, tokens: int) -> Generation:
        payload: dict[str, Any]
        if self.name == "gemini":
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:generateContent"
            headers = {"x-goog-api-key": self.key.get_secret_value()}
            payload = {
                "systemInstruction": {"parts": [{"text": system}]},
                "contents": [{"role": "user", "parts": [{"text": source}]}],
                "generationConfig": {
                    "responseMimeType": "application/json",
                    "responseJsonSchema": native_schema(strict=False),
                    "maxOutputTokens": tokens,
                },
            }
        else:
            url = "https://api.groq.com/openai/v1/chat/completions"
            headers = {"Authorization": f"Bearer {self.key.get_secret_value()}"}
            response_format: dict[str, Any] = {"type": "json_object"}
            if self.strict:
                response_format = {
                    "type": "json_schema",
                    "json_schema": {
                        "name": "review",
                        "strict": True,
                        "schema": native_schema(strict=True),
                    },
                }
            payload = {
                "model": self.model,
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": source},
                ],
                "max_completion_tokens": tokens,
                "response_format": response_format,
            }
        if not self.baseline_reasoning:
            if self.name == "gemini" and self.model == "gemini-3.8-flash":
                payload["generationConfig"]["thinkingConfig"] = {"thinkingLevel": "low"}
            if self.name == "groq" and self.model in {
                "openai/gpt-oss-20b",
                "openai/gpt-oss-120b",
            }:
                payload.update(reasoning_effort="low", include_reasoning=False)
        status: int | None = None
        quota: dict[str, int] = {}
        try:
            async with self.client.stream(
                "POST", url, headers=headers, json=payload
            ) as response:
                status = response.status_code
                if self.name == "groq":
                    for kind in ("requests", "tokens"):
                        for field in ("limit", "remaining"):
                            value = response.headers.get(
                                f"x-ratelimit-{field}-{kind}", ""
                            )
                            if (
                                value.isascii()
                                and value.isdecimal()
                                and len(value) <= 12
                            ):
                                quota[f"{field}_{kind}"] = int(value)
                if status in {401, 403}:
                    raise ProviderError(
                        "AUTHENTICATION",
                        stage="http",
                        httpStatus=status,
                        errorCode="PERMISSION_DENIED"
                        if status == 403
                        else "UNAUTHENTICATED",
                    )
                if status == 429:
                    raise ProviderError(
                        "RATE_LIMIT",
                        retry_delay(response.headers.get("Retry-After", "")),
                        stage="http",
                        httpStatus=status,
                    )
                if status in {408, 504}:
                    raise ProviderError("TIMEOUT", stage="http", httpStatus=status)
                if status >= 500:
                    raise ProviderError("UNAVAILABLE", stage="http", httpStatus=status)
                if status not in {200, 400}:
                    raise ProviderError(
                        "INVALID_REQUEST",
                        stage="http",
                        httpStatus=status,
                        errorCode="MODEL_NOT_FOUND" if status == 404 else None,
                    )
                body = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=8192):
                    body.extend(chunk)
                    if len(body) > 256_000:
                        raise ProviderError(
                            "MALFORMED_OUTPUT" if status == 200 else "INVALID_REQUEST"
                        )
                if status == 400:
                    code = classify_bad_request(body)
                    marker = bad_request_marker(body)
                    raise ProviderError(
                        code, stage="http", httpStatus=status, errorCode=marker
                    )
        except httpx.TimeoutException as exc:
            raise ProviderError(
                "TIMEOUT",
                stage="transport",
                httpStatus=status,
                errorCode=type(exc).__name__,
            ) from None
        except httpx.HTTPError as exc:
            raise ProviderError(
                "UNAVAILABLE",
                stage="transport",
                httpStatus=status,
                errorCode=type(exc).__name__,
            ) from None
        diagnostic: dict[str, object] = {
            "httpStatus": status,
            "stage": "provider_decode",
        }
        if quota:
            diagnostic["quota"] = quota
        try:
            data = json.loads(body)
        except (ValueError, RecursionError):
            raise ProviderError(
                "MALFORMED_OUTPUT", None, **diagnostic, jsonDecodeFailed=True
            ) from None
        raw: object
        try:
            if self.name == "gemini":
                counts = data.get("usageMetadata") or {}
                model = data.get("modelVersion")
                diagnostic.update(
                    inputTokens=usage(counts.get("promptTokenCount")),
                    outputTokens=usage(counts.get("candidatesTokenCount")),
                    reasoningTokens=usage(counts.get("thoughtsTokenCount")),
                )
                if (data.get("promptFeedback") or {}).get("blockReason"):
                    raise ProviderError(
                        "REFUSAL", None, **diagnostic, errorCode="PROMPT_BLOCKED"
                    )
                choice = data["candidates"][0]
                reason = choice.get("finishReason")
                parts = (choice.get("content") or {}).get("parts", [])
                raw = "".join(
                    part["text"]
                    for part in parts
                    if not part.get("thought") and isinstance(part.get("text"), str)
                )
            else:
                counts = data.get("usage") or {}
                model = data.get("model")
                diagnostic.update(
                    inputTokens=usage(counts.get("prompt_tokens")),
                    outputTokens=usage(counts.get("completion_tokens")),
                    reasoningTokens=usage(
                        (counts.get("completion_tokens_details") or {}).get(
                            "reasoning_tokens"
                        )
                    ),
                )
                choice = data["choices"][0]
                reason = choice.get("finish_reason")
                message = choice.get("message") or {}
                raw = message.get("content")
                if message.get("refusal"):
                    raise ProviderError(
                        "REFUSAL", None, **diagnostic, errorCode="MESSAGE_REFUSAL"
                    )
            diagnostic["finishReason"] = (
                reason
                if isinstance(reason, str) and reason in FINISH_REASONS
                else "UNKNOWN"
            )
            diagnostic["contentMissing"] = raw is None or raw == ""
            diagnostic["truncated"] = reason in ("MAX_TOKENS", "length")
            if isinstance(reason, str) and reason in REFUSALS:
                raise ProviderError("REFUSAL", None, **diagnostic)
            if (
                reason != ("STOP" if self.name == "gemini" else "stop")
                or not isinstance(raw, str)
                or not raw.strip()
            ):
                raise ProviderError("MALFORMED_OUTPUT", None, **diagnostic)
            return Generation(
                raw,
                usage(diagnostic["inputTokens"]),
                usage(diagnostic["outputTokens"]),
                reported_model(model),
                diagnostic,
            )
        except (ValueError, TypeError, KeyError, IndexError, AttributeError):
            raise ProviderError(
                "MALFORMED_OUTPUT", None, **diagnostic, envelopeInvalid=True
            ) from None


def configured_providers(
    settings: Settings, client: httpx.AsyncClient
) -> dict[ProviderName, Provider]:
    providers: dict[ProviderName, Provider] = {}
    if settings.live_enabled:
        if settings.gemini_model and settings.gemini_api_key:
            providers["gemini"] = RestProvider(
                "gemini", settings.gemini_model, settings.gemini_api_key, client
            )
        if settings.groq_model and settings.groq_api_key:
            providers["groq"] = RestProvider(
                "groq",
                settings.groq_model,
                settings.groq_api_key,
                client,
                settings.groq_output_mode == "strict",
            )
    return providers
