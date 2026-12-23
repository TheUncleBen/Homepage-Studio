import { createContext, useContext, useEffect, useState } from "react";

export const PREFERENCE_DEFAULTS = Object.freeze({
  searchEngine: "google",
  searchSuggestions: true,
  searchDescriptions: true,
  searchAddresses: true,
  searchOpens: "same",
  mode: "dashboard",
  motion: "system",
  clock: "dashboard",
  temperature: "dashboard",
});

export const SEARCH_ENGINES = Object.freeze({
  google: { name: "Google", url: "https://www.google.com/search?q=%s", suggestions: "Google" },
  duckduckgo: { name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s", suggestions: "DuckDuckGo" },
  bing: { name: "Bing", url: "https://www.bing.com/search?q=%s", suggestions: "Bing" },
  brave: { name: "Brave", url: "https://search.brave.com/search?q=%s", suggestions: "Brave" },
  startpage: { name: "Startpage", url: "https://www.startpage.com/do/search?q=%s" },
  kagi: { name: "Kagi", url: "https://kagi.com/search?q=%s" },
});

export const PreferencesContext = createContext({});

export function usePreferences() {
  const stored = useContext(PreferencesContext) || {};
  return { ...PREFERENCE_DEFAULTS, ...stored };
}

export function searchEngine(preferences) {
  if (preferences.searchEngine === "custom" && typeof preferences.searchUrl === "string")
    return { name: "your search engine", custom: true, url: preferences.searchUrl };
  return SEARCH_ENGINES[preferences.searchEngine] || SEARCH_ENGINES.google;
}

export const searchAddress = (engine, query) => engine.url.replace(/%s/g, encodeURIComponent(query));

export function viewedSettings(settings, preferences, editing) {
  if (editing || !["system", "dark", "light"].includes(preferences?.mode)) return settings;
  const theme = settings?.studioTheme && typeof settings.studioTheme === "object" ? settings.studioTheme : {};
  return { ...settings, studioTheme: { ...theme, mode: preferences.mode } };
}

export function useReducedMotion() {
  const { motion } = usePreferences();
  const [system, setSystem] = useState(false);
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setSystem(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return motion === "reduced" ? true : motion === "full" ? false : system;
}

export function withDisplayPreferences(widget, preferences) {
  if (!widget?.options) return widget;
  const options = { ...widget.options };
  if (widget.type === "datetime" && preferences.clock !== "dashboard") {
    options.format = { ...(options.format || {}), hour12: preferences.clock === "12" };
    delete options.format.hourCycle;
  }
  if (preferences.temperature !== "dashboard") {
    const metric = preferences.temperature === "c";
    if (["openmeteo", "openweathermap", "weatherapi", "resources", "glances"].includes(widget.type))
      options.units = metric ? "metric" : "imperial";
  }
  return { ...widget, options };
}
