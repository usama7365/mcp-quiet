"""Used by CI: complete an MCP handshake with an official server started through npx."""
import json
import os
import subprocess
import sys

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "mcp_quiet.py")
process = subprocess.Popen(
    [sys.executable, SRC, "--", "npx", "-y", "@modelcontextprotocol/server-everything"],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE)


def send(message):
    process.stdin.write(json.dumps({"jsonrpc": "2.0", **message}).encode() + b"\n")
    process.stdin.flush()


def reply(number):
    while True:
        message = json.loads(process.stdout.readline())
        if message.get("id") == number and "result" in message:
            return message["result"]


send({"id": 1, "method": "initialize", "params": {
    "protocolVersion": "2025-03-26", "capabilities": {},
    "clientInfo": {"name": "ci", "version": "0"}}})
print(reply(1)["serverInfo"])
send({"method": "notifications/initialized"})
send({"id": 2, "method": "tools/list"})
tools = reply(2)["tools"]
print(len(tools), "tools")
assert tools
process.stdin.close()
assert process.wait(30) == 0
