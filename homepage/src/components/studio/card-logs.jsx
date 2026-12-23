import useSWR from "swr";

import { deploymentRequest, studioRequest } from "./api.mjs";
import { logsLink } from "./investigate";

const LEVEL = { 0: "CRIT", 1: "CRIT", 2: "CRIT", 3: "ERROR", 4: "WARN", 5: "NOTE", 6: "INFO", 7: "DEBUG" };

export function useLogsAllowed() {
  const { data } = useSWR("/studio/api/access", studioRequest, { revalidateOnFocus: false });
  return Boolean(data?.authEnabled && data?.dashboard?.id && data?.operations?.logs);
}

export default function CardLogs({ card }) {
  const { data: access } = useSWR("/studio/api/access", studioRequest, { revalidateOnFocus: false });
  const dashboardId = access?.dashboard?.id;
  const allowed = Boolean(access?.authEnabled && dashboardId && access?.operations?.logs && card.id);
  const query = allowed
    ? `/studio/api/ops/logs/search?${new URLSearchParams({ q: `panel:${card.id}`, dashboard: dashboardId, range: "24h", limit: "10" })}`
    : null;
  const { data, error } = useSWR(query, deploymentRequest, { refreshInterval: 60000 });
  if (!allowed) return null;
  if (error) return <p className="studio-chart-note">Logs can’t be read right now.</p>;
  if (!data) return <p className="studio-chart-note">Loading logs…</p>;
  const events = Array.isArray(data.events) ? data.events : [];
  if (!events.length) return <p className="studio-chart-note">Nothing logged for this widget in the last 24 hours.</p>;
  const Line = card.editing ? "span" : "a";
  const link = card.editing
    ? {}
    : {
        href: logsLink({ dashboardId, panelId: card.id, name: card.shownName, range: "24h" }),
        title: "Open these logs in Operations",
      };
  return (
    <ul className="studio-card-logs" aria-label="Recent logs">
      {events.map((event) => (
        <li key={`${event.id}-${event.ts}`}>
          <Line className="studio-log-line" data-severity={event.severity} {...link}>
            <span className="studio-log-level">{LEVEL[event.severity] ?? "INFO"}</span>
            {event.source_type === "browser" && (
              <span className="studio-log-source" title="Reported by a browser">
                {event.actor ? `${event.actor}'s browser` : "A browser"}
              </span>
            )}
            <span className="studio-log-message">{event.message}</span>
          </Line>
        </li>
      ))}
    </ul>
  );
}
