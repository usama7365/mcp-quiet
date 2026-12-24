"""A deliberately badly behaved MCP server."""
import json
import subprocess
import sys

print("Server v1.2.3 starting...")
print("\x1b[32mready\x1b[0m")
if "--child" in sys.argv:
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             stdin=subprocess.DEVNULL)
    print("child=%d" % child.pid)
sys.stdout.flush()
for line in sys.stdin:
    request = json.loads(line)
    print("DEBUG got", request["method"])
    print("no newline ", end="")
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"],
                      "result": {"echo": request.get("params")}}), flush=True)
if "--hang" in sys.argv:
    import time
    time.sleep(120)
if "--fail" in sys.argv:
    sys.exit(3)
