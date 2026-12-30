/**
 * Another app's downloads, read in place.
 *
 * Mihon keeps its downloads as `<root>/<manga title>/<chapter>/001.jpg…`, or `<chapter>.cbz` when
 * "save as CBZ" is on. Nothing here copies them: the tree is listed through a persisted URI grant,
 * a chapter's pages are listed when it is opened, and a page's bytes are read when it is drawn. The
 * phone holds one page at a time, exactly as it does for our own library.
 *
 * What this module owns is the interpretation — which entries are chapters, what a chapter is
 * called, what order they read in — so that part can be tested without a device. The shell owns the
 * documents, and answers through the `DownloadsFolder` plugin.
 */
import { mimeOf, naturalCompare, type ComicBook, type PageRequest } from "./comic";
import { keepCover } from "./cover";
import { openComic } from "./index";
import { mihonChapterDirName, mihonMangaDirName, mihonSourceDirName } from "./mihon-names";
import { nativePlugin, nativePlatform } from "../webview/native-bridge";
import type { LibraryStore } from "../db/store";
import { sourceOf } from "../backup/identity";
import type { Chapter, Page, Series, Source } from "../../api/source";

/** The shell's `DownloadsFolder` surface. */
export interface DownloadsFolderBridge {
  pick(): Promise<{ folder: MihonFolder | null }>;
  saved(): Promise<{ folder: MihonFolder | null }>;
  forget(): Promise<void>;
  latestBackup(options: { path: string }): Promise<{ name?: string; path?: string }>;
  scan(options?: { path?: string }): Promise<MihonScanAnswer>;
  chapter(options: { path: string }): Promise<{ pages: Array<{ name: string; path: string; mediaType?: string }> }>;
  file(options: { path: string }): Promise<{ base64: string }>;
  /** The one write: a chapter's CBZ, inside the folder the user granted. */
  write(options: { segments: string[]; base64: string }): Promise<{ path: string; bytes: number }>;
}

/** The chosen root, as the shell describes it. */
export interface MihonFolder {
  path: string;
  name: string;
}

/** One chapter: a folder of images, or a single archive/PDF file. */
export interface MihonChapter {
  name: string;
  /** The document handle a read goes through. Never a filesystem path — it is a content URI. */
  path: string;
  kind: "folder" | "file";
  /** `cbz`/`cbr`/`zip`/`pdf` for a file chapter. */
  ext: string;
  /** Bytes, for a file chapter the shell measured. A folder chapter is pages, not bytes. */
  bytes: number;
  pageCount?: number;
}

/** One title in the other app's library. */
export interface MihonSeries {
  title: string;
  source?: string;
  path: string;
  chapters: MihonChapter[];
}

export interface MihonScan {
  folder: MihonFolder | null;
  series: MihonSeries[];
}

interface MihonScanAnswer {
  folder?: { path?: unknown; name?: unknown } | null;
  series?: Array<{
    title?: unknown;
    source?: unknown;
    path?: unknown;
    chapters?: Array<{ name?: unknown; path?: unknown; kind?: unknown; ext?: unknown; mimeType?: unknown; bytes?: unknown; pageCount?: unknown }>;
  }>;
}

/** The extensions a chapter file can have, as the shell reports them. */
export const CHAPTER_EXTENSIONS = ["cbz", "cbr", "zip", "pdf"] as const;

/** The image extensions a chapter folder holds. Junk in the folder is skipped, never drawn. */
export const PAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "bmp"] as const;

function chapterExtension(name: string, mimeType: string): string {
  const named = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if ((CHAPTER_EXTENSIONS as readonly string[]).includes(named)) return named;
  return ({ "application/zip": "cbz", "application/x-cbz": "cbz", "application/x-rar-compressed": "cbr", "application/pdf": "pdf" } as Record<string, string>)[mimeType.toLowerCase()] ?? "";
}

function pageMimeType(name: string, mediaType = ""): string {
  if (isPageName(name)) return mimeOf(name);
  return mediaType.toLowerCase().startsWith("image/") ? mediaType : "image/jpeg";
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function count(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

export function isPageName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return (PAGE_EXTENSIONS as readonly string[]).includes(ext);
}

/**
 * A chapter name → the number it should sort by, or `null`.
 *
 * A chapter marker wins over a volume number: "Vol.2 Ch.14.5" is chapter 14.5, and taking the first
 * number in the string would file it next to chapter 2. Only when no chapter marker exists does the
 * first number in the name count. A chapter with no number sorts last rather than first: specials
 * after the run.
 */
export function chapterNumberOf(name: string): number | null {
  const marked = name.match(/ch(?:apter)?\.?\s*(\d+(?:\.\d+)?)/i)?.[1];
  const bare = name.match(/\d+(?:\.\d+)?/)?.[0];
  const found = marked ?? bare;
  if (found === undefined) return null;
  const value = Number(found);
  return Number.isFinite(value) ? value : null;
}

/** Chapters in reading order: numbered ones by number and name, then the unnumbered by name. */
export function orderChapters(chapters: readonly MihonChapter[]): MihonChapter[] {
  return [...chapters].sort((one, two) => {
    const left = chapterNumberOf(one.name);
    const right = chapterNumberOf(two.name);
    if (left !== null && right !== null && left !== right) return left - right;
    if (left === null && right !== null) return 1;
    if (left !== null && right === null) return -1;
    return naturalCompare(one.name, two.name);
  });
}

/**
 * The scan, normalised: readable series only, chapters ordered, nothing invented.
 *
 * A series with no usable chapter is dropped — a row that opens onto nothing is worse than no row.
 * A chapter path or name that is empty is dropped for the same reason.
 */
export function parseScan(answer: MihonScanAnswer | null | undefined): MihonScan {
  const folder = answer?.folder;
  const root: MihonFolder | null =
    folder === null || folder === undefined
      ? null
      : { path: text(folder.path), name: text(folder.name) };
  const series: MihonSeries[] = [];
  for (const row of answer?.series ?? []) {
    const title = text(row.title);
    const path = text(row.path);
    if (title === "" || path === "") continue;
    const chapters: MihonChapter[] = [];
    for (const entry of row.chapters ?? []) {
      const name = text(entry.name);
      const chapterPath = text(entry.path);
      if (name === "" || chapterPath === "") continue;
      const kind = entry.kind === "file" ? "file" : "folder";
      const ext = text(entry.ext).toLowerCase() || chapterExtension(name, text(entry.mimeType));
      if (kind === "file" && !(CHAPTER_EXTENSIONS as readonly string[]).includes(ext)) continue;
      chapters.push({ name, path: chapterPath, kind, ext, bytes: count(entry.bytes), ...(count(entry.pageCount) ? { pageCount: count(entry.pageCount) } : {}) });
    }
    if (chapters.length === 0) continue;
    const source = text(row.source);
    series.push({ title, path, ...(source === "" ? {} : { source }), chapters: orderChapters(chapters) });
  }
  series.sort((one, two) => naturalCompare(one.title, two.title));
  return { folder: root?.path === "" ? null : root, series };
}

/**
 * A chapter folder as a book: its pages are listed once, then read one at a time.
 *
 * `read` is the only thing that touches the device, which is what makes this testable and what keeps
 * a 200-page chapter from costing 200 reads before the first page appears.
 */
export function folderBook(pages: ReadonlyArray<{ name: string; path: string; mediaType?: string }>, read: (path: string) => Promise<Uint8Array>): ComicBook {
  const ordered = [...pages].filter((page) => isPageName(page.name) || (page.mediaType ?? "").toLowerCase().startsWith("image/")).sort((one, two) => naturalCompare(one.name, two.name));
  return {
    kind: "cbz",
    pageCount: ordered.length,
    async open(index: number, request?: PageRequest): Promise<Blob> {
      const page = ordered[index];
      if (page === undefined) throw new Error(`page ${index + 1} is past the end of this chapter`);
      const bytes = await read(page.path);
      if (bytes.length === 0) throw new Error(`${page.name} is empty`);
      void request;
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      return new Blob([copy.buffer], { type: pageMimeType(page.name, page.mediaType) });
    },
    close(): void {
      // Nothing is held between pages: the shell reads on demand and the reader drops each blob.
    },
  };
}

/**
 * Base64 → bytes, without `atob`: the packaged apps and the unit tests do not all have it, and a
 * silent empty result here reads as a corrupt page rather than as a bug in this file.
 */
export function decodeBase64(text: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const lookup = new Map<string, number>();
  for (let index = 0; index < alphabet.length; index += 1) lookup.set(alphabet[index] as string, index);
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let at = 0;
  let bits = 0;
  let store = 0;
  for (const character of clean) {
    const value = lookup.get(character);
    if (value === undefined) continue;
    store = (store << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at] = (store >> bits) & 0xff;
      at += 1;
    }
  }
  return out.subarray(0, at);
}

const PLUGIN = "DownloadsFolder";

async function loadBridge(): Promise<DownloadsFolderBridge | null> {
  try {
    if (nativePlatform() !== "android") return null;
    return nativePlugin<DownloadsFolderBridge>(PLUGIN);
  } catch {
    return null;
  }
}

/** Can this build read another app's folder at all? The UI hides the entry point when it cannot. */
export async function canReadDownloadsFolder(
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<boolean> {
  return (await load()) !== null;
}

/** The folder already chosen, or `null` — on a build with no shell, always `null`. */
export async function savedDownloadsFolder(
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<MihonFolder | null> {
  const bridge = await load();
  if (bridge === null) return null;
  try {
    const answer = await bridge.saved();
    return parseScan({ folder: answer?.folder ?? null, series: [] }).folder;
  } catch {
    return null;
  }
}

/** Ask the system for a tree, and remember it. `null` means the pick was cancelled. */
export async function pickDownloadsFolder(
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<MihonFolder | null> {
  const bridge = await load();
  if (bridge === null) throw new Error("this build cannot read another app's downloads");
  const answer = await bridge.pick();
  return parseScan({ folder: answer?.folder ?? null, series: [] }).folder;
}

/** Forget the chosen folder. The files are untouched: they belong to the other app. */
export async function forgetDownloadsFolder(
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<void> {
  const bridge = await load();
  if (bridge === null) return;
  await bridge.forget();
}

/** Read the newest backup only after the shell verifies the selected tree. */
export async function latestFolderBackup(
  path: string,
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
) {
  const bridge = await load();
  if (!bridge) throw new Error("Folder access is unavailable.");
  const file = await bridge.latestBackup({ path });
  if (!file.path || !file.name) return null;
  const { base64 } = await bridge.file({ path: file.path });
  return { name: file.name, bytes: decodeBase64(base64) };
}

export async function scanDownloadsFolder(
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
  path?: string,
): Promise<MihonScan> {
  const bridge = await load();
  if (!bridge) throw new Error("Folder access is unavailable.");
  return parseScan(await bridge.scan({ path }));
}

/** A chapter folder's pages, as a book the reader can draw one page at a time. */
export async function listDownloadsPages(
  chapter: MihonChapter,
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<Array<{ name: string; path: string; mediaType?: string }>> {
  const bridge = await load();
  if (bridge === null) throw new Error("this build cannot read another app's downloads");
  if (chapter.kind !== "folder") throw new Error(`${chapter.name} is a file, not a folder of pages`);
  const listing = await bridge.chapter({ path: chapter.path });
  const pages = Array.isArray(listing?.pages) ? listing.pages : [];
  return pages.filter((page) => isPageName(page.name) || (page.mediaType ?? "").toLowerCase().startsWith("image/")).sort((one, two) => naturalCompare(one.name, two.name));
}

/** How many pages a folder chapter holds, without reading one: the listing is the count. */
export async function countDownloadsPages(
  chapter: MihonChapter,
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<number> {
  try {
    return (await listDownloadsPages(chapter, load)).length;
  } catch {
    return 0;
  }
}

export async function openDownloadsChapter(
  chapter: MihonChapter,
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<ComicBook> {
  const bridge = await load();
  if (bridge === null) throw new Error("this build cannot read another app's downloads");
  const pages = await listDownloadsPages(chapter, load);
  if (pages.length === 0) throw new Error(`${chapter.name} has no page images in it`);
  return folderBook(pages, async (path) => {
    const answer = await bridge.file({ path });
    const bytes = decodeBase64(answer?.base64 ?? "");
    if (bytes.length === 0) throw new Error(`could not read a page of ${chapter.name}`);
    return bytes;
  });
}

/** A stable id from the folder's document handle: re-scanning the same title is a skip, not a copy. */
export function downloadsSeriesId(seriesPath: string): string {
  let hash = 0;
  for (let index = 0; index < seriesPath.length; index += 1) {
    hash = (hash * 31 + seriesPath.charCodeAt(index)) | 0;
  }
  return `local:mihondl:${(hash >>> 0).toString(36)}`;
}

export interface DownloadsImportResult {
  /** Titles added to the library. */
  series: number;
  /** Chapters indexed, all of them pointing at the other app's files. */
  chapters: number;
  /** Titles already in the library, by title, so the sentence can name them. */
  skipped: string[];
  /** Titles that could not be indexed, with the reason. */
  errors: string[];
}

export const MIHON_DOWNLOAD_KEY = "mihonDownload:";

/** A restored series can be read from its folder while the source is unavailable. */
export function preferLinkedDownloads(
  remoteId: string,
  linked: ReadonlySet<string>,
  sources: readonly Pick<Source, "id">[],
): boolean {
  if (!linked.size) return false;
  const { provider, sourceId } = sourceOf(remoteId);
  return provider === "dalvik" && sourceId !== undefined &&
    !sources.some(source => source.id === `dalvik:src:${sourceId}`);
}

export async function linkedMihonPages(
  store: LibraryStore,
  chapterId: string,
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<Page[] | null> {
  const chapter = await store.getPref<MihonChapter>(MIHON_DOWNLOAD_KEY + chapterId);
  if (chapter === undefined) return null;
  const comic = chapter.kind === "folder"
    ? await openDownloadsChapter(chapter, load)
    : await openComic(await readDownloadsFile(chapter, load), `${chapter.name}.${chapter.ext}`);
  return Array.from({ length: comic.pageCount }, (_, index) => ({
    index,
    url: `mihondl:${chapter.path}#${index}`,
    open: () => comic.open(index),
  }));
}

function folderNames(name: string, sanitize: (name: string, ascii: boolean) => string): string[] {
  return [name, sanitize(name, false), sanitize(name, true)].map((value) => value.toLowerCase());
}

function sourceNames(name: string) {
  // Older Mihon backups store Source.name, while the download tree can include the language.
  const bare = name.replace(/ \([a-z]{2,3}(?:[-_][a-z]{2,8})?\)$/i, "");
  return {
    full: folderNames(name, mihonSourceDirName),
    bare: folderNames(bare, mihonSourceDirName),
    qualified: bare !== name,
  };
}

async function matchRestoredChapters(
  store: LibraryStore,
  series: Series,
  files: MihonChapter[],
  prefs: Map<string, unknown>,
): Promise<Array<{ chapter: Chapter; file: MihonChapter }>> {
  const byName = new Map<string, Chapter[]>();
  for (const chapter of await store.listChapters(series.id)) {
    const value = prefs.get(`mihonScanlator:${chapter.id}`);
    const scanlator = typeof value === "string" ? value : undefined;
    const url = chapter.id.split(":").slice(3).join(":");
    const names = new Set([chapter.name]);
    for (const disallowNonAscii of [false, true]) {
      for (const hash of [false, true]) {
        for (const group of new Set([scanlator, undefined])) {
          names.add(mihonChapterDirName({ name: chapter.name, scanlator: group, url, disallowNonAscii, hash }));
        }
      }
    }
    for (const name of new Set([...names].map((name) => name.toLowerCase()))) {
      const matches = byName.get(name) ?? [];
      matches.push(chapter);
      byName.set(name, matches);
    }
  }
  const linked = new Map<string, { chapter: Chapter; file: MihonChapter }>();
  for (const file of files) {
    const matches = byName.get(file.name.toLowerCase());
    if (matches?.length !== 1 || linked.has(matches[0].id)) continue;
    linked.set(matches[0].id, { chapter: matches[0], file });
  }
  return [...linked.values()];
}

/** Index local files in place. A unique restore match keeps its original chapter ID and progress. */
export async function importDownloads(
  store: LibraryStore,
  scan: MihonScan,
  options: {
    onProgress?: (state: { title: string; done: number; total: number }) => void;
    load?: () => Promise<DownloadsFolderBridge | null>;
  } = {},
): Promise<DownloadsImportResult> {
  const result: DownloadsImportResult = { series: 0, chapters: 0, skipped: [], errors: [] };
  const prefs = new Map((await store.database.prefix<{ key: string; value: unknown }>("prefs", "mihon"))
    .map(row => [row.key, row.value]));
  const restored = new Map<string, Array<{ series: Series; source?: ReturnType<typeof sourceNames> }>>();
  for (const series of await store.listSeries()) {
    if (series.provider !== "dalvik") continue;
    const sourceId = series.id.split(":")[1];
    const name = prefs.get(`mihonSource:${sourceId}`);
    const source = typeof name === "string" && name ? sourceNames(name) : undefined;
    for (const title of new Set(folderNames(series.title, mihonMangaDirName))) {
      const candidates = restored.get(title) ?? [];
      candidates.push({ series, source });
      restored.set(title, candidates);
    }
  }

  for (const [done, row] of scan.series.entries()) {
    options.onProgress?.({ title: row.title, done, total: scan.series.length });
    try {
      const candidates = restored.get(row.title.toLowerCase()) ?? [];
      const source = row.source ? sourceNames(row.source) : undefined;
      const exact = source === undefined ? [] : candidates.filter((item) =>
        item.source?.full.some((name) => source.full.includes(name)));
      const compatible = source === undefined || exact.length > 0 ? exact : candidates.filter((item) =>
        item.source !== undefined && (!item.source.qualified || !source.qualified) &&
        item.source.bare.some((name) => source.bare.includes(name)));
      const match = compatible.length === 1 ? compatible[0] :
        candidates.length === 1 && (source === undefined || candidates[0].source === undefined) ? candidates[0] : undefined;
      const seriesId = downloadsSeriesId(row.path);
      const existing = await store.getSeries(seriesId);
      const oldChapters = existing === undefined ? [] : await store.listChapters(seriesId);
      const ordered = orderChapters(row.chapters);
      const matched = match === undefined ? [] : await matchRestoredChapters(store, match.series, ordered, prefs);
      const matchedFiles = new Set(matched.map(({ file }) => file.path));
      const byName = new Map<string, Chapter | null>();
      for (const chapter of oldChapters) byName.set(chapter.name, byName.has(chapter.name) ? null : chapter);
      const localChapters: Array<{ chapter: Chapter; file: MihonChapter }> = [];
      for (const [index, file] of ordered.entries()) {
        if (matchedFiles.has(file.path)) continue;
        const previous = byName.get(file.name);
        const id = previous?.id ?? `${seriesId}:ch:${encodeURIComponent(file.path)}`;
        const pageCount = previous?.pageCount || file.pageCount || (file.kind === "folder" ? await countDownloadsPages(file, options.load) : 0);
        if (file.kind === "folder" && pageCount === 0) continue;
        const chapter = previous ?? {
          id, seriesId, name: file.name, number: chapterNumberOf(file.name) ?? index + 1, pageCount, read: false,
        };
        localChapters.push({ chapter, file });
      }
      if (localChapters.length > 0 && existing === undefined) {
        let cover = "";
        const first = localChapters[0]?.file;
        if (first?.kind === "folder") {
          try {
            const book = await openDownloadsChapter(first, options.load);
            try {
              cover = await keepCover(seriesId, await book.open(0));
            } finally {
              book.close();
            }
          } catch {
            // An unreadable cover does not prevent the series from being indexed.
          }
        }
        await store.addSeries({ id: seriesId, provider: "local", title: row.title, ...(cover ? { cover } : {}) });
        result.series += 1;
      }

      if (localChapters.length > 0) {
        await store.putChapters(seriesId, localChapters.map(({ chapter }) => chapter));
      }
      const changes = [];
      for (const { chapter, file } of [...matched, ...localChapters]) {
        const key = MIHON_DOWNLOAD_KEY + chapter.id;
        const current = prefs.get(key) as MihonChapter | undefined;
        if (current?.path === file.path && current.bytes === file.bytes) continue;
        changes.push({ key, value: file });
        prefs.set(key, file);
      }
      for (let i = 0; i < changes.length; i += 400) await store.restorePrefs(changes.slice(i, i + 400));
      const linked = changes.length;
      if (matched.length === 0 && localChapters.length === 0) result.errors.push(`${row.title}: no readable chapter in it`);
      else if (linked === 0) result.skipped.push(row.title);
      result.chapters += linked;
    } catch (error) {
      result.errors.push(`${row.title}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  options.onProgress?.({ title: "", done: scan.series.length, total: scan.series.length });
  return result;
}

/** The writer an export uses: the same bridge, narrowed to the one call that writes. */
export async function downloadsWriter(
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<{ write: (options: { segments: string[]; base64: string }) => Promise<{ path: string; bytes: number }> }> {
  const bridge = await load();
  if (bridge === null) throw new Error("this build cannot write into another app's downloads");
  return { write: (options) => bridge.write(options) };
}

/** A file chapter's bytes (a CBZ), for the archive reader. */
export async function readDownloadsFile(
  chapter: MihonChapter,
  load: () => Promise<DownloadsFolderBridge | null> = loadBridge,
): Promise<Blob> {
  const bridge = await load();
  if (bridge === null) throw new Error("this build cannot read another app's downloads");
  const answer = await bridge.file({ path: chapter.path });
  const bytes = decodeBase64(answer?.base64 ?? "");
  if (bytes.length === 0) throw new Error(`could not read ${chapter.name}`);
  return new Blob([bytes.buffer as ArrayBuffer], { type: mimeOf(`${chapter.name}.${chapter.ext}`) });
}
