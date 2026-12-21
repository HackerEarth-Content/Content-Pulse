import { api } from "./api";
import { useApi } from "./hooks/useApi";
import { roleOf } from "./routeManifest";

/** Who is looking, for pages the router doesn't hand `me` to. Shares the
 * cached /users/me so it costs nothing after the first page. */
export function useViewer() {
  const me = useApi(() => api.me(), [], { key: "me", staleMs: 5 * 60_000 });
  const role = me.data ? roleOf(me.data) : "member";
  const isLead = role === "admin" || role === "manager";
  const memberId = me.data?.member?.id ?? null;
  return {
    isLead,
    memberId,
    /** Profiles are lead-only, except your own. */
    canOpen: (id: number) => isLead || id === memberId,
  };
}
