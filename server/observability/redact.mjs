// Redaction before anything is stored (observability plan 7.4). Pattern masks
// catch credentials by their shape; exact-value masks replace the values of
// saved connection keys and Studio's own secrets wherever they appear.

// Every pattern reads its text in linear time: whole messages are masked
// before they are cut, however long a sender made them.
const NAMES = 'api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|client[_-]?secret|secret|password|passwd|passphrase|pwd';
// Ordinary words too ("primary key: id"), so an unquoted value after a colon
// counts only when they end a longer name (SECRET_KEY: …).
const SHORT_NAMES = 'pass|key|sig|signature';

// The same names inside a camelCase one (dbPassword, userToken). Capitals
// count here, so patterns that use NAME are case-sensitive.
const CAMEL = '(?:Api|API)Key|(?:[Ss]ecret|[Pp]rivate|[Aa]ccess)Key|Token|Secret|Password|Passwd|Pwd|Pass';
const anyCase = names => names.replace(/[a-z]/g, c => `[${c}${c.toUpperCase()}]`);
// NAMES may end a longer word in any case (PGPASSWORD); the short ones may
// not (monkey, bypass).
const ENDING = `${anyCase(NAMES)}|${CAMEL}`;
const NAME = `(?:(?<![A-Za-z0-9])(?:${anyCase(`${SHORT_NAMES}|authorization|cookie`)})|${ENDING})`;
const HEADERS = 'authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api-key';
// The rest of a quoted text, up to the quote that opened it with as many
// backslashes (or the end): a and b are the opening's group numbers.
const REST = (a, b) => `[\\s\\S]*?(?:(?<!\\\\)\\${a}\\${b}|$)`;
// curl's -u, -sSu, --user and --proxy-user with name:password.
const CURL_USER = '((?<=\\s)(?:-[A-Za-z]*[uU][ \\t]+|-[uU]|--(?:proxy-)?user(?:[ \\t]+|=)))';
const CURL_QUOTED = new RegExp(`${CURL_USER}(\\\\*)(["'])(?:(?!\\3)[^:])*:${REST(2, 3)}`, 'g');
const CURL_PLAIN = new RegExp(`${CURL_USER}(?!:(?:\\s|$)|\\S*\\[secret: )[^\\s:"']*:[^\\s"']*`, 'g');

const PATTERNS = [
  // PEM private keys.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key]'],
  // Lists of header values: "set-cookie": ["a=b", "c=d"].
  [new RegExp(`\\b((?:${HEADERS})(?:\\\\*["'])?\\s*[:=]\\s*\\[\\s*)(\\\\*)(["'])${REST(2, 3)}(?:\\s*,\\s*(\\\\*)(["'])${REST(4, 5)})*`, 'gi'), '$1$2$3[redacted]$2$3'],
  // Quoted values inside a quoted text: \"password\":\"…\".
  [new RegExp(`(${NAME}(?:\\\\*["'])?\\s*[:=]\\s*)(\\\\+)(["'])${REST(2, 3)}`, 'g'), '$1$2$3[redacted]$2$3'],
  // Authorization, Cookie and similar header values.
  [new RegExp(`\\b(${HEADERS})(\\s*[:=](?!\\s*(?:\\[\\s*\\\\*|\\\\+)["'])\\s*)("?)[^\\r\\n"]+`, 'gi'), '$1$2$3[redacted]'],
  // Bearer and Basic tokens anywhere.
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  // JWT-shaped strings.
  [/\beyJ(?:(?!-eyJ)[A-Za-z0-9_-]){6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, '[token]'],
  // URL user info (https://user:pass@host, redis://:pass@host).
  [/(:\/\/)(?:[^\s/@:]+(?::[^\s/@]*)?|:[^\s/@]+)@/g, '$1[redacted]@'],
  // curl -u name:password.
  [/\bcurl\b(?:\\\n|[^\n])*/g, line => line.replace(CURL_QUOTED, '$1$2$3[redacted]$2$3').replace(CURL_PLAIN, '$1[redacted]')],
  // "password": 12345678, as a text so that JSON stays JSON.
  [new RegExp(`((?:${ENDING})(\\\\*["'])\\s*[:=]\\s*)-?\\d[\\w.+-]*`, 'g'), '$1$2[redacted]$2'],
  // password: '…', DB_PASSWORD="…" and "password": "…", up to the closing
  // quote (or the end, when it is missing).
  ...['"', "'"].map(q => [new RegExp(`(${NAME}["']?\\s*[:=]\\s*${q})[^${q}\\\\]*(?:\\\\[\\s\\S][^${q}\\\\]*)*`, 'g'), '$1[redacted]']),
  // key=value and password: value in query strings, forms and logs; not the
  // [secret: …] label an exact match left.
  [new RegExp(`(?<![A-Za-z0-9])(?!(?<=\\[)secret: )((?:${NAMES})[ \\t]*[:=][ \\t]*|(?:${SHORT_NAMES})=|(?<=[_-])(?:${SHORT_NAMES})[ \\t]*[:=][ \\t]*)(?!\\[secret: |\\\\+["'])[^&\\s"'<>]+`, 'gi'), '$1[redacted]'],
  // dbPassword=value, PGPASSWORD=value and dbPassword: value; not "ExpiredToken: …", an error's name.
  [new RegExp(`(?<![A-Za-z0-9])(?!(?<=\\[)secret: )([A-Za-z0-9]*(?:${ENDING})[ \\t]*=[ \\t]*|(?=[a-z]|[A-Z0-9]+[ \\t]*:)[A-Za-z0-9]*(?:${ENDING})[ \\t]*:[ \\t]*)(?!\\[secret: |\\\\+["'])[^&\\s"'<>]+`, 'g'), '$1[redacted]'],
];

// ANSI colour and cursor codes, then other control characters except tab
// and newline.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

export function stripControl(text) {
  return String(text).replace(ANSI, '').replace(CONTROL, ch => `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

// secrets: Map of value → label. Values shorter than 6 characters are not
// matched by substring (too many false hits) but are still caught by the
// patterns above when they appear as key=value.
export function createRedactor() {
  let secrets = [];
  return {
    setSecrets(map) {
      const list = [];
      for (const [value, label] of map) if (typeof value === 'string' && value.length >= 6) list.push([value, label]);
      // Longest first, so a secret containing another is masked whole.
      secrets = list.sort((a, b) => b[0].length - a[0].length);
    },
    get secretCount() { return secrets.length; },
    text(value, limit = 8192) {
      let text = stripControl(value ?? '');
      for (const [secret, label] of secrets) if (text.includes(secret)) text = text.split(secret).join(`[secret: ${label}]`);
      for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement);
      if (text.length > limit) text = text.slice(0, limit - 1) + '…';
      return text;
    },
  };
}
