"""Verify readiness and recovery by temporarily stopping only DevColab Redis."""

import json
import os
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

from verify_health import HOST, ROOT, stop

PORT = 4000
COMPOSE = ["docker", "compose", "-p", "devcolab"]


def await_status(path: str, code: int, body: dict[str, object], log: Path) -> None:
    deadline = time.monotonic() + 30
    url = f"http://{HOST}:{PORT}{path}"
    while time.monotonic() < deadline:
        try:
            try:
                response = urlopen(url, timeout=2)
            except HTTPError as error:
                response = error
            with response:
                actual = response.read().decode()
                if response.code == code and json.loads(actual) == body:
                    print(f"{url} HTTP {code} {actual}", flush=True)
                    return
        except (URLError, TimeoutError):
            pass
        time.sleep(0.2)
    raise RuntimeError(f"{url} did not return expected HTTP {code}.\n{log.read_text()}")


def main() -> None:
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind((HOST, PORT))

    with tempfile.TemporaryDirectory(prefix="devcolab-ready-") as directory:
        log = Path(directory) / "collab.log"
        with log.open("wb") as output:
            process = subprocess.Popen(
                ["pnpm", "dev:collab"],
                cwd=ROOT,
                env={**os.environ, "COLLAB_HOST": HOST, "COLLAB_PORT": str(PORT)},
                stdout=output,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )

        ready: dict[str, object] = {
            "status": "ready",
            "service": "collab-server",
            "checks": {"postgres": "up", "redis": "up"},
        }
        try:
            await_status("/health/ready", 200, ready, log)
            try:
                subprocess.run([*COMPOSE, "stop", "redis"], check=True, cwd=ROOT)
                await_status(
                    "/health/ready",
                    503,
                    {
                        **ready,
                        "status": "unavailable",
                        "checks": {"postgres": "up", "redis": "down"},
                    },
                    log,
                )
                await_status(
                    "/health", 200, {"status": "ok", "service": "collab-server"}, log
                )
            finally:
                subprocess.run(
                    [*COMPOSE, "up", "-d", "--wait", "--wait-timeout", "60", "redis"],
                    check=True,
                    cwd=ROOT,
                )
            await_status("/health/ready", 200, ready, log)
        finally:
            stop(process)


if __name__ == "__main__":
    main()
