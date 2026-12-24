"""mcp-quiet: run a stdio MCP server and let only JSON-RPC reach the client."""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
from typing import List, NamedTuple, Optional

__version__ = "0.1.0"
WINDOWS = os.name == "nt"
_ANSI = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]")


class Line(NamedTuple):
    message: Optional[bytes]  # what the client should get, without a newline
    noise: Optional[bytes]  # what belongs on stderr


def _is_message(raw: bytes) -> bool:
    try:
        value = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError):
        return False
    batch = value if isinstance(value, list) else [value]
    return bool(batch) and all(isinstance(m, dict) and m.get("jsonrpc") == "2.0" for m in batch)


def classify(raw: bytes) -> Line:
    """Split one stdout line into the protocol message and the noise around it."""
    text = raw.strip(b"\r\n")
    if not text.strip():
        return Line(None, None)
    if _is_message(text):
        return Line(text, None)
    # A print without a newline, a BOM or a colour code can share the line with a message.
    clean = _ANSI.sub(b"", text).replace(b"\xef\xbb\xbf", b"").strip()
    start = clean.find(b"{")
    while start != -1:
        end = clean.rfind(b"}") + 1
        if _is_message(clean[start:end]):
            return Line(clean[start:end], (clean[:start] + clean[end:]).strip() or None)
        start = clean.find(b"{", start + 1) if start < 4096 else -1
    return Line(None, text)


def _write(fd: int, data: bytes) -> None:
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view):]


def _resolve(command: str) -> str:
    """Windows cannot start `npx` or `uvx` shims by bare name; find the real file."""
    return shutil.which(command) or command


def _start(command: List[str]) -> subprocess.Popen:
    options = {} if WINDOWS else {"start_new_session": True}
    return subprocess.Popen([_resolve(command[0])] + command[1:], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, **options)


def _kill_tree(process: subprocess.Popen, force: bool = False) -> None:
    """Stop the server and what it started: `npx` leaves its node child running otherwise."""
    if WINDOWS:
        if process.poll() is None:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return
    try:
        os.killpg(process.pid, signal.SIGKILL if force else signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass


def run(command: List[str], *, prefix: str = "", quiet: bool = False, grace: float = 5.0) -> int:
    try:
        process = _start(command)
    except OSError as error:
        print("mcp-quiet: cannot start %s: %s" % (command[0], error.strerror or error),
              file=sys.stderr)
        return 127
    stopping = threading.Event()

    def shut_down() -> None:
        """The client is gone: let the server leave by itself, then insist."""
        stopping.set()
        try:
            process.wait(grace)
        except subprocess.TimeoutExpired:
            pass
        _kill_tree(process)
        try:
            process.wait(2)
        except subprocess.TimeoutExpired:
            pass
        _kill_tree(process, force=True)

    def forward_input() -> None:
        try:
            while True:
                data = os.read(0, 65536)
                if not data:
                    break
                _write(process.stdin.fileno(), data)
        except OSError:
            pass
        try:
            process.stdin.close()
        except OSError:
            pass
        shut_down()

    def on_signal(number, _frame) -> None:
        stopping.set()
        _kill_tree(process)

    for name in ("SIGTERM", "SIGINT", "SIGHUP"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), on_signal)
    # Daemon: it may be blocked reading our stdin when the server exits first.
    threading.Thread(target=forward_input, daemon=True).start()

    tag, moved = prefix.encode("utf-8"), 0
    client_gone = False
    for raw in iter(process.stdout.readline, b""):
        line = classify(raw)
        if line.message is not None and not client_gone:
            try:
                _write(1, line.message + b"\n")
            except OSError:
                client_gone = True
                threading.Thread(target=shut_down, daemon=True).start()
        if line.noise is not None:
            moved += 1
            if not quiet:
                try:
                    _write(2, tag + line.noise + b"\n")
                except OSError:
                    pass
    code = process.wait()
    _kill_tree(process, force=True)
    if moved and not quiet:
        try:
            _write(2, b"mcp-quiet: kept %d non-protocol line%s off stdout\n"
                   % (moved, b"" if moved == 1 else b"s"))
        except OSError:
            pass
    if stopping.is_set():
        return 0
    return code if code >= 0 else 128 - code


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="mcp-quiet",
        usage="mcp-quiet [options] -- command [args...]",
        description="Run a stdio MCP server; JSON-RPC goes to stdout, everything else to stderr.",
    )
    parser.add_argument("--prefix", default="", help="text to put before each redirected line")
    parser.add_argument("--quiet", action="store_true", help="discard noise instead of logging it")
    parser.add_argument("--grace", type=float, default=5.0, metavar="SECONDS",
                        help="time to let the server exit once the client leaves (default: 5)")
    parser.add_argument("--version", action="version", version="%(prog)s " + __version__)
    parser.add_argument("command", nargs=argparse.REMAINDER, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("no command given")
    return run(command, prefix=args.prefix, quiet=args.quiet, grace=args.grace)


def cli() -> None:
    code = main()
    sys.stderr.flush()
    os._exit(code)  # do not wait for the thread blocked on stdin


if __name__ == "__main__":
    cli()
