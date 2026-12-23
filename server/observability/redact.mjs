const NAMES = 'api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|client[_-]?secret|secret|password|passwd|passphrase|pwd';
const SHORT_NAMES = 'pass|key|sig|signature';

const CAMEL = '(?:Api|API)Key|(?:[Ss]ecret|[Pp]rivate|[Aa]ccess)Key|Token|Secret|Password|Passwd|Pwd|Pass';
const anyCase = names => names.replace(/[a-z]/g, c => `[${c}${c.toUpperCase()}]`);
const ENDING = `${anyCase(NAMES)}|${CAMEL}`;
const NAME = `(?:(?<![A-Za-z0-9])(?:${anyCase(`${SHORT_NAMES}|authorization|cookie`)})|${ENDING})`;
const HEADERS = 'authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api-key';
const REST = (a, b) => `[\\s\\S]*?(?:(?<!\\\\)\\${a}\\${b}|$)`;
const CURL_USER = '((?<=\\s)(?:-[A-Za-z]*[uU][ \\t]+|-[uU]|--(?:proxy-)?user(?:[ \\t]+|=)))';
const CURL_QUOTED = new RegExp(`${CURL_USER}(\\\\*)(["'])(?:(?!\\3)[^:])*:${REST(2, 3)}`, 'g');
const CURL_PLAIN = new RegExp(`${CURL_USER}(?!:(?:\\s|$)|\\S*\\[secret: )[^\\s:"']*:[^\\s"']*`, 'g');

const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key]'],
  [new RegExp(`\\b((?:${HEADERS})(?:\\\\*["'])?\\s*[:=]\\s*\\[\\s*)(\\\\*)(["'])${REST(2, 3)}(?:\\s*,\\s*(\\\\*)(["'])${REST(4, 5)})*`, 'gi'), '$1$2$3[redacted]$2$3'],
  [new RegExp(`(${NAME}(?:\\\\*["'])?\\s*[:=]\\s*)(\\\\+)(["'])${REST(2, 3)}`, 'g'), '$1$2$3[redacted]$2$3'],
  [new RegExp(`\\b(${HEADERS})(\\s*[:=](?!\\s*(?:\\[\\s*\\\\*|\\\\+)["'])\\s*)("?)[^\\r\\n"]+`, 'gi'), '$1$2$3[redacted]'],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\beyJ(?:(?!-eyJ)[A-Za-z0-9_-]){6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, '[token]'],
  [/(:\/\/)(?:[^\s/@:]+(?::[^\s/@]*)?|:[^\s/@]+)@/g, '$1[redacted]@'],
  [/\bcurl\b(?:\\\n|[^\n])*/g, line => line.replace(CURL_QUOTED, '$1$2$3[redacted]$2$3').replace(CURL_PLAIN, '$1[redacted]')],
  [new RegExp(`((?:${ENDING})(\\\\*["'])\\s*[:=]\\s*)-?\\d[\\w.+-]*`, 'g'), '$1$2[redacted]$2'],
  ...['"', "'"].map(q => [new RegExp(`(${NAME}["']?\\s*[:=]\\s*${q})[^${q}\\\\]*(?:\\\\[\\s\\S][^${q}\\\\]*)*`, 'g'), '$1[redacted]']),
  [new RegExp(`(?<![A-Za-z0-9])(?!(?<=\\[)secret: )((?:${NAMES})[ \\t]*[:=][ \\t]*|(?:${SHORT_NAMES})=|(?<=[_-])(?:${SHORT_NAMES})[ \\t]*[:=][ \\t]*)(?!\\[secret: |\\\\+["'])[^&\\s"'<>]+`, 'gi'), '$1[redacted]'],
  [new RegExp(`(?<![A-Za-z0-9])(?!(?<=\\[)secret: )([A-Za-z0-9]*(?:${ENDING})[ \\t]*=[ \\t]*|(?=[a-z]|[A-Z0-9]+[ \\t]*:)[A-Za-z0-9]*(?:${ENDING})[ \\t]*:[ \\t]*)(?!\\[secret: |\\\\+["'])[^&\\s"'<>]+`, 'g'), '$1[redacted]'],
];

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

export function stripControl(text) {
  return String(text).replace(ANSI, '').replace(CONTROL, ch => `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

export function createRedactor() {
  let secrets = [];
  return {
    setSecrets(map) {
      const list = [];
      for (const [value, label] of map) if (typeof value === 'string' && value.length >= 6) list.push([value, label]);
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
