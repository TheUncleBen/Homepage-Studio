import { useTranslation } from "next-i18next/pages";
import { useEffect } from "react";

import { CLASS_SENTENCES, classifyError, STATUS_IN_MESSAGE } from "../../utils/studio/error-classes.mjs";

import CardValues, { lastValues } from "./card-values";
import { reportClientError } from "./client-errors.mjs";
import { usePreferences } from "./preferences";

function errorDetail(error) {
  let detail = error;
  if (typeof detail === "string") detail = { message: detail };
  else if (typeof detail === "number") detail = { message: `Error ${detail}` };
  if (detail?.data?.error) detail = detail.data.error;
  if (detail?.error && typeof detail.error === "object") detail = detail.error;
  else if (typeof detail?.error === "string") detail = { ...detail, message: detail.error };
  return detail;
}

export function errorClassOf(error) {
  const detail = errorDetail(error);
  if (typeof detail?.errorClass === "string" && CLASS_SENTENCES[detail.errorClass]) return detail.errorClass;
  const raw = detail?.rawError;
  for (const code of [raw?.code, raw?.causeCode]) {
    const cls = typeof code === "string" ? classifyError({ code }) : null;
    if (cls) return cls;
  }
  return classifyError({ message: typeof detail?.message === "string" ? detail.message : "" });
}

export function errorSummary(error) {
  const detail = errorDetail(error);
  const message = typeof detail?.message === "string" ? detail.message : "";
  const status = STATUS_IN_MESSAGE.exec(message)?.[1];
  const hints = {
    401: "the API key or password was refused",
    403: "the account is missing a permission",
    404: "the address or API path wasn't found",
    500: "the service reported an internal error",
    502: "a proxy in front of it didn't get an answer",
    503: "the service is unavailable",
    504: "it took too long to answer",
  };
  const cls = errorClassOf(error);
  if (cls === detail?.errorClass && cls !== "http-status") return CLASS_SENTENCES[cls];
  if (status && hints[status]) return `${status} · ${hints[status]}`;
  if (cls && cls !== "http-status" && CLASS_SENTENCES[cls]) return CLASS_SENTENCES[cls];
  return message.length > 0 && message.length <= 90 ? message : CLASS_SENTENCES["bad-response"];
}

const isCertificate = (error) => /^tls-/.test(errorClassOf(error) ?? "");

export default function CardError({ card, service, error, title, compact = false }) {
  const { t, i18n } = useTranslation();
  const { clock } = usePreferences();
  const name = service?.name || "this service";
  const summary = error?.code === "WIDGET_NOT_SET_UP" ? null : errorSummary(error);
  const errorClass = errorClassOf(error) ?? undefined;
  useEffect(() => {
    if (summary)
      reportClientError({
        panel: card.id,
        widget: service?.widget?.type ?? service?.name,
        message: `${name}: ${summary}`,
        errorClass,
      });
  }, [summary, errorClass, card.id, service?.widget?.type, service?.name, name]);
  if (error?.code === "WIDGET_NOT_SET_UP") {
    return (
      <div className="studio-card-state studio-card-setup" role="status">
        <strong>Not set up yet</strong>
        <span>Add the service address{card.onFix ? "" : " in its settings"}.</span>
        {card.onFix && (
          <button type="button" className="studio-text-button" onClick={card.onFix}>
            Open setup
          </button>
        )}
      </div>
    );
  }
  if (card.errors === "hide") {
    const last = card.id && lastValues.get(card.id);
    if (last) {
      return (
        <div className="studio-card-stale" title={t("widget.api_error")}>
          <CardValues card={{ ...card, stale: true, reportFields: undefined }} items={last.items} />
          <span className="studio-card-stale-note">
            Last value ·{" "}
            {new Date(last.at).toLocaleTimeString(i18n?.language || [], {
              hour: "2-digit",
              minute: "2-digit",
              ...(clock !== "dashboard" ? { hour12: clock === "12" } : {}),
            })}
          </span>
        </div>
      );
    }
    return (
      <div className="studio-card-state studio-card-quiet-error" role="status">
        <span>Not available right now</span>
      </div>
    );
  }
  const heading = title ?? `Can’t reach ${name}`;
  return (
    <div className={`studio-card-state studio-card-error${compact ? " studio-card-error-compact" : ""}`} role="status">
      {compact ? (
        <span className="studio-card-error-line" title={`${heading} · ${summary}`}>
          <span className="studio-card-error-heading">
            <strong>{heading}</strong> ·{" "}
          </span>
          {summary}
        </span>
      ) : (
        <>
          <strong>{heading}</strong>
          <span>{summary}</span>
        </>
      )}
      {card.onFix && (
        <button
          type="button"
          className="studio-text-button"
          onClick={() => card.onFix(isCertificate(error) ? "settings" : undefined)}
        >
          Fix in widget settings
        </button>
      )}
    </div>
  );
}
