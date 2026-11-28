"""Smoke-check the three development entry points on their default ports."""

import json
import os
import signal
import socket
import subprocess
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
SERVICES = (
    ("web", "dev:web", "WEB", 3002, "/api/health"),
    ("collab-server", "dev:collab", "COLLAB", 4000, "/health"),
    ("ai-service", "dev:ai", "AI", 8000, "/health"),
)


def stop(process: subprocess.Popen[bytes]) -> None:
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=5)


def main() -> None:
    for _, _, _, port, _ in SERVICES:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind((HOST, port))

    with (
        tempfile.TemporaryDirectory(prefix="devcolab-health-") as directory,
        ExitStack() as stack,
    ):
        running = []
        for name, command, prefix, port, path in SERVICES:
            log = Path(directory) / f"{name}.log"
            env = {**os.environ, f"{prefix}_HOST": HOST, f"{prefix}_PORT": str(port)}
            with log.open("wb") as output:
                process = subprocess.Popen(
                    ["pnpm", command],
                    cwd=ROOT,
                    env=env,
                    stdout=output,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
            stack.callback(stop, process)
            running.append((name, f"http://{HOST}:{port}{path}", log, process))

        deadline = time.monotonic() + 60
        for name, url, log, process in running:
            while time.monotonic() < deadline and process.poll() is None:
                try:
                    with urlopen(url, timeout=3) as response:
                        body = response.read().decode()
                        if response.status != 200 or json.loads(body) != {
                            "status": "ok",
                            "service": name,
                        }:
                            raise RuntimeError(
                                f"{url} returned {response.status} {body}"
                            )
                        print(f"{url} HTTP {response.status} {body}", flush=True)
                        break
                except (URLError, TimeoutError):
                    time.sleep(0.25)
            else:
                raise RuntimeError(f"{name} did not become healthy.\n{log.read_text()}")


if __name__ == "__main__":
    main()
