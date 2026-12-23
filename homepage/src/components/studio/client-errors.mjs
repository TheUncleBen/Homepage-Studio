// Widget failures seen in this browser go to the dashboard's logs (Operations
// › Logs), so the people who look after it see what visitors see. Only with
// sign-in on (the controller refuses them otherwise), once per widget and
// message per page, a few at a time.
import { studioRequest } from "./api.mjs";

let enabled = false;
const seen = new Set();
let queue = [];
let timer = null;
const MAX_PER_PAGE = 30;
// The controller's limits for one request.
const MAX_REPORTS = 10;
const MAX_BYTES = 16 * 1024;
const fits = (errors) => new TextEncoder().encode(JSON.stringify({ errors })).length <= MAX_BYTES;

export function enableClientErrors(on) {
  enabled = Boolean(on);
}

export function reportClientError({ panel, widget, message, errorClass }) {
  if (!enabled || typeof window === "undefined" || !message) return;
  const key = `${panel ?? ""}\u0000${message}`;
  if (seen.has(key) || seen.size >= MAX_PER_PAGE) return;
  seen.add(key);
  // Never shortened here: only the controller can mask a saved key, and only a
  // whole one. A report too long for a request of its own is left out.
  const report = {
    panel: panel ?? undefined,
    widget: widget ?? undefined,
    message: String(message),
    ...(typeof errorClass === "string" ? { errorClass } : {}),
  };
  if (!fits([report])) return;
  queue.push(report);
  if (!timer) timer = setTimeout(flush, 2000);
}

function flush() {
  timer = null;
  let count = 1;
  while (count < Math.min(queue.length, MAX_REPORTS) && fits(queue.slice(0, count + 1))) count += 1;
  const errors = queue.slice(0, count);
  queue = queue.slice(count);
  if (queue.length) timer = setTimeout(flush, 2000);
  // Reporting must never disturb the dashboard.
  studioRequest("/studio/api/client-errors", { errors }).catch(() => {});
}

export function resetClientErrorsForTests() {
  enabled = false;
  seen.clear();
  queue = [];
  clearTimeout(timer);
  timer = null;
}
