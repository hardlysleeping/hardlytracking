/**
 * The config a package needs, built from the app's own settings.
 *
 * A portable extension runs in a Worker with no storage, no `window` and no settings screen, so a
 * source that talks to the user's own server (Komga) cannot read its address or login by itself. It
 * is handed this on `load` and reads it as `api.config`. The alternative — putting the login in the
 * package manifest — would put a credential in a file the repository serves and would give the app
 * two places to edit one server, so the app's settings stay the only place.
 *
 * Only servers that are enabled and have a login are sent: a package that received a half-filled
 * entry would list a source that cannot answer.
 */
import type { ProviderKind } from "../../api/source";
import { hasLocalServer } from "../host";
import { komgaServerConfigured, komgaServers } from "../komga";

/** Whether an installed, enabled portable package already presents `kind`. */
export function portableCoversKind(
  rows: readonly { portable?: { kind: ProviderKind }; enabled?: boolean }[],
  kind: ProviderKind,
): boolean {
  return rows.some((row) => row.portable?.kind === kind && row.enabled !== false);
}

export function portableConfig(kind: ProviderKind): Record<string, unknown> {
  if (kind !== "komga") return {};
  return {
    servers: komgaServers()
      .filter((server) => server.enabled && komgaServerConfigured(server))
      .map((server) => {
        const entry: Record<string, unknown> = {
          id: server.id,
          label: server.label,
          baseUrl: server.baseUrl,
          username: server.username,
          password: server.password,
        };
        if (server.libraryId !== undefined && server.libraryId !== "") entry.libraryId = server.libraryId;
        return entry;
      }),
    // In a browser build Komga has no CORS headers at all, so every URL the package returns has to
    // be the app's own `/api/komga/<base>/…` hop, exactly as the native provider's `komgaUrl` does.
    proxied: hasLocalServer(),
    origin: typeof location === "undefined" ? "" : location.origin,
  };
}
