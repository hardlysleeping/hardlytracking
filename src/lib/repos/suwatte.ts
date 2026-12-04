/**
 * Suwatte source lists (catalogVersion 2).
 *
 * `<base>/sources.json` is the whole list:
 *
 * ```json
 * { "catalogVersion": 2, "generatedAt": "…", "listName": "Example Source List",
 *   "sources": [ { "id": "en.example", "name": "Example", "version": 1.4,
 *                  "website": "https://example.org", "thumbnail": "example.png",
 *                  "languages": ["en"], "rating": 2, "path": "en.example",
 *                  "variantId": "en.example", "sourceId": "example",
 *                  "environment": "jsc", "capabilities": ["signIn"] } ] }
 * ```
 *
 * Verified against a live list (145 entries) rather than read off the app's Swift: every entry
 * carries `path`, `thumbnail`, `variantId`, `sourceId` and `environment`, and `version` is a
 * **number** — the app compares it numerically, so `1.10` sorts below `1.9`. `minSupportedAppVersion`
 * is optional and absent from that list.
 *
 * URLs: the package is `<base>/sources/<path>.stt` (a compiled runner bundle, no archive) and the
 * picture is `<base>/assets/<thumbnail>`. Both resolve against the list's own address, because a
 * list and its assets are served from one origin. Nothing here downloads or runs a bundle — Suwatte
 * runners need the JS host, which is a separate card.
 *
 * The pre-2 list shape (`RunnerList{listName, runners[]}`) is refused by name: it names a runner
 * environment but no artifact path, so a parser for it would have to guess where the bundle lives.
 */

import { absoluteUrl, arrayOf, contentWarningOf, isRecord, uniqueLangs } from "./index";
import type { RepoEntry, RepoIndex } from "./index";

export function parseSuwatteRepo(raw: unknown, base: string): RepoIndex {
  if (!isRecord(raw) || !Array.isArray(raw.sources)) {
    if (isRecord(raw) && Array.isArray(raw.runners)) {
      throw new Error(
        "a legacy Suwatte runner list (`runners`) has no artifact path — this build reads catalogVersion 2 lists, which carry `sources` with a `path`",
      );
    }
    throw new Error("not a Suwatte source list: expected an object with a `sources` array");
  }
  const name = typeof raw.listName === "string" && raw.listName !== "" ? raw.listName : "Suwatte source list";
  const entries: RepoEntry[] = [];

  for (const item of raw.sources) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id : "";
    if (id === "") continue;
    const path = typeof item.path === "string" && item.path !== "" ? item.path : id;
    const displayName = typeof item.name === "string" && item.name !== "" ? item.name : id;
    const langs = uniqueLangs(arrayOf(item.languages).filter((l): l is string => typeof l === "string"));
    const numeric = typeof item.version === "number" && Number.isFinite(item.version) ? item.version : Number(item.version);
    const entry: RepoEntry = {
      kind: "suwatte",
      id,
      name: displayName,
      version: Number.isFinite(numeric) ? String(numeric) : String(item.version ?? "0"),
      // A number, not a string: the app orders `1.10` below `1.9`, so this must stay numeric.
      versionCode: Number.isFinite(numeric) ? numeric : 0,
      packageUrl: absoluteUrl(`sources/${path}.stt`, base),
      contentWarning: contentWarningOf(item.rating),
      langs,
      sources: [
        {
          id: typeof item.variantId === "string" && item.variantId !== "" ? item.variantId : id,
          name: displayName,
          lang: langs[0] ?? "",
          ...(typeof item.website === "string" ? { homeUrl: item.website } : {}),
        },
      ],
    };
    if (typeof item.thumbnail === "string" && item.thumbnail !== "") {
      entry.iconUrl = absoluteUrl(`assets/${item.thumbnail}`, base);
    }
    // Which JavaScript runtime the bundle was built for (`jsc` / `webkit`) — the host that may run it.
    if (typeof item.environment === "string" && item.environment !== "") entry.host = item.environment;
    if (typeof item.minSupportedAppVersion === "string" && item.minSupportedAppVersion !== "") {
      entry.minHostVersion = item.minSupportedAppVersion;
    } else if (typeof item.minSupportedAppVersion === "number") {
      entry.minHostVersion = String(item.minSupportedAppVersion);
    }
    entries.push(entry);
  }

  return { kind: "suwatte", name, entries };
}
