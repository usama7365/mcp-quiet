const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;

function isMessage(bytes) {
  let value;
  try {
    value = JSON.parse(utf8.decode(bytes));
  } catch {
    return false;
  }
  const batch = Array.isArray(value) ? value : [value];
  return batch.length > 0 && batch.every((item) => item?.jsonrpc === '2.0');
}

/** Split one stdout line into the protocol message and the noise around it. */
export function classify(line) {
  // latin1 maps every byte to one character, so nothing is lost on the way back.
  const raw = line.toString('latin1').replace(/^[\r\n]+|[\r\n]+$/g, '');
  const bytes = (text) => Buffer.from(text, 'latin1');
  if (!raw.trim()) return { message: null, noise: null };
  if (isMessage(bytes(raw))) return { message: bytes(raw), noise: null };
  // A print without a newline, a BOM or a colour code can share the line with a message.
  const clean = raw.replace(ANSI, '').replaceAll('\xef\xbb\xbf', '').trim();
  const end = clean.lastIndexOf('}') + 1;
  for (let at = clean.indexOf('{'); at >= 0 && at < end; at = clean.indexOf('{', at + 1)) {
    if (at > 4096) break;
    if (!isMessage(bytes(clean.slice(at, end)))) continue;
    const rest = (clean.slice(0, at) + clean.slice(end)).trim();
    return { message: bytes(clean.slice(at, end)), noise: rest ? bytes(rest) : null };
  }
  return { message: null, noise: bytes(raw) };
}
