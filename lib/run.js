import { constants } from 'node:os';
import { classify } from './classify.js';
import { killTree, launch } from './launch.js';
import { redact } from './redact.js';

const NEWLINE = Buffer.from('\n');
/** How long an unfinished line may be silent before we mention it. */
const SILENCE = 3000;

/** Run a stdio MCP server, letting only JSON-RPC through. Resolves to the exit code. */
export function run(command, { prefix = '', quiet = false, grace = 5 } = {}) {
  return new Promise((resolve) => {
    const child = launch(command);
    const tag = Buffer.from(prefix);
    let stopping = false;
    let clientGone = false;
    let finished = false;
    let moved = 0;
    let partial = [];
    let mention;
    let mentioned = false;

    const finish = (code) => {
      if (finished) return;
      finished = true;
      // Exiting discards unwritten output, so wait until both streams are flushed.
      const flush = (stream, next) => (stream.destroyed ? next() : stream.write('', () => next()));
      flush(process.stdout, () => flush(process.stderr, () => resolve(code)));
    };

    const log = (bytes) => {
      if (!quiet && !process.stderr.destroyed) process.stderr.write(bytes);
    };

    const handle = (line) => {
      const { message, noise } = classify(line);
      if (noise) {
        moved++;
        // latin1 keeps every byte, also in text that is not UTF-8.
        log(Buffer.concat([tag, Buffer.from(redact(noise.toString('latin1')), 'latin1'), NEWLINE]));
      }
      if (message && !clientGone && !process.stdout.write(Buffer.concat([message, NEWLINE]))) {
        child.stdout.pause();
        process.stdout.once('drain', () => child.stdout.resume());
      }
    };

    /** A prompt such as `Enter key: ` has no newline: say so, or the server just looks stuck. */
    const watch = () => {
      clearTimeout(mention);
      if (!partial.length || mentioned) return;
      mention = setTimeout(() => {
        if (child.stdout.isPaused()) return watch(); // We stopped reading, the server did not.
        const held = Buffer.concat(partial);
        const text = redact(held.toString());
        if (!text.trim()) return undefined;
        mentioned = true;
        // Replies can hold private data, which does not belong in a log.
        const what = text.includes('{') ? `${held.length} bytes that may be a message`
          : JSON.stringify(text.length > 200 ? `${text.slice(0, 200)}...` : text);
        return log(`mcp-quiet: no newline yet after ${what}\n`);
      }, SILENCE);
      mention.unref();
    };

    /** The client is gone: let the server leave by itself, then insist. */
    const shutDown = () => {
      if (stopping) return;
      stopping = true;
      child.stdin.end();
      setTimeout(() => killTree(child, 'SIGTERM'), grace * 1000).unref();
      setTimeout(() => killTree(child, 'SIGKILL'), grace * 1000 + 2000).unref();
    };

    child.on('error', (error) => {
      const reason = error.code === 'ENOENT' ? 'command not found' : error.message;
      process.stderr.write(`mcp-quiet: cannot start ${command[0]}: ${reason}\n`);
      finish(127);
    });

    child.stdout.on('data', (chunk) => {
      let from = 0;
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
        partial.push(chunk.subarray(from, at));
        handle(Buffer.concat(partial));
        partial = [];
        mentioned = false;
        from = at + 1;
      }
      if (from < chunk.length) partial.push(chunk.subarray(from));
      watch();
    });

    const done = (code, signal) => {
      if (finished) return;
      clearTimeout(mention);
      if (partial.length) handle(Buffer.concat(partial));
      partial = [];
      killTree(child, 'SIGKILL');
      if (moved) log(`mcp-quiet: kept ${moved} non-protocol line${moved === 1 ? '' : 's'} off stdout\n`);
      if (stopping) finish(0);
      else finish(signal ? 128 + (constants.signals[signal] ?? 0) : code);
    };
    child.on('close', done);
    // A leftover grandchild can hold the pipe open after the server itself is gone.
    child.on('exit', (code, signal) => {
      setTimeout(() => killTree(child, 'SIGKILL'), 500).unref();
      setTimeout(() => done(code, signal), 2000).unref();
    });

    child.stdin.on('error', () => {}); // The server closed its input; its exit is handled above.
    process.stderr.on('error', () => {});
    process.stdout.on('error', () => {
      clientGone = true;
      shutDown();
    });
    process.stdin.on('end', shutDown).on('error', shutDown);
    process.stdin.pipe(child.stdin);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(signal, () => {
        stopping = true;
        killTree(child, 'SIGTERM');
        setTimeout(() => killTree(child, 'SIGKILL'), 2000).unref();
      });
    }
  });
}
