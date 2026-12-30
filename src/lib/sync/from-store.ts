/**
 * Turning this device's library into a sync document.
 *
 * The document is a *portable backup*: everything the app owns and nothing it does not. Read
 * marks live as `read:<chapterId>` prefs and positions in their own store, so both have to be
 * lifted out by name — that naming is the only coupling between the store and this file, and it
 * is written down once, here.
 *
 * What travels is what a *restore* needs to be readable rather than merely listed: the series
 * rows, their chapters, where the reader was (progress and position), the reading log, the
 * source mappings that say which extension owns a series, and the repositories that extensions
 * are installed from. APKs and pages never travel.
 */
import type { ProviderKind } from "../../api/source";
import type { LibraryStore } from "../db/store";
import type { SyncChapter, SyncDocument, SyncProgress, SyncReadState } from "./document";
import { emptyDocument } from "./document";

const READ_PREFIX = "read:";

/**
 * Preference keys that describe one device and must never travel in a backup.
 *
 * `downloadQueue` is a to-do list of chapters to fetch onto THIS machine; `sync.device` is this
 * device's identity in the merge. Importing either is not "bringing your settings over", it is
 * starting work and stealing an identity. `settings.adultDeclared` is an age declaration made by a
 * person on a device: the content level travels (it is a preference), the declaration does not — a
 * restored "Adult" falls back to Mature until somebody declares again, which is what `allows()` in
 * `lib/content/levels.ts` enforces.
 */
const LOCAL_ONLY_PREFIXES = ["downloadQueue", "sync.device", "cache.", "settings.adultDeclared"] as const;

/**
 * Stores that never travel, by name.
 *
 * `trackerAccounts` holds access and refresh tokens for the user's own tracker accounts. A backup
 * that carries them is a backup that leaks them the moment it is shared, mailed or uploaded — and a
 * token is not a setting, so there is nothing to import either.
 */
const LOCAL_ONLY_STORES = ["trackerAccounts"] as const;

export function travelsInBackup(store: string): boolean {
  return !LOCAL_ONLY_STORES.includes(store as (typeof LOCAL_ONLY_STORES)[number]);
}

function isLocalOnlyKey(key: string): boolean {
  if (key.startsWith("mihonDownload:")) return true;
  return LOCAL_ONLY_PREFIXES.some((prefix) => key === prefix || key.startsWith(`${prefix}.`));
}

/** Preferences that are view state, not user state: they travel, but as their own rows. */
const isReadKey = (key: string): boolean => key.startsWith(READ_PREFIX);

export interface BuildOptions {
  onProgress?: (done: number, total: number) => void;
  device: string;
  at?: number;
}

export async function documentFromStore(store: LibraryStore, options: BuildOptions): Promise<SyncDocument> {
  const at = options.at ?? Date.now();
  const doc = emptyDocument(options.device, at);
  const stamp = { at, device: options.device };

  const [series, categories, progress, prefs, sessions, tombstones, positions, mappings, repos] = await Promise.all([
    store.listSeries(),
    store.listCategories(),
    store.listProgress(),
    store.listPrefs(),
    store.listSessions(Number.POSITIVE_INFINITY),
    store.listTombstones(),
    store.listPositions(),
    store.listMappings(),
    store.listRepos(),
  ]);

  const savedIds = new Set(series.map(row => row.id));
  for (const known of await store.listKnownSeries()) {
    if (known.imported && !savedIds.has(known.id)) series.push(known.imported);
  }
  doc.series = series.map((row) => ({
    ...(!savedIds.has(row.id) ? { favorite: false } : {}),
    id: row.id,
    provider: row.provider,
    title: row.title,
    ...(row.cover === undefined ? {} : { cover: row.cover }),
    ...(row.author === undefined ? {} : { author: row.author }),
    ...(row.description === undefined ? {} : { description: row.description }),
    ...(row.status === undefined ? {} : { status: row.status }),
    categoryIds: row.categoryIds ?? [],
    ...stamp,
  }));

  // Chapters are the difference between a restored shelf and a shelf of dead rows: without them
  // the title opens to nothing until the source is asked again. `read` is left out on purpose —
  // the read mark is a `readState` row, and one fact must not have two carriers.
  const seriesOf = new Map<string, string>();
  const chapters: SyncChapter[] = [];
  for (const [index, row] of series.entries()) {
    if (index % 20 === 0) options.onProgress?.(index, series.length);
    for (const chapter of await store.listChapters(row.id)) {
      seriesOf.set(chapter.id, row.id);
      chapters.push({
        id: chapter.id,
        seriesId: row.id,
        name: chapter.name,
        number: chapter.number,
        pageCount: chapter.pageCount,
        ...(chapter.uploadedAt === undefined ? {} : { uploadedAt: chapter.uploadedAt }),
        ...stamp,
      });
    }
  }
  options.onProgress?.(series.length, series.length);
  doc.chapters = chapters;

  doc.categories = categories.map((row) => ({
    id: row.id,
    name: row.name,
    order: row.order,
    hidden: row.hidden,
    pinned: row.pinned,
    ...stamp,
  }));

  // A position row knows its chapter but not its series; the chapter rows do. When the
  // chapter is not on this device (never opened here) the series stays empty rather than
  // being invented — the merge can fill it from another device's document.
  doc.progress = progress.map<SyncProgress>((row) => ({
    chapterId: row.chapterId,
    seriesId: seriesOf.get(row.chapterId) ?? "",
    page: row.page,
    total: row.total,
    at: row.at,
    device: options.device,
  }));

  // The one row per series that Continue Reading reads. It is separate from progress because a
  // chapter position and a series position answer different questions.
  doc.positions = positions.map((row) => ({
    seriesId: row.seriesId,
    chapterId: row.chapterId,
    page: row.page,
    at: row.at,
    device: options.device,
  }));

  // History is small and it is the reason a restored device can say what was read.
  doc.history = (await store.listHistory(Number.POSITIVE_INFINITY)).map((row) => ({
    seriesId: row.seriesId,
    chapterId: row.chapterId,
    at: row.at,
    device: options.device,
  }));

  // The reading log travels because it is small metadata, not comic files: without it, History and
  // Stats would be a second device's guess at what happened here.
  doc.sessions = sessions.map((row) => ({
    id: row.id,
    seriesId: row.seriesId,
    sourceId: row.sourceId,
    chapterId: row.chapterId,
    startedAt: row.startedAt,
    ...(row.endedAt === undefined ? {} : { endedAt: row.endedAt }),
    startPage: row.startPage,
    endPage: row.endPage,
    pagesRead: row.pagesRead,
    ...(row.durationSeconds === undefined ? {} : { durationSeconds: row.durationSeconds }),
    completedChapter: row.completedChapter,
    at: row.endedAt ?? row.startedAt,
    device: options.device,
  }));

  // The mapping is what lets an import reattach a series to the extension that owns it — and what
  // lets it *say* the extension is missing instead of pretending the row still opens.
  doc.sourceMappings = mappings.map((row) => ({
    seriesId: row.seriesId,
    provider: row.provider as ProviderKind,
    sourceId: row.sourceId,
    ...(row.packageId === undefined ? {} : { packageId: row.packageId }),
    at: row.at,
    device: options.device,
  }));

  // Repositories travel by URL, never by index: the other device fetches the index itself.
  doc.repos = repos.map((row) => ({
    url: row.url,
    indexUrl: row.indexUrl,
    name: row.name,
    at: row.at,
    device: options.device,
  }));

  // A cleared history has to travel as a deletion, or the other device's copy would be merged
  // straight back in. The tombstone is the only fact that can win against a row — and it keeps
  // the time of the deletion, not the time of the export, so a later re-add still wins.
  doc.tombstones = tombstones.map((row) => ({ kind: row.kind, id: row.id, at: row.at, device: options.device }));

  doc.readState = prefs
    .filter((row) => isReadKey(row.key))
    .map<SyncReadState>((row) => ({
      chapterId: row.key.slice(READ_PREFIX.length),
      read: row.value === true,
      ...stamp,
    }));

  // Everything else in prefs is user state (reader mode, theme, the two category views) — except
  // the keys that describe THIS device. A download queue restored onto another machine would start
  // downloading chapters it never queued, and a copied `sync.device` would make two devices share
  // one identity in the merge. Those stay home.
  doc.preferences = prefs
    .filter((row) => !isReadKey(row.key) && !isLocalOnlyKey(row.key))
    .map((row) => ({ key: row.key, value: row.value, ...stamp }));

  return doc;
}
