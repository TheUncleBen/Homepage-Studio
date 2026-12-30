import useSWR from "swr";

import { studioRequest } from "./api.mjs";

export const SCOPE_LABEL = Object.freeze({ me: "Just me", dashboard: "This dashboard", everyone: "Everyone" });

export function useLibrary(enabled = true) {
  const { data, error, mutate } = useSWR(enabled ? "/studio/api/library" : null, (path) => studioRequest(path), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const change = async (body) => {
    const entry = ["rename", "update"].includes(body.action)
      ? [...(data?.widgets || []), ...(data?.looks || [])].find(
          (item) => item.id === body.id && item.scope === body.scope,
        )
      : null;
    const result = await studioRequest("/studio/api/library", entry ? { ...body, loaded: entry } : body);
    await mutate();
    return result;
  };
  return {
    loaded: Boolean(data),
    error,
    scopes: data?.scopes || [],
    looks: data?.looks || [],
    widgets: data?.widgets || [],
    change,
    refresh: mutate,
  };
}
