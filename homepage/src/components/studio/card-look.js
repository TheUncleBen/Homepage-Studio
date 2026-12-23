import { createContext, useContext, useEffect, useMemo, useState } from "react";

import { appearanceTokens, contrastRatio } from "./appearance.mjs";
import { builtInIcon, builtInIconUrl } from "./icon-source.mjs";
import { exactColour, fitColour, inheritedBehaviour, inheritedLook, readBehaviour, readLook } from "./look.mjs";
import useSystemTheme from "./use-system-theme";

import { SettingsContext } from "utils/contexts/settings";

export const CardLookContext = createContext(null);
export const ValueSlotContext = createContext(null);
export const CardFitContext = createContext(null);
export const cardFits = new Map();
export function publishFit(id, result) {
  if (!id) return;
  cardFits.set(id, result);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("studio-card-fit", { detail: { id } }));
}
export function useCardFit(id) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!id || typeof window === "undefined") return undefined;
    const on = (event) => event.detail?.id === id && setTick((n) => n + 1);
    window.addEventListener("studio-card-fit", on);
    return () => window.removeEventListener("studio-card-fit", on);
  }, [id]);
  return id ? (cardFits.get(id) ?? null) : null;
}
export const widgetFields = new Map();

const liveCards = new Map();
export function cardLive(id) {
  let live = liveCards.get(id);
  if (!live) {
    live = { refreshers: new Map(), updatedAt: 0, interval: 0 };
    liveCards.set(id, live);
  }
  return live;
}
export function refreshCards(ids) {
  let count = 0;
  for (const id of ids) {
    const live = liveCards.get(id);
    if (!live?.refreshers.size) continue;
    live.refreshers.forEach((refresh) => refresh());
    count += 1;
  }
  return count;
}
export const canRefresh = (id) => Boolean(liveCards.get(id)?.refreshers.size);

export function dashboardLook(settings) {
  return readLook(settings?.studioTheme?.card);
}
const TARGET_FROM_NATIVE = { _self: "same", _blank: "new" };
export function dashboardBehaviour(settings) {
  const target = TARGET_FROM_NATIVE[settings?.target];
  return { ...readBehaviour(settings?.studioDefaults), ...(target ? { target } : {}) };
}
export function resolvedLook(settings, panel) {
  return inheritedLook(dashboardLook(settings), panel?.look);
}
export function resolvedBehaviour(settings, panel) {
  return inheritedBehaviour(dashboardBehaviour(settings), panel?.behaviour);
}

export function iconImageUrl(icon) {
  if (typeof icon !== "string" || !icon) return null;
  if (/^https?:\/\//i.test(icon) || icon.startsWith("/")) return icon;
  const prefix = icon.split("-")[0];
  if (prefix === "mdi" || prefix === "si") return null;
  const extension = icon.endsWith(".svg") ? "svg" : icon.endsWith(".webp") ? "webp" : "png";
  if (prefix === "sh") {
    const name = icon.replace("sh-", "").replace(/\.(svg|png|webp)$/, "");
    return `https://cdn.jsdelivr.net/gh/selfhst/icons@main/${extension}/${name}.${extension}`;
  }
  const builtIn = builtInIcon(icon);
  return builtIn ? builtInIconUrl(builtIn.name) : null;
}

const logoColours = new Map();

export function dominantColour(pixels) {
  const buckets = new Map();
  for (let index = 0; index < pixels.length; index += 4) {
    const [r, g, b, a] = [pixels[index], pixels[index + 1], pixels[index + 2], pixels[index + 3]];
    if (a < 160) continue;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const saturation = max === 0 ? 0 : (max - min) / max;
    const key = `${r >> 5},${g >> 5},${b >> 5}`;
    const weight = 0.15 + saturation * saturation * 2;
    const bucket = buckets.get(key) || { weight: 0, r: 0, g: 0, b: 0 };
    bucket.weight += weight;
    bucket.r += r * weight;
    bucket.g += g * weight;
    bucket.b += b * weight;
    buckets.set(key, bucket);
  }
  let best = null;
  for (const bucket of buckets.values()) if (!best || bucket.weight > best.weight) best = bucket;
  if (!best) return null;
  return `#${[best.r, best.g, best.b]
    .map((value) =>
      Math.round(value / best.weight)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function readLogoColour(url) {
  if (logoColours.has(url)) return logoColours.get(url);
  const promise = new Promise((resolve) => {
    if (typeof Image === "undefined" || typeof document === "undefined") return resolve(null);
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.decoding = "async";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 32;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(image, 0, 0, 32, 32);
        resolve(dominantColour(context.getImageData(0, 0, 32, 32).data));
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
  logoColours.set(url, promise);
  return promise;
}

export function useLogoColour(icon, wanted) {
  const url = wanted ? iconImageUrl(icon) : null;
  const [colour, setColour] = useState({ url: null, value: null });
  useEffect(() => {
    if (!url) return undefined;
    let live = true;
    readLogoColour(url).then((value) => live && setColour({ url, value }));
    return () => {
      live = false;
    };
  }, [url]);
  return colour.url === url ? colour.value : null;
}

const TINT = { soft: 0.1, medium: 0.18, strong: 0.28 };

function mixHex(first, second, amount) {
  const a = [1, 3, 5].map((i) => Number.parseInt(first.slice(i, i + 2), 16));
  const b = [1, 3, 5].map((i) => Number.parseInt(second.slice(i, i + 2), 16));
  return `#${a
    .map((value, i) =>
      Math.round(value * (1 - amount) + b[i] * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function useCardTheme() {
  const settings = useContext(SettingsContext)?.settings;
  const systemDark = useSystemTheme();
  return useMemo(() => {
    const { mode, tokens } = appearanceTokens(settings || {}, systemDark);
    return { ...tokens, mode, inkDark: "#141414" };
  }, [settings, systemDark]);
}

export function fillColours(look, logoColour, theme) {
  if (look.fill !== "tint" && look.fill !== "solid") return null;
  const own = look.colour && look.colour !== "logo";
  const source = own ? look.colour : logoColour || theme.accent;
  const exact = own && look.colourFit === "exact";
  if (look.fill === "solid") {
    const fitted = exact ? exactColour(source, theme) : fitColour(source, theme, look.strength);
    if (!fitted) return null;
    const muted =
      contrastRatio(mixHex(fitted.ink, fitted.fill, 0.3), fitted.fill) >= 4.5
        ? mixHex(fitted.ink, fitted.fill, 0.3)
        : fitted.ink;
    return { fill: fitted.fill, ink: fitted.ink, muted, source };
  }
  const tone = exact ? exactColour(source, theme) : fitColour(source, theme, "medium");
  if (!tone) return null;
  const fill = mixHex(theme.surface, tone.fill, TINT[look.strength] ?? TINT.medium);
  const ink = contrastRatio(theme.text, fill) >= 4.5 ? theme.text : tone.ink;
  const muted = contrastRatio(theme.muted, fill) >= 4.5 ? theme.muted : ink;
  return { fill, ink, muted, source };
}
