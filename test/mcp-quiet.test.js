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
import { redact } from '../lib/redact.js';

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

/** One fake secret for each format and name that is recognised, so that losing one fails a test. */
const FAKE = 'hunter2'.repeat(6);
const FORMATS = ['sk-', 'sk_live_', 'sk_test_', 'ghp_', 'gho_', 'ghs_', 'ghu_', 'ghr_', 'github_pat_', 'glpat-',
  'npm_', 'xoxb-', 'AIza', 'Bearer '].map((start) => start + FAKE)
  .concat(['AKIA', 'ASIA'].map((start) => start + 'HUNTER2'.repeat(3).slice(0, 16)), `eyJ${FAKE}.eyJ${FAKE}.${FAKE}`);
const NAMES = ['apiKey', 'api key', 'accessKey', 'secretKey', 'privateKey', 'signingKey', 'encryptionKey', 'authKey',
  'OPENAI_KEY', 'x-key', 'token', 'secret', 'password', 'passwd', 'passphrase', 'pwd', 'credential', 'credentials',
  'Authorization', 'Cookie'];
const SHAPES = [...FORMATS, ...NAMES.flatMap((name) => [`${name}=hunter2`, `${name}: hunter2`, `{"${name}":"hunter2"}`]),
  '--api-key hunter2', '--token hunter2', '--client-secret hunter2', '--password hunter2', 'redis://me:hunter2@db'];

test('every kind of secret is hidden', () => {
  for (const text of SHAPES) {
    const safe = redact(`before ${text}`);
    assert.doesNotMatch(safe, /hunter2/i, text);
    assert.match(safe, /^before .*\[redacted\]/);
  }
});

test('secrets are hidden', () => {
  const hidden = {
    'config: API_KEY=hunter2 region=eu': 'config: API_KEY=[redacted] region=eu',
    '{"level":"info","password":"hunter2 \\"x","port":1}': '{"level":"info","password":"[redacted]","port":1}',
    '{"msg":"{\\"token\\":\\"hunter2\\",\\"a\\":1}"}': '{"msg":"{\\"token\\":\\"[redacted]\\",\\"a\\":1}"}',
    "{ clientSecret: 'hunter2 x', port: 1 }": "{ clientSecret: '[redacted]', port: 1 }",
    '\x1b[33mtoken\x1b[0m: \x1b[32m\'hunter2 x\'\x1b[39m': "\x1b[33mtoken\x1b[0m: \x1b[32m'[redacted]'\x1b[39m",
    '{"jsonrpc":"2.0","result":{"token":"hunter2': '{"jsonrpc":"2.0","result":{"token":"[redacted]"',
    "credentials: { user: 'me', value: 'hunter2' }": 'credentials: [redacted]',
    'Enter API key: hunter2': 'Enter API key: [redacted]',
    'curl -H "Authorization: Digest a, hunter2" host': 'curl -H "Authorization: [redacted]" host',
    'Set-Cookie: a=1; b=hunter2': 'Set-Cookie: [redacted]',
    'run --db-password hunter2 --port 1': 'run --db-password [redacted] --port 1',
    'postgres://me:hunter2@db/x': 'postgres://me:[redacted]@db/x',
    [`using sk-ant-${'hunter2'.repeat(4)}, ok`]: 'using [redacted], ok',
    [`got Bearer ${'hunter2'.repeat(2)}`]: 'got Bearer [redacted]',
  };
  for (const [text, expected] of Object.entries(hidden)) assert.equal(redact(text), expected);
  // What helps to find the problem stays.
  for (const text of ['Enter API key: ', 'Password:', 'API key: not set', 'token: undefined', '{"token":null}',
    '{"token":"","a":1}', "SyntaxError: Unexpected token 'A'", 'Unexpected token: }', 'max_tokens=100',
    'PWD=/home/me', 'monkey: 1', 'http://localhost:3000/a@b', 'task-management-for-everyone', 'سلام']) {
    assert.equal(redact(text), text);
  }
  // Long lines may not hold up the server.
  const began = Date.now();
  for (const part of ['a', 'token', 'eyJ', '\\', '"', '--key ', '://', 'token: "\\', ' ', '\x1b[0m', 'sk-', '_key='])
    redact(part.repeat(300_000 / part.length));
  assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
});

test('secrets stay out of the log, not out of messages', async () => {
  const reply = '{"jsonrpc":"2.0","id":1,"result":{"token":"hunter2"}}';
  const { child, closed } = start([], [], [process.execPath, '-e', `console.log('API_KEY=hunter2');
    console.log('${reply}');
    for (const text of ${JSON.stringify(SHAPES)}) console.log(text);
    console.log('Enter API key: ');
    process.stdout.write(Buffer.from([0xff, 0x0a]));
    process.stdout.write('password: hunter2');
    setTimeout(() => {}, 4500)`]);
  const bytes = [];
  child.stderr.setEncoding('latin1').on('data', (text) => bytes.push(text));
  const { out, err } = await closed;
  assert.equal(out, `${reply}\n`);
  assert.doesNotMatch(err, /hunter2/i);
  assert.match(err, /^Enter API key: $/m);
  assert.match(bytes.join(''), /^API_KEY=\[redacted\]\n[^]*\n\xff\n/);
  assert.match(err, /no newline yet after "password: \[redacted\]"\npassword: \[redacted\]\n/);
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
