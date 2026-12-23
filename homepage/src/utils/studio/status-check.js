import { CLASS_SENTENCES } from "./error-classes.mjs";

const tenths = (ms) => (Number.isFinite(Number(ms)) ? Math.round(Number(ms) * 10) / 10 : undefined);
export function statusFrom(kind, data) {
  if (!data || data.error) return { state: "down" };
  if (kind === "ping") return data.alive ? { state: "up", ms: tenths(data.time) } : { state: "down" };
  if (data.reachable === false)
    return data.certificate && CLASS_SENTENCES[data.certificate]
      ? { state: "down", text: CLASS_SENTENCES[data.certificate] }
      : { state: "down" };
  return data.status > 403 ? { state: "down", code: data.status } : { state: "up", ms: tenths(data.latency) };
}

export const statusKind = (check) => (check === "ping" ? "ping" : check === "web" ? "siteMonitor" : null);
