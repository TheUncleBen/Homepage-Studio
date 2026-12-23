import { LIGHT_VARIANTS } from "./icon-variants.mjs";

export const BUILT_IN_ICON_BASE = "/studio-icons/webp";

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

export const builtInIconValue = (name) => `${name}.webp`;

const ICON_SETS = { mdi: "svg", si: "svg", sh: "webp" };
export function setIcon(icon) {
  const set = icon.split("-")[0];
  if (!Object.hasOwn(ICON_SETS, set)) return null;
  const colour = set === "sh" ? null : /#[a-f0-9]{6}$/i.exec(icon)?.[0];
  const name = icon
    .replace(`${set}-`, "")
    .replace(colour ? `-${colour}` : "", "")
    .replace(set === "sh" ? /\.(?:svg|png|webp)$/ : /\.svg$/, "");
  return { set, colour, url: `/studio-icons/${set}/${encodeURIComponent(name)}.${ICON_SETS[set]}` };
}

export function iconHref(icon, scope = (path) => path) {
  if (typeof icon !== "string" || !icon) return null;
  if (/^https?:/.test(icon)) return icon;
  if (icon.startsWith("/")) return scope(icon);
  const fromSet = setIcon(icon);
  if (fromSet) return fromSet.url;
  const builtIn = builtInIcon(icon);
  return builtIn ? builtInIconUrl(builtIn.name) : null;
}
