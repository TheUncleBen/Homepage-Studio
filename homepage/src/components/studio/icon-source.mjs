import { LIGHT_VARIANTS } from "./icon-variants.mjs";

export const BUILT_IN_ICON_BASE = "/studio-icons/webp";
export const BUILT_IN_ICON_CDN = "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons";

const OTHER = /^(?:mdi-|si-|sh-|https?:|\/)/;
const BUILT_IN = /^([^/?#]{1,100}?)(?:\.(png|svg|webp))?$/;

export function builtInIcon(icon) {
  if (typeof icon !== "string" || OTHER.test(icon)) return null;
  const match = BUILT_IN.exec(icon);
  return match ? { name: match[1], format: match[2] || "png" } : null;
}

export function builtInIconUrl(name, { dark = false } = {}) {
  const chosen = (dark && LIGHT_VARIANTS[name]) || name;
  return `${BUILT_IN_ICON_BASE}/${encodeURIComponent(chosen)}.webp`;
}

export function builtInIconCdnUrl(name, { format = "webp" } = {}) {
  return `${BUILT_IN_ICON_CDN}/${format}/${encodeURIComponent(name)}.${format}`;
}

export const builtInIconValue = (name) => `${name}.webp`;

const ICON_SETS = {
  mdi: "https://cdn.jsdelivr.net/npm/@mdi/svg@latest/svg/",
  si: "https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/",
};
export function iconHref(icon, scope = (path) => path) {
  if (typeof icon !== "string" || !icon) return null;
  if (/^https?:/.test(icon)) return icon;
  if (icon.startsWith("/")) return scope(icon);
  const prefix = icon.split("-")[0];
  if (prefix === "sh") {
    const format = /\.(svg|webp)$/.exec(icon)?.[1] || "png";
    return `https://cdn.jsdelivr.net/gh/selfhst/icons@main/${format}/${encodeURIComponent(icon.slice(3).replace(/\.(svg|png|webp)$/, ""))}.${format}`;
  }
  if (ICON_SETS[prefix])
    return `${ICON_SETS[prefix]}${encodeURIComponent(icon.slice(prefix.length + 1).replace(/\.svg$/, ""))}.svg`;
  const builtIn = builtInIcon(icon);
  return builtIn ? builtInIconUrl(builtIn.name) : null;
}
