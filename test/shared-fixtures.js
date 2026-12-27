// Runs every fixture server of mcpdoctor directly and through mcp-quiet, and compares the two.
// node test/shared-fixtures.js path/to/mcpdoctor/tests/fixtures/servers
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/mcp-quiet.js', import.meta.url));
const folder = process.argv[2];
const files = readdirSync(folder).filter((name) => name.endsWith('.py')).sort();
assert.ok(files.length >= 19, `only ${files.length} fixtures in ${folder}`);

const send = (message) => JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n';
const SESSION = send({ id: 1, method: 'initialize', params: {} }) +
  send({ method: 'notifications/initialized' }) + send({ id: 2, method: 'tools/list' });

function talk(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args);
    const output = { out: [], err: [] };
    let hung = false;
    child.stdout.on('data', (chunk) => output.out.push(chunk));
    child.stderr.on('data', (chunk) => output.err.push(chunk));
    child.stdin.on('error', () => {}); // Some fixtures leave without reading.
    child.stdin.write(SESSION);
    setTimeout(() => child.stdin.end(), 8000);
    const timer = setTimeout(() => child.kill('SIGKILL', hung = true), 15000);
    child.on('error', reject).on('close', (code) => {
      clearTimeout(timer);
      const [out, err] = [output.out, output.err].map((all) => Buffer.concat(all).toString());
      resolve({ out, err, code, hung });
    });
  });
}

const lines = (text) => text.split('\n').map((line) => line.replace(/\r+$/, '')).filter(Boolean);
function isMessage(line) {
  try {
    return JSON.parse(line).jsonrpc === '2.0';
  } catch {
    return false;
  }
}

const results = await Promise.all(files.map(async (name) => {
  const server = ['python', join(folder, name)];
  const [direct, wrapped] = await Promise.all([
    talk(server[0], server.slice(1)),
    talk(process.execPath, [BIN, '--grace', '1', '--', ...server]),
  ]);
  const messages = lines(direct.out).filter(isMessage);
  const noise = lines(direct.out).filter((line) => !isMessage(line));
  let problem = '';
  try {
    assert.deepEqual(wrapped.out, messages.map((line) => line + '\n').join(''), 'stdout');
    const logged = lines(wrapped.err).filter((line) => !line.startsWith('mcp-quiet: '));
    assert.deepEqual(logged.sort(), [...noise, ...lines(direct.err)].sort(), 'stderr');
    // A server that ignores the end of stdin is stopped by mcp-quiet, which is a clean exit.
    assert.deepEqual([wrapped.code, wrapped.hung], [direct.hung ? 0 : direct.code, false], 'exit code');
  } catch (error) {
    problem = error.message.slice(0, 600);
  }
  return { name, messages: messages.length, noise: noise.length, exit: wrapped.code, problem };
}));

for (const { name, messages, noise, exit, problem } of results) {
  console.log(problem ? 'FAIL' : 'ok  ', name.padEnd(20), `${messages} messages, ${noise} noise, exit ${exit}`, problem);
}
const find = (name) => results.find((result) => result.name === name);
assert.deepEqual([find('stdout_polluter.py').messages, find('stdout_polluter.py').noise], [2, 1]);
assert.equal(find('giant_line.py').messages, 2);
assert.ok(results.every(({ problem }) => !problem));
