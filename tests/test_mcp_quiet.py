import json
import os
import re
import subprocess
import sys
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "src", "mcp_quiet.py")
sys.path.insert(0, os.path.dirname(SRC))
from mcp_quiet import classify

MSG = b'{"jsonrpc":"2.0","id":1,"result":{}}'


def start(*args, options=()):
    return subprocess.Popen(
        [sys.executable, SRC, *options, "--", sys.executable,
         os.path.join(HERE, "noisy_server.py"), *args],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def request(number, params=None):
    return json.dumps({"jsonrpc": "2.0", "id": number, "method": "ping",
                       "params": params}).encode() + b"\n"


def alive(pid):
    if os.name == "nt":
        out = subprocess.run(["tasklist", "/FI", "PID eq %d" % pid], capture_output=True).stdout
        return str(pid).encode() in out
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    # A killed orphan can linger as a zombie where nothing reaps it (containers).
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True).stdout
    return bool(state.strip()) and not state.strip().startswith(b"Z")


class Classify(unittest.TestCase):
    def test_messages_pass_byte_for_byte(self):
        spaced = '{ "jsonrpc" : "2.0", "method": "سلام" }'.encode()
        for raw in (MSG, spaced, b"[" + MSG + b"]"):
            self.assertEqual(classify(raw + b"\r\n"), (raw, None))

    def test_noise(self):
        for raw in (b"hello", b"[1, 2]", b"{}", b"42", b'{"level":"info"}', b"\xff\xfe", b"{" * 9000,
                    b"[" * 100000):
            self.assertEqual(classify(raw + b"\n"), (None, raw))
        self.assertEqual(classify(b"\n"), (None, None))

    def test_shared_line(self):
        self.assertEqual(classify(b"loading {x} " + MSG), (MSG, b"loading {x}"))
        self.assertEqual(classify(b"\xef\xbb\xbf\x1b[0m" + MSG), (MSG, None))


class EndToEnd(unittest.TestCase):
    def test_only_protocol_reaches_stdout(self):
        big = "x" * 300000
        out, err = start().communicate(request(1, big) + request(2, "سلام"), timeout=30)
        replies = [json.loads(line) for line in out.splitlines()]
        self.assertEqual([r["id"] for r in replies], [1, 2])
        self.assertEqual(replies[0]["result"]["echo"], big)
        self.assertEqual(replies[1]["result"]["echo"], "سلام")
        self.assertIn(b"Server v1.2.3 starting...", err)
        self.assertIn(b"kept 6 non-protocol lines", err)

    def test_quiet_and_prefix(self):
        self.assertEqual(start(options=["--quiet"]).communicate(request(1), timeout=30)[1], b"")
        err = start(options=["--prefix", "[srv] "]).communicate(b"", timeout=30)[1]
        self.assertIn(b"[srv] Server v1.2.3", err)

    def test_replies_are_not_delayed(self):
        process = start()
        process.stdin.write(request(1))
        process.stdin.flush()
        self.assertEqual(json.loads(process.stdout.readline())["id"], 1)
        process.communicate(timeout=30)

    def test_hung_server_and_its_children_are_stopped(self):
        process = start("--child", "--hang", options=["--grace", "0.5"])
        began = time.time()
        _, err = process.communicate(b"", timeout=30)
        self.assertLess(time.time() - began, 15)
        pid = int(re.search(rb"child=(\d+)", err).group(1))
        for _ in range(50):
            if not alive(pid):
                break
            time.sleep(0.1)
        self.assertFalse(alive(pid), "grandchild survived")

    def test_exit_code_when_server_dies_first(self):
        process = subprocess.Popen(
            [sys.executable, SRC, "--", sys.executable, "-c", "import sys; sys.exit(3)"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.assertEqual(process.wait(30), 3)  # stdin is still open
        process.communicate()

    def test_unknown_command(self):
        result = subprocess.run([sys.executable, SRC, "--", "no-such-command-xyz"],
                                capture_output=True, stdin=subprocess.DEVNULL)
        self.assertEqual(result.returncode, 127)
        self.assertIn(b"cannot start no-such-command-xyz", result.stderr)


if __name__ == "__main__":
    unittest.main()
