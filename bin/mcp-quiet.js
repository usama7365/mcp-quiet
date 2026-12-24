#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { run } from '../lib/run.js';

const HELP = `Usage: mcp-quiet [options] -- command [args...]

Run a stdio MCP server; JSON-RPC goes to stdout, everything else to stderr.

  --prefix TEXT      put TEXT before each redirected line
  --quiet            discard noise instead of logging it
  --grace SECONDS    time to let the server exit once the client leaves (default: 5)
  --version          print the version
  --help             print this help`;

function fail(message) {
  console.error(`mcp-quiet: ${message}\n\n${HELP}`);
  process.exit(2);
}

// Everything from the first word that is not ours belongs to the server.
const argv = process.argv.slice(2);
let split = 0;
while (split < argv.length && argv[split].startsWith('-') && argv[split] !== '--') {
  split += argv[split] === '--prefix' || argv[split] === '--grace' ? 2 : 1;
}
const command = argv.slice(argv[split] === '--' ? split + 1 : split);
let options;
try {
  options = parseArgs({
    args: argv.slice(0, split),
    options: {
      prefix: { type: 'string', default: '' },
      quiet: { type: 'boolean' },
      grace: { type: 'string', default: '5' },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  }).values;
} catch (error) {
  fail(error.message);
}
if (options.help) {
  console.log(HELP);
} else if (options.version) {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  console.log(`mcp-quiet ${version}`);
} else {
  const grace = Number(options.grace);
  if (!(grace >= 0)) fail('--grace needs a number of seconds');
  if (!command.length) fail('no command given');
  // Exit explicitly: an open stdin would keep the process alive after the server is gone.
  process.exit(await run(command, { ...options, grace }));
}
