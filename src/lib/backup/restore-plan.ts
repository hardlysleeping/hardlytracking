/**
 * What a restore should install after writing the files' rows.
 *
 * A backup restores *rows* and repository URLs, not APKs. Once the rows are in the store, every
 * series whose source has no enabled extension is a candidate for installation. The match is
 * deliberately narrow:
 *
 * - the repository must be one this device already has, or one named in the backup (the restore
 *   adds those before asking this question);
 * - the entry must expose the missing source id, or name the package a mapping row named;
 * - an installed but switched-off extension is left switched off — the fix is the switch, not a
 *   second APK;
 * - a package is installed once even when several restored series need it, and an unrelated
 *   repository row is never picked.
 *
 * Nothing here fetches, writes or installs. It is a pure decision over the parsed document's
 * missing sources and the entries read from repositories, so it can be tested without a device.
 */
import type { ExtensionEntry } from "../extensions/index";
import type { MissingSource } from "./identity";

/** One repository's index entries, keyed by the URL `installEntry` records on the row. */
export interface RepoCatalog {
  repoUrl: string;
  entries: readonly ExtensionEntry[];
}

export interface PlannedExtension {
  repoUrl: string;
  entry: ExtensionEntry;
}

export interface ExtensionInstallPlan {
  /** One per package to install, in the order the missing sources appear. */
  installs: PlannedExtension[];
  /** Missing because the extension is installed but switched off; never reinstalled. */
  disabled: MissingSource[];
  /** Missing enabled sources that no repository index offers. */
  unmatched: MissingSource[];
}

function exposesSource(entry: ExtensionEntry, sourceId: string): boolean {
  return sourceId !== "" && entry.sources.some((source) => source.id === sourceId);
}

/**
 * Match missing sources to repository entries.
 *
 * Source id wins over package name because it is the identity the runtime answers with; a mapping
 * row's package name is the fallback for a backup that names the APK but not the source id.
 */
export function planExtensionInstalls(
  missingSources: readonly MissingSource[],
  catalogs: readonly RepoCatalog[],
): ExtensionInstallPlan {
  const installs: PlannedExtension[] = [];
  const disabled: MissingSource[] = [];
  const unmatched: MissingSource[] = [];
  const byPackage = new Map<string, PlannedExtension>();

  for (const source of missingSources) {
    if (source.disabled === true) {
      disabled.push(source);
      continue;
    }

    let match: PlannedExtension | undefined;
    for (const catalog of catalogs) {
      const entry = catalog.entries.find((candidate) => exposesSource(candidate, source.sourceId));
      if (entry !== undefined) {
        match = { repoUrl: catalog.repoUrl, entry };
        break;
      }
    }
    if (match === undefined && source.packageName !== undefined && source.packageName !== "") {
      for (const catalog of catalogs) {
        const entry = catalog.entries.find((candidate) => candidate.pkg === source.packageName);
        if (entry !== undefined) {
          match = { repoUrl: catalog.repoUrl, entry };
          break;
        }
      }
    }

    if (match === undefined) {
      unmatched.push(source);
      continue;
    }
    if (!byPackage.has(match.entry.pkg)) {
      byPackage.set(match.entry.pkg, match);
      installs.push(match);
    }
  }

  return { installs, disabled, unmatched };
}
