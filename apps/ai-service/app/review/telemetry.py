import json
from datetime import UTC, datetime

from .contracts import Progress


def observe_progress(event: Progress) -> None:
    write_event(
        event.event, event.model_dump(mode="json", exclude={"event"}, exclude_none=True)
    )


def write_event(event: str, fields: dict[str, object]) -> None:
    record = {
        "time": datetime.now(UTC).isoformat(),
        "service": "ai-service",
        "event": event,
    }
    print(json.dumps({**record, **fields}), flush=True)
