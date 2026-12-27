# mcp-quiet

[![CI](https://github.com/usama7365/mcp-quiet/actions/workflows/ci.yml/badge.svg)](https://github.com/usama7365/mcp-quiet/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/mcp-quiet)](https://www.npmjs.com/package/mcp-quiet)
![No dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
[![MIT](https://img.shields.io/badge/license-MIT-lightgrey)](https://github.com/usama7365/mcp-quiet/blob/main/LICENSE)

**One stray `print` or `console.log`, and your MCP server will not connect:**

```
Unexpected token 'A', "Azure DevO"... is not valid JSON
```

mcp-quiet wraps any stdio MCP server. JSON-RPC messages go to the client, and everything else goes
to stderr, where logs belong. It also works for servers you did not write and cannot patch.

```diff
 {
   "mcpServers": {
     "example": {
-      "command": "npx",
-      "args": ["-y", "some-mcp-server"]
+      "command": "npx",
+      "args": ["-y", "mcp-quiet", "--", "npx", "-y", "some-mcp-server"]
     }
   }
 }
```

![Terminal: a server mixes log lines with JSON-RPC on stdout; run through mcp-quiet, only the JSON-RPC message is left and the logs are in stderr](https://raw.githubusercontent.com/usama7365/mcp-quiet/main/docs/demo.gif)

## The problem

The [MCP specification](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports#stdio)
says a stdio server must not write anything to stdout that is not a valid MCP message. A version
banner, a debug line or a chatty library breaks that, and the client shows a JSON error that does
not mention the cause.

It keeps happening: [microsoft/azure-devops-mcp#147](https://github.com/microsoft/azure-devops-mcp/issues/147),
[CarbonoDev/tailwindcss-mcp-server#2](https://github.com/CarbonoDev/tailwindcss-mcp-server/issues/2), [Azure/data-api-builder#3427](https://github.com/Azure/data-api-builder/issues/3427) and
[pathintegral-institute/mcpm.sh#264](https://github.com/pathintegral-institute/mcpm.sh/issues/264).

## Install

Nothing to install: put `npx -y mcp-quiet --` in front of the server's own command, as above.

On Windows, some clients cannot start `npx` directly. Use `cmd` there:

```json
{
  "command": "cmd",
  "args": ["/c", "npx", "-y", "mcp-quiet", "--", "npx", "-y", "some-mcp-server"]
}
```

It needs Node.js 20 or newer and has no dependencies. The server it wraps can be written in any
language.

## What it does

- **Filters stdout.** Valid JSON-RPC lines pass through byte for byte. Everything else is written to
  stderr, so your client's log still shows it.
- **Rescues shared lines.** `Loading... {"jsonrpc":"2.0",...}`, colour codes and a leading BOM are
  separated from the message instead of losing it.
- **Shows a server that waits.** A prompt such as `Enter API key: ` has no newline, so it is not a
  complete line yet. After 3 seconds of silence, stderr says
  `mcp-quiet: no newline yet after "Enter API key: "`, once for each line. This is only a notice: a
  slow message is never cut or dropped.
- **Hides secrets in those lines.** `API_KEY=abc123` is logged as `API_KEY=[redacted]`. See
  [what ends up in the log](#what-ends-up-in-the-log).
- **Starts batch files on Windows.** Wrapped commands such as `npx` and `uvx` are resolved to the
  real `npx.cmd`, with their arguments quoted safely.
- **Cleans up.** When the client disconnects, the server gets a few seconds to exit, then it and its
  child processes are stopped, so no orphaned `node` processes stay behind.

| Option | Meaning |
| --- | --- |
| `--prefix TEXT` | put `TEXT` before each redirected line |
| `--quiet` | discard the noise instead of logging it |
| `--grace SECONDS` | how long the server may take to exit (default 5) |

It exits with the server's own exit code, or `127` if the server could not be started.

### What ends up in the log

- **Messages:** no. While a line is unfinished and contains a `{`, it may be a message, so the notice
  gives only its size: `no newline yet after 20 bytes that may be a message`. The exception is a
  message that the server never finishes: when the server ends, that piece is logged as text.
- **Everything else the server prints to stdout:** yes, as text. The notice shows the first 200
  characters of an unfinished line, and the full line follows when it ends. `--quiet` drops both.
- **Secrets in those lines:** hidden when they can be recognised: a value after a name such as
  `api_key`, `token`, `password` or `Authorization`, a password in a URL, and the usual formats of
  OpenAI, Anthropic, Stripe, GitHub, GitLab, npm, Slack, AWS and Google keys, and JSON Web Tokens.
  Anything else gets through, such as `connected as admin / hunter2` or a private key over several
  lines. If a server prints secrets to stdout, `--quiet` is the safe choice.
- **The server's own stderr:** always, unchanged, also with `--quiet`. Secrets in it are not hidden.

## Limits

- MCP sends one message per line. JSON pretty-printed over several lines is not reassembled.
- It is a workaround. If the server is yours, log to stderr instead. To catch the problem in CI, use
  [mcp-stdio-guard](https://github.com/1Utkarsh1/mcp-stdio-guard), which tests a server and reports
  what is wrong. mcp-quiet keeps a noisy server usable at run time.

## Not sure that stdout is the problem?

[mcpdoctor](https://github.com/kamalmosadegh/mcpdoctor) by Kamal Mosadegh reads your client's config,
starts each server and says which step fails: a broken config, a command that is not found, a crash,
or text on stdout. If it reports `STDOUT_POLLUTION`, mcp-quiet is the fix for a server you cannot change.

## Development

```sh
npm test
```

Bug reports with a small reproducing file are very welcome.

## License

[MIT](https://github.com/usama7365/mcp-quiet/blob/main/LICENSE)
