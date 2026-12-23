import { studioRequest } from "./api.mjs";

let enabled = false;
const seen = new Set();
let queue = [];
let timer = null;
let leftOut = 0;
const MAX_PER_PAGE = 30;
const MAX_REPORTS = 10;
const MAX_BYTES = 16 * 1024;
const body = (errors) => ({ errors, ...(leftOut ? { leftOut } : {}) });
const fits = (errors) => new TextEncoder().encode(JSON.stringify(body(errors))).length <= MAX_BYTES;

export function enableClientErrors(on) {
  enabled = Boolean(on);
}

export function reportClientError({ panel, widget, message, errorClass }) {
  if (!enabled || typeof window === "undefined" || !message) return;
  const key = `${panel ?? ""}\u0000${message}`;
  if (seen.has(key) || seen.size >= MAX_PER_PAGE) return;
  seen.add(key);
  const report = {
    panel: panel ?? undefined,
    widget: widget ?? undefined,
    message: String(message),
    ...(typeof errorClass === "string" ? { errorClass } : {}),
  };
  if (fits([report])) queue.push(report);
  else leftOut += 1;
  if (!timer) timer = setTimeout(flush, 2000);
}

function flush() {
  timer = null;
  let count = 1;
  while (count < Math.min(queue.length, MAX_REPORTS) && fits(queue.slice(0, count + 1))) count += 1;
  const report = body(queue.slice(0, count));
  leftOut = 0;
  queue = queue.slice(count);
  if (queue.length) timer = setTimeout(flush, 2000);
  studioRequest("/studio/api/client-errors", report).catch(() => {});
}

export function resetClientErrorsForTests() {
  enabled = false;
  seen.clear();
  queue = [];
  leftOut = 0;
  clearTimeout(timer);
  timer = null;
}
