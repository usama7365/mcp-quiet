// A deliberately badly behaved MCP server.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const flags = process.argv.slice(2);
console.log('Server v1.2.3 starting...');
console.log('\x1b[32mready\x1b[0m');
if (flags.includes('--child')) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  console.log(`child=${child.pid}`);
}
if (flags.includes('--hang')) setTimeout(() => {}, 120000);
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  console.log('DEBUG got', request.method);
  process.stdout.write('no newline ');
  console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { echo: request.params } }));
}
