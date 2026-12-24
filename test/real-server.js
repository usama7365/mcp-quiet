// Used by CI: complete an MCP handshake with an official server started through npx.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/mcp-quiet.js', import.meta.url));
const child = spawn(process.execPath,
  [bin, '--', 'npx', '-y', '@modelcontextprotocol/server-everything'],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(child, 'exit');
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
async function reply(id) {
  for (;;) {
    const { value, done } = await lines.next();
    assert.ok(!done, 'the server closed its output');
    const message = JSON.parse(value);
    if (message.id === id && message.result) return message.result;
  }
}

send({ id: 1, method: 'initialize', params: {
  protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'ci', version: '0' },
} });
console.log((await reply(1)).serverInfo);
send({ method: 'notifications/initialized' });
send({ id: 2, method: 'tools/list' });
const { tools } = await reply(2);
console.log(tools.length, 'tools');
assert.ok(tools.length);
child.stdin.end();
assert.equal((await exited)[0], 0);
