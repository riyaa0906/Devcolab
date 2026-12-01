from typing import Annotated, Literal

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from .review.contracts import ProviderName

ModelName = Annotated[
    str, Field(pattern=r"^[a-zA-Z0-9_.-]{1,100}(?:/[a-zA-Z0-9_.-]{1,100})?$")
]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="AI_",
        env_file=".env",
        extra="ignore",
        env_ignore_empty=True,
        populate_by_name=True,
        hide_input_in_errors=True,
    )

    host: Annotated[str, Field(pattern=r"^[^\s/]+$")] = "127.0.0.1"
    port: Annotated[int, Field(ge=1, le=65535)] = 8000

    gemini_api_key: SecretStr | None = Field(None, validation_alias="GEMINI_API_KEY")
    groq_api_key: SecretStr | None = Field(None, validation_alias="GROQ_API_KEY")
    gemini_model: ModelName = Field(
        "gemini-3.1-flash-lite", validation_alias="GEMINI_MODEL"
    )
    groq_model: ModelName = Field("openai/gpt-oss-20b", validation_alias="GROQ_MODEL")
    primary_provider: ProviderName = "groq"
    fallback_provider: ProviderName | None = None
    groq_output_mode: Literal["strict", "json"] = "strict"
    live_enabled: bool = False
    live_test_enabled: bool = False
    review_log_json: bool = False
    internal_secret: SecretStr | None = None
    attempt_timeout: Annotated[float, Field(gt=0, le=60)] = 15
    agent_timeout: Annotated[float, Field(gt=0, le=120)] = 35
    review_timeout: Annotated[float, Field(gt=0, le=180)] = 45
    max_attempts: Annotated[int, Field(ge=1, le=3)] = 2
    max_input_bytes: Annotated[int, Field(ge=1024, le=48000)] = 24000
    max_prompt_bytes: Annotated[int, Field(ge=1024, le=131072)] = 48000
    max_findings: Annotated[int, Field(ge=1, le=20)] = 8
    max_output_tokens: Annotated[int, Field(ge=256, le=4096)] = 2048
    max_provider_requests: Annotated[int, Field(ge=1, le=16)] = 4
    max_reviews: Annotated[int, Field(ge=1, le=16)] = 2

    @model_validator(mode="after")
    def check_review_configuration(self) -> "Settings":
        if self.fallback_provider == self.primary_provider:
            raise ValueError("fallback provider must differ from primary")
        if (
            self.internal_secret
            and len(self.internal_secret.get_secret_value().encode()) < 32
        ):
            raise ValueError("internal secret must have at least 32 bytes")
        return self
