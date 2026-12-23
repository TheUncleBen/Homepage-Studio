import { AsyncLocalStorage } from "node:async_hooks";

import { classifyError } from "../studio/error-classes.mjs";

export const certificateCheck = new AsyncLocalStorage();

export function checksCertificate() {
  return certificateCheck.getStore()?.check !== false;
}

export function serviceChecksCertificate(service) {
  return !(service && typeof service === "object" && service.skipCertificateCheck === true);
}

export function certificateClass(data) {
  const raw = data?.error?.rawError;
  if (!raw) return null;
  for (const code of [raw.code, raw.causeCode]) {
    if (typeof code !== "string") continue;
    const cls = classifyError({ code });
    if (cls?.startsWith("tls-")) return cls;
  }
  return null;
}
