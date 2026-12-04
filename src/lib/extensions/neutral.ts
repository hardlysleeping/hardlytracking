/**
 * Rows from the three ecosystems this app reads but cannot yet run.
 *
 * A repository index from Aidoku, Suwatte or Paperback is read like any other (see `src/lib/repos/`),
 * and the Extensions screen draws all of them in one list with one search. What differs is the
 * **host**: a Mihon row is an APK that the dalvik runtime installs, a portable row is one JavaScript
 * module this app runs itself, and an Aidoku `.aix`, a Suwatte `.stt` or a Paperback `index.js` needs
 * a host that does not exist in this build yet.
 *
 * That difference is data, here, rather than a branch inside the view: the screen asks
 * `installRoute(entry)` and draws either a button or the sentence that says which host is missing. A
 * row that cannot run is never offered an Install button — half-installing a package is the one
 * outcome worse than not listing it.
 *
 * `apkUrl` carries each ecosystem's own package URL (`.aix`, `.stt`, `<id>/index.js`). The field
 * keeps its Mihon name because the call sites already read it and its meaning is "the bytes for
 * this row".
 */
import type { RepoEntry, RepoIndex, RepoKind } from "../repos/index";
import type { ExtensionEntry } from "./index";

/** Every ecosystem a repository row can come from, minus this app's own portable format. */
export type EcosystemKind = Exclude<RepoKind, "portable">;

/** Where a row's bytes would be installed, when this build has somewhere to put them. */
export type InstallHost = "dalvik" | "portable-js";

export interface InstallRoute {
  /** `null` means nothing in this build can run the package yet. */
  host: InstallHost | null;
  /** Shown on the row in place of the Install button. Absent when `host` is set. */
  missing?: string;
  /** One short word for the badge: `Aidoku`, `Suwatte`, `Paperback`. */
  label?: string;
}

const MISSING: Record<string, { label: string; missing: string }> = {
  aidoku: {
    label: "Aidoku",
    missing:
      "an Aidoku source (.aix): this build has no Aidoku WASM host yet, so the list can be read but the package cannot run",
  },
  suwatte: {
    label: "Suwatte",
    missing:
      "a Suwatte runner (.stt): this build has no Suwatte JavaScript host yet, so the list can be read but the package cannot run",
  },
  paperback: {
    label: "Paperback",
    missing:
      "a Paperback source (index.js): this build has no Paperback JavaScript host yet, so the list can be read but the package cannot run",
  },
};

/**
 * Which host an entry belongs to.
 *
 * Undefined `ecosystem` is Mihon — the rows that existed before there was more than one ecosystem,
 * and the only ones an installed APK can be matched against.
 */
export function installRoute(entry: { ecosystem?: RepoKind; portable?: unknown }): InstallRoute {
  if (entry.portable !== undefined) return { host: "portable-js" };
  const ecosystem = entry.ecosystem;
  if (ecosystem === undefined || ecosystem === "mihon") return { host: "dalvik" };
  const known = MISSING[ecosystem];
  if (known === undefined) {
    return { host: null, label: ecosystem, missing: `${ecosystem} packages cannot run in this build` };
  }
  return { host: null, label: known.label, missing: known.missing };
}

/**
 * Project any ecosystem's index into the list the Extensions screen already draws.
 *
 * Nothing the screen shows is lost — name, id, version, icon, warning, languages, and the sources the
 * package exposes — and `ecosystem` is the one addition, so the screen can route instead of guess.
 * `lib` stays empty: no other ecosystem publishes an equivalent of Mihon's `extensionLib`, and
 * inventing one would have the update panel compare unrelated numbers.
 */
export function neutralEntries(index: RepoIndex): ExtensionEntry[] {
  const ecosystem: EcosystemKind | undefined = index.kind === "portable" ? undefined : index.kind;
  return index.entries.map((entry: RepoEntry): ExtensionEntry => {
    const row: ExtensionEntry = {
      name: entry.name,
      pkg: entry.id,
      version: entry.version,
      versionCode: entry.versionCode,
      lib: entry.lib ?? "",
      apkUrl: entry.packageUrl,
      contentWarning: entry.contentWarning,
      sources: entry.sources.map((source) => {
        const ref: ExtensionEntry["sources"][number] = { id: source.id, name: source.name, lang: source.lang };
        if (source.homeUrl !== undefined) ref.homeUrl = source.homeUrl;
        return ref;
      }),
    };
    if (ecosystem !== undefined) row.ecosystem = ecosystem;
    if (entry.iconUrl !== undefined && entry.iconUrl !== "") row.iconUrl = entry.iconUrl;
    return row;
  });
}
