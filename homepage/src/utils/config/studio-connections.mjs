import { readFileSync, statSync } from "node:fs";

let cached = { file: null, mtimeMs: -1, size: -1, byId: new Map() };

function connections(file) {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return new Map();
  }
  if (!stat.isFile() || stat.size > 512 * 1024) return new Map();
  if (cached.file === file && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.byId;
  let byId = new Map();
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(value?.connections))
      byId = new Map(
        value.connections.filter((entry) => typeof entry?.id === "string").map((entry) => [entry.id, entry]),
      );
  } catch {
    byId = new Map();
  }
  cached = { file, mtimeMs: stat.mtimeMs, size: stat.size, byId };
  return byId;
}

const WHOLE = /^\{\{STUDIO_CONNECTION_([A-F0-9]{16})_(URL|KEY|USERNAME|PASSWORD)\}\}$/;
const FIELD = { url: "URL", key: "KEY", username: "USERNAME", password: "PASSWORD" };

export function resolveWidgetConnection(widget, file = process.env.STUDIO_CONNECTIONS_FILE) {
  if (!file || !widget || typeof widget !== "object" || Array.isArray(widget)) return widget;
  let next = widget;
  for (const [key, field] of Object.entries(FIELD)) {
    const match = typeof widget[key] === "string" ? WHOLE.exec(widget[key]) : null;
    if (!match || match[2] !== field) continue;
    const entry = connections(file).get(match[1]);
    const value = field === "URL" ? entry?.url : entry?.secrets?.[key];
    if (typeof value !== "string") continue;
    if (next === widget) next = { ...widget };
    next[key] = value;
  }
  return next;
}

export function resolveServiceConnections(groups, file = process.env.STUDIO_CONNECTIONS_FILE) {
  if (!file || !Array.isArray(groups)) return groups;
  const service = (config) => {
    if (!config || typeof config !== "object" || Array.isArray(config)) return config;
    const next = { ...config };
    if (config.widget) next.widget = resolveWidgetConnection(config.widget, file);
    if (Array.isArray(config.widgets)) next.widgets = config.widgets.map((w) => resolveWidgetConnection(w, file));
    return next;
  };
  const list = (items) =>
    items.map((entry) =>
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? Object.fromEntries(
            Object.entries(entry).map(([name, value]) => [name, Array.isArray(value) ? list(value) : service(value)]),
          )
        : entry,
    );
  return list(groups);
}
