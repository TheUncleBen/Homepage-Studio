import { performance } from "perf_hooks";

import { promise as ping } from "ping";

import { serviceProxy } from "pages/api/services/proxy";
import { withAuth } from "utils/auth";
import { substituteEnvironmentVars } from "utils/config/config";
import { connectionTest, connectionTestResult, TEST_GROUP } from "utils/config/connection-test.mjs";
import { resolveWidgetConnection } from "utils/config/studio-connections.mjs";
import { certificateCheck, certificateClass } from "utils/proxy/certificate-check.mjs";
import { certificateSentence, fetchCertificate, issuerSentence } from "utils/proxy/certificate-info.mjs";
import { httpProxy } from "utils/proxy/http";
import { captureResponse, fromController } from "utils/studio/internal";
import widgets from "widgets/widgets";

const TEST_TIMEOUT_MS = 20_000;

export const config = { api: { bodyParser: { sizeLimit: "32kb" } } };

export const MAX_TESTED = 6;
export function testEndpoints(definition) {
  return Object.entries(definition?.mappings || {})
    .filter(([, mapping]) => mapping && !mapping.segments && (!mapping.method || mapping.method === "GET"))
    .slice(0, MAX_TESTED)
    .map(([name]) => name);
}
export function firstEndpoint(definition) {
  return testEndpoints(definition)[0];
}

const WIDGET_WIDE = ["certificate", "unreachable", "key", "permission"];
const ORDER = ["certificate", "unreachable", "key", "permission", "service", "address", "format", "unknown"];
export function combinedResult(results) {
  const failures = results.filter((result) => !result.ok);
  const wide = failures.filter((result) => WIDGET_WIDE.includes(result.kind));
  const passed = results.filter((result) => result.ok);
  if (passed.length && !wide.length) {
    const ms = Math.max(...passed.map((result) => result.ms ?? 0));
    return {
      ok: true,
      kind: "ok",
      message: `Connected in ${Math.max(1, Math.round(ms))} ms.`,
    };
  }
  const rank = (result) => {
    const at = ORDER.indexOf(result.kind);
    return at === -1 ? ORDER.length : at;
  };
  const worst = [...failures].sort((left, right) => rank(left) - rank(right))[0];
  if (!worst)
    return {
      ok: false,
      kind: "unknown",
      message: "The test didn't get the answer this widget expects. Check the address and key.",
    };
  const { ms, ...answer } = worst;
  return answer;
}

const CERTIFICATE_WORDS = {
  "tls-untrusted": "its certificate isn’t trusted by Studio",
  "tls-expired": "its certificate has expired",
  "tls-name": "its certificate is for a different name",
};

const shortMs = (ms) => (ms < 1 ? "<1 ms" : `${Math.round(ms)} ms`);

export async function statusCheck({ check, address, skipCertificateCheck }) {
  const typed = typeof address === "string" ? address.trim() : "";
  if (/HOMEPAGE_FILE_/.test(typed))
    return { ok: false, kind: "address", message: "A secret file can't be part of a status address." };
  const text = withReferences(resolveWidgetConnection({ url: typed }).url || typed);
  let url = null;
  try {
    url = new URL(text);
  } catch {
    url = null;
  }
  if (check === "ping") {
    const host = url ? url.hostname : text;
    if (!host || host.startsWith("-") || !/^[A-Za-z0-9.:[\]-]{1,253}$/.test(host))
      return { ok: false, kind: "address", message: "Enter a host name or address to ping." };
    const answer = await ping.probe(host.replace(/^\[|\]$/g, ""));
    const ms = Number(answer?.time);
    return answer?.alive
      ? { ok: true, kind: "up", message: Number.isFinite(ms) ? `Up · ${shortMs(ms)}` : "Up" }
      : { ok: false, kind: "down", message: "Down · no answer to ping" };
  }
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
    return { ok: false, kind: "address", message: "Enter a web address that starts with http:// or https://." };
  let started = performance.now();
  const checkCertificate = skipCertificateCheck !== true;
  let [status, , data, headers] = await httpProxy(url.href, { method: "HEAD", cookieJar: false, checkCertificate });
  let ms = performance.now() - started;
  if (status > 403) {
    started = performance.now();
    [status, , data, headers] = await httpProxy(url.href, { cookieJar: false, checkCertificate });
    ms = performance.now() - started;
  }
  if (headers === null) {
    const certificate = certificateClass(data);
    return certificate
      ? withCertificate(
          { ok: false, kind: "certificate", message: `Down · ${CERTIFICATE_WORDS[certificate]}` },
          url.href,
        )
      : { ok: false, kind: "down", message: "Down · no answer" };
  }
  return status <= 403
    ? { ok: true, kind: "up", message: `Up · ${shortMs(ms)}` }
    : { ok: false, kind: "down", message: `Down · answered ${status}` };
}

async function handler(req, res) {
  if (!fromController(req.headers["x-studio-internal"])) return res.status(404).end();
  if (req.method !== "POST") return res.status(405).end();
  if (req.body?.status) {
    let timer;
    const answer = await Promise.race([
      statusCheck(req.body.status).catch(() => ({ ok: false, kind: "down", message: "Down · the check failed" })),
      new Promise((resolve) => {
        timer = setTimeout(
          () => resolve({ ok: false, kind: "down", message: "Down · no answer in time" }),
          TEST_TIMEOUT_MS,
        );
      }),
    ]);
    clearTimeout(timer);
    return res.status(200).json(answer);
  }
  const draft = req.body?.widget;
  if (!draft || typeof draft !== "object" || Array.isArray(draft) || typeof draft.type !== "string")
    return res.status(400).json({ error: "Send the widget to test." });
  const type = draft.type === "calendar" ? "ical" : draft.type;
  const definition = widgets[type];
  if (!definition) return res.status(400).json({ error: "This widget type can't be tested." });
  const widget = withReferences(resolveWidgetConnection(draft));
  const endpoints = testEndpoints(definition);
  const runOne = async (endpoint) => {
    const { res: captured, result } = captureResponse();
    const request = {
      method: "GET",
      headers: {},
      query: { group: TEST_GROUP, service: "Test", index: "-1", ...(endpoint ? { endpoint } : {}) },
    };
    const started = performance.now();
    await connectionTest.run({ widget }, () =>
      certificateCheck.run({ check: req.body?.skipCertificateCheck !== true }, () => serviceProxy(request, captured)),
    );
    const ms = performance.now() - started;
    return { ...connectionTestResult({ status: result.status, body: result.body, ms }), ms };
  };
  let timer;
  let answered = false;
  const results = await Promise.race([
    (async () => {
      const out = [];
      for (const endpoint of endpoints.length ? endpoints : [undefined]) {
        if (answered) break;
        const one = await runOne(endpoint);
        out.push(one);
        if (!one.ok && WIDGET_WIDE.includes(one.kind)) break;
      }
      return out;
    })(),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), TEST_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  answered = true;
  if (!results)
    return res.status(200).json({ ok: false, kind: "unreachable", message: "The address didn't answer in time." });
  return res.status(200).json(await withCertificate(combinedResult(results), widget.url));
}

export async function withCertificate(answer, address) {
  if (answer?.kind !== "certificate" || typeof address !== "string") return answer;
  const sent = await fetchCertificate(address).catch(() => null);
  const sentence = sent
    ? [certificateSentence(sent.host, sent.info), issuerSentence(sent.info)].filter(Boolean).join(" ")
    : "";
  return sentence ? { ...answer, message: `${answer.message} ${sentence}` } : answer;
}

export function withReferences(value) {
  if (typeof value === "string")
    return value.includes("{{") ? substituteEnvironmentVars(value).replace(/[\r\n]+$/, "") : value;
  if (Array.isArray(value)) return value.map(withReferences);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withReferences(entry)]));
  return value;
}

export default withAuth(handler);
