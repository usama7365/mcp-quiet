import { spawn, spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, extname, join } from 'node:path';

const WINDOWS = process.platform === 'win32';

/** Windows cannot start `npx` by bare name: find the real file, such as npx.cmd. */
function resolveOnWindows(command) {
  const extensions = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const names = extname(command) ? [command] : [];
  names.push(...extensions.map((extension) => command + extension));
  const folders = /[\\/]/.test(command) ? [''] : (process.env.PATH ?? '').split(delimiter);
  for (const folder of folders) {
    for (const name of names) {
      const path = folder ? join(folder.replaceAll('"', ''), name) : name;
      if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
    }
  }
  return command;
}

/** Quote one argument for a program started through cmd.exe. */
function quote(argument) {
  const quoted = argument.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  return `"${quoted}"`.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&');
}

/** Start the server with piped stdin and stdout. Its stderr goes straight to ours. */
export function launch([command, ...args]) {
  const options = { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true };
  if (!WINDOWS) return spawn(command, args, { ...options, detached: true });
  const file = resolveOnWindows(command);
  if (!/\.(cmd|bat)$/i.test(file)) return spawn(file, args, options);
  // Node refuses to start batch files directly, because cmd.exe parses their arguments again.
  const line = [file.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&'), ...args.map(quote)].join(' ');
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`],
    { ...options, windowsVerbatimArguments: true });
}

/** Stop the server and what it started: `npx` leaves its node child running otherwise. */
export function killTree(child, signal) {
  if (!child.pid) return;
  if (WINDOWS) {
    if (child.exitCode === null) {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)],
        { stdio: 'ignore', windowsHide: true });
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Everything in the group is already gone.
  }
}
