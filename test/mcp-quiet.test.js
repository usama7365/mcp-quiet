import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { classify } from '../lib/classify.js';

const file = (path) => fileURLToPath(new URL(path, import.meta.url));
const BIN = file('../bin/mcp-quiet.js');
const SERVER = file('./noisy-server.js');
const MESSAGE = '{"jsonrpc":"2.0","id":1,"result":{}}';

function start(flags = [], options = [], command = [process.execPath, SERVER]) {
  const child = spawn(process.execPath, [BIN, ...options, '--', ...command, ...flags]);
  const output = { out: '', err: '' };
  child.stdout.setEncoding('utf8').on('data', (text) => (output.out += text));
  child.stderr.setEncoding('utf8').on('data', (text) => (output.err += text));
  const closed = once(child, 'close').then(([code]) => ({ ...output, code }));
  return { child, output, closed };
}
const request = (id, params) =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'ping', params }) + '\n';

function alive(pid) {
  if (process.platform === 'win32') {
    const { stdout } = spawnSync('tasklist', ['/FI', `PID eq ${pid}`], { encoding: 'utf8' });
    return stdout.includes(String(pid));
  }
  // A killed orphan can linger as a zombie where nothing reaps it (containers).
  const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return stdout.trim() !== '' && !stdout.trim().startsWith('Z');
}

test('messages pass byte for byte', () => {
  for (const text of [MESSAGE, '{ "jsonrpc" : "2.0", "method": "سلام" }', `[${MESSAGE}]`]) {
    const { message, noise } = classify(Buffer.from(text + '\r'));
    assert.equal(message.toString(), text);
    assert.equal(noise, null);
  }
});

test('noise is recognised', () => {
  const samples = ['hello', '[1, 2]', '[]', '{}', '42', 'null', '[null]', '{"level":"info"}',
    '{'.repeat(9000), '['.repeat(100000)].map((text) => Buffer.from(text));
  for (const bytes of [...samples, Buffer.from([0xff, 0xfe])]) {
    assert.deepEqual(classify(bytes), { message: null, noise: bytes });
  }
  assert.deepEqual(classify(Buffer.from('\r')), { message: null, noise: null });
});

test('a message sharing its line with noise is rescued', () => {
  const split = (text) => {
    const { message, noise } = classify(Buffer.from(text));
    return [message?.toString(), noise?.toString()];
  };
  assert.deepEqual(split('loading {x} ' + MESSAGE), [MESSAGE, 'loading {x}']);
  assert.deepEqual(split('\uFEFF\x1b[0m' + MESSAGE), [MESSAGE, undefined]);
});

test('only the protocol reaches stdout', async () => {
  const { child, closed } = start();
  const big = 'x'.repeat(300_000);
  child.stdin.end(request(1, big) + request(2, 'سلام'));
  const { out, err, code } = await closed;
  const replies = out.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(replies.map((r) => r.id), [1, 2]);
  assert.equal(replies[0].result.echo, big);
  assert.equal(replies[1].result.echo, 'سلام');
  assert.match(err, /Server v1\.2\.3 starting\.\.\./);
  assert.match(err, /kept 6 non-protocol lines/);
  assert.equal(code, 0);
});

test('--quiet and --prefix', async () => {
  const silent = start([], ['--quiet']);
  silent.child.stdin.end(request(1));
  assert.equal((await silent.closed).err, '');
  const tagged = start([], ['--prefix', '[srv] ']);
  tagged.child.stdin.end();
  assert.match((await tagged.closed).err, /^\[srv\] Server v1\.2\.3/m);
});

test('a line that never ends is shown while the server waits', async () => {
  const script = (code) => [process.execPath, '-e', code];
  const prompt = "process.stdout.write('Enter key: '); process.stdin.resume()";
  const slow = `process.stdout.write('Loading... {"result":{"secret":1},');
    setTimeout(() => console.log('"jsonrpc":"2.0","id":1}'), 5000)`;
  const waiting = start([], [], script(prompt));
  const silent = start([], ['--quiet'], script(prompt));
  const late = start([], [], script(slow));
  while (!waiting.output.err.includes('\n')) await once(waiting.child.stderr, 'data');
  assert.match(waiting.output.err, /^mcp-quiet: no newline yet after "Enter key: "\n$/);
  // Once for each line, and only a notice: the line itself still arrives when it ends.
  await sleep(4000);
  waiting.child.stdin.end();
  silent.child.stdin.end();
  const { out, err } = await waiting.closed;
  assert.equal(out, '');
  assert.equal(err.match(/no newline yet/g).length, 1);
  assert.match(err, /^Enter key: ?$/m);
  assert.equal((await silent.closed).err, '');
  // A slow message is not noise, and its content stays out of the log.
  const { out: reply, err: log } = await late.closed;
  assert.equal(reply, '{"result":{"secret":1},"jsonrpc":"2.0","id":1}\n');
  assert.match(log, /no newline yet after \d+ bytes that may be a message\n/);
  assert.doesNotMatch(log, /secret/);
});

test('replies are not held back', async () => {
  const { child, output, closed } = start();
  child.stdin.write(request(1));
  while (!output.out.includes('\n')) await once(child.stdout, 'data');
  assert.equal(JSON.parse(output.out).id, 1);
  child.stdin.end();
  await closed;
});

test('a hung server and its children are stopped', async () => {
  const { child, closed } = start(['--child', '--hang'], ['--grace', '0.5']);
  const began = Date.now();
  child.stdin.end();
  const { err } = await closed;
  assert.ok(Date.now() - began < 15_000);
  const pid = Number(/child=(\d+)/.exec(err)[1]);
  for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
  assert.equal(alive(pid), false, 'grandchild survived');
});

test('exit code when the server ends first', async () => {
  const { closed } = start([], [], [process.execPath, '-e', 'process.exit(3)']);
  assert.equal((await closed).code, 3); // stdin is still open
});

test('unknown commands', async () => {
  const { closed } = start([], [], ['no-such-command-xyz']);
  const { code, err } = await closed;
  assert.equal(code, 127);
  assert.match(err, /cannot start no-such-command-xyz/);
});

test('batch files receive their arguments intact', { skip: process.platform !== 'win32' },
  async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'mcp quiet & co-'));
    t.after(() => rmSync(folder, { recursive: true }));
    writeFileSync(join(folder, 'show.js'), 'console.log("ARGS" + JSON.stringify(process.argv.slice(2)))');
    writeFileSync(join(folder, 'tool.cmd'), `@"${process.execPath}" "%~dp0show.js" %*\r\n`);
    const args = ['plain', 'two words', 'a&echo pwned', 'C:\\dir\\', '50%', 'x^y'];
    const { child, closed } = start(args, [], [join(folder, 'tool')]);
    child.stdin.end();
    const { err } = await closed;
    assert.deepEqual(JSON.parse(/ARGS(.*)/.exec(err)[1]), args);
  });
