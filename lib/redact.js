const HIDDEN = '[redacted]';
const COLOUR = String.raw`(?:\x1b\[[0-9;]*m)*`;
const NAME = String.raw`(?:(?:api|access|secret|private|signing|encryption|auth)[ _-]?key|[_-]key|` +
  String.raw`(?<!unexpected )token|secret|passw(?:or)?d|passphrase|pwd(?!["']?=(?:\/|[a-z]:))|credentials?)`;
const EQUALS = String.raw`${COLOUR}\\*["']?${COLOUR}\s*[:=]+>?\s*${COLOUR}`;
/** `token: undefined` and `API key: not set` say what is wrong, and hide nothing. */
const ABSENT = String.raw`(?!["']?(?:not\s|(?:undefined|null|none|true|false|missing|required|invalid|expired|)["']?(?:[\s,;)}\]]|$)))`;
const QUOTED = String.raw`"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|\\+["'].*?(?:\\+["']|$)`;

const NAMED = [
  // A header value can have several words.
  new RegExp(String.raw`((?:authorization|cookie)${EQUALS})${ABSENT}(${QUOTED}|[^"'\r\n]+)`, 'gi'),
  new RegExp(String.raw`(${NAME}${EQUALS})${ABSENT}(${QUOTED}|[{[].*|(?:(?:bearer|basic)\s+)?\S+)`, 'gi'),
  new RegExp(String.raw`(--[\w-]{0,40}(?:key|token|secret|password)\s+)(?!-|is\s)${ABSENT}(${QUOTED}|\S+)`, 'gi'),
];
/** Secrets that show what they are, whatever stands in front of them. */
const KNOWN = new RegExp([
  String.raw`\bsk(?:-|_live_|_test_)[\w-]{16,}`, // OpenAI, Anthropic, Stripe
  String.raw`\bgh[opsur]_\w{20,}`, String.raw`\bgithub_pat_\w{20,}`, String.raw`\bglpat-[\w-]{16,}`,
  String.raw`\bnpm_\w{30,}`, String.raw`\bxox[a-z]-[\w-]{10,}`,
  String.raw`\bA[KS]IA[0-9A-Z]{16}\b`, String.raw`\bAIza[\w-]{30,}`,
  String.raw`\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*`, // JSON Web Token
  String.raw`(?<=\bbearer\s)[^\s"']{8,}`,
].join('|'), 'gi');
const IN_URL = /(:\/\/[^\s:@/]{0,200}:)[^\s@/]+@/g;

/** Hide what looks like a key, token or password. It cannot know every secret. */
export function redact(text) {
  let safe = text.replace(IN_URL, `$1${HIDDEN}@`);
  for (const pattern of NAMED) {
    safe = safe.replace(pattern, (all, name, value) => {
      const quote = /^\\*["']/.exec(value)?.[0] ?? '';
      return name + quote + HIDDEN + quote;
    });
  }
  return safe.replace(KNOWN, HIDDEN);
}
