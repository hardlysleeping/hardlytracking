/**
 * `SourceProvider` over a Paperback 0.9 source, in the worker.
 *
 * The seam does not move: the UI asks its nine questions and gets the same objects. What this file
 * does is translate, and every mapping below is a *measured* shape (`docs/paperback-runner-spike.md`,
 * live against `AssortedScans`, a `SAFE` JSON-API source):
 *
 * | our answer | source call | shape it really returned |
 * |---|---|---|
 * | a source | the bundle's export + `sourceName`/`baseUrl` | one export is one source; `contentRating` is `SAFE`/`MATURE`/`ADULT` |
 * | popular / latest | `getDiscoverSections()` then `getDiscoverSectionItems(section, { page })` | `{ id, title, type }`, then `{ items, metadata?: { page } }` |
 * | search | `getSearchResults({ title }, { page }, undefined)` | `{ items, metadata?: { page } }` |
 * | details | `getMangaDetails(mangaId)` | `{ mangaId, mangaInfo: { primaryTitle, thumbnailUrl, author, artist, synopsis, status, shareUrl } }` |
 * | chapters | `getChapters({ mangaId })` | `{ chapterId, title, volume, chapNum, publishDate: Date }` |
 * | pages | `getChapterDetails({ chapterId, sourceManga: { mangaId } })` | `{ pages: [url] }` — 8 real ones |
 *
 * Two things about those shapes are worth stating, because guessing the other way is wrong quietly:
 *
 * 1. **The page number is the second argument.** `getSearchResults(query, { page }, sortingOption)`
 *    — the third slot is the sort choice, not the page. Passing a number there searches page 1 and
 *    ignores the sort, which is exactly what a spike did before this file existed.
 * 2. **`publishDate` is a `Date` the source made up itself.** One measured source reported year
 *    53 085. A date that far ahead is not a chapter release, so it is dropped rather than shown.
 *
 * Ids are namespaced as everywhere else: a series is `paperback:<mangaId>`, a chapter is
 * `paperback:<mangaId>::<chapterId>` because `getChapterDetails` needs both and `pages()` is handed
 * only the chapter id.
 *
 * Nothing here writes read state. A Paperback source has no read-state call at all, so
 * `ownsProgress` is true and `setRead` refuses by name — a wrong read mark outlives the mistake.
 */
import {
  joinId,
  nativeId,
  type Chapter,
  type Page,
  type Paged,
  type ProviderKind,
  type Series,
  type Source,
  type SourceProvider,
} from "../../../../api/source";
import type { RunnerRuntime } from "../types";

export interface PaperbackProviderOptions {
  /** The namespace every id is emitted under. `paperback`, and only `paperback`. */
  kind: ProviderKind;
  packageId: string;
  runtime: RunnerRuntime;
}

const SERIES_SEPARATOR = "::";

/**
 * A chapter date this app will believe.
 *
 * Measured: `AssortedScans` reported `+053085-06-15` for a real chapter, and a year 53 085 printed
 * in a chapter row is worse than an empty date. Seven days of slack covers a source whose clock (or
 * release schedule) runs ahead of ours without letting a broken timestamp through.
 */
const FUTURE_SLACK_MS = 7 * 24 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A list row: `{ mangaId, title, imageUrl }` from a discover section or a search page. */
function seriesFromItem(kind: ProviderKind, raw: unknown): Series | null {
  if (!isRecord(raw)) return null;
  const native = text(raw.mangaId) ?? text(raw.id) ?? text(raw.manga_id);
  const title = text(raw.title) ?? text(raw.name);
  if (native === undefined || title === undefined) return null;
  const series: Series = { id: joinId(kind, native), provider: kind, title };
  const cover = text(raw.imageUrl) ?? text(raw.cover) ?? text(raw.thumbnailUrl);
  if (cover !== undefined) series.cover = cover;
  const subtitle = text(raw.subtitle);
  if (subtitle !== undefined) series.description = subtitle;
  return series;
}

/** `getMangaDetails` wraps everything in `mangaInfo`; `mangaId` is repeated at the top. */
function seriesFromDetails(kind: ProviderKind, packageId: string, raw: unknown, fallbackNativeId: string): Series {
  if (!isRecord(raw)) throw new Error(`${packageId} answered a title that is not an object`);
  const info = isRecord(raw.mangaInfo) ? raw.mangaInfo : raw;
  const id = text(raw.mangaId) ?? text(info.mangaId) ?? fallbackNativeId;
  const title = text(info.primaryTitle) ?? text(info.title);
  if (title === undefined) throw new Error(`${packageId} answered a title without a name`);
  const series: Series = { id: joinId(kind, id), provider: kind, title };
  const cover = text(info.thumbnailUrl) ?? text(info.imageUrl) ?? text(info.cover);
  if (cover !== undefined) series.cover = cover;
  const description = text(info.synopsis) ?? text(info.description);
  if (description !== undefined) series.description = description;
  // `author` and `artist` are separate fields here; a row shows one name, the writer's.
  const author = text(info.author) ?? text(info.artist);
  if (author !== undefined) series.author = author;
  const status = text(info.status);
  if (status !== undefined) series.status = status;
  // `secondaryTitles` are alternates, not a field this app has; `shareUrl` is the source's page.
  const url = text(info.shareUrl);
  if (url !== undefined) series.url = url;
  return series;
}

function chapterOf(kind: ProviderKind, packageId: string, mangaId: string, raw: unknown): Chapter {
  if (!isRecord(raw)) throw new Error(`${packageId} answered a chapter that is not an object`);
  const native = raw.chapterId ?? raw.id;
  const id = typeof native === "number" ? String(native) : text(native);
  if (id === undefined) throw new Error(`${packageId} answered a chapter without an id`);
  const name = text(raw.title) ?? text(raw.name) ?? id;
  const chapter: Chapter = {
    // The manga travels in the id because `getChapterDetails` needs both and `pages()` gets only the
    // chapter id. Chapter ids are numbers here, so `::` cannot collide with one.
    id: joinId(kind, `${mangaId}${SERIES_SEPARATOR}${id}`),
    seriesId: joinId(kind, mangaId),
    name,
    number: numberOf(raw.chapNum) ?? numberOf(raw.number) ?? 0,
    // The source does not say how many pages a chapter has until the pages are fetched.
    pageCount: 0,
    read: false,
  };
  const date = raw.publishDate;
  const at = date instanceof Date ? date.getTime() : typeof date === "string" ? Date.parse(date) : NaN;
  if (Number.isFinite(at) && at > 0 && at <= Date.now() + FUTURE_SLACK_MS) chapter.uploadedAt = at;
  return chapter;
}

function pageOf(packageId: string, raw: unknown, index: number): Page {
  const url = typeof raw === "string" ? text(raw) : isRecord(raw) ? text(raw.url) ?? text(raw.image) : undefined;
  if (url === undefined) throw new Error(`${packageId} answered a page without a url`);
  return { index, url };
}

/** `{ items, metadata?: { page } }` — `metadata` present is the source's own "there is more". */
function paged(kind: ProviderKind, packageId: string, raw: unknown): Paged<Series> {
  if (!isRecord(raw) || !Array.isArray(raw.items)) {
    throw new Error(`${packageId} answered a page of results that is not { items }`);
  }
  const items = raw.items.map((item) => seriesFromItem(kind, item)).filter((item): item is Series => item !== null);
  if (items.length === 0 && raw.items.length > 0) {
    throw new Error(`${packageId} answered ${raw.items.length} results with no usable id`);
  }
  return { items, hasNext: isRecord(raw.metadata) && typeof raw.metadata.page === "number" };
}

export function createPaperbackProvider(options: PaperbackProviderOptions): SourceProvider {
  const { kind, packageId, runtime } = options;
  const sourceId = joinId(kind, runtime.id);
  const native = (id: string): string => nativeId(id, kind);

  /**
   * The source's discover sections, asked once.
   *
   * `getDiscoverSectionItems` takes the section object itself, so the section has to be kept, not
   * just its id — and asking for the list on every Popular tap would be a second request the user
   * never asked for. A source with no "latest" section falls back to its first one: that is the
   * truth about a single-listing source, and it beats a Latest tab that errors.
   */
  let sectionsPromise: Promise<{ popular: unknown; latest: unknown }> | null = null;
  const sections = (): Promise<{ popular: unknown; latest: unknown }> => {
    sectionsPromise ??= (async () => {
      const raw = await runtime.call<unknown>("getDiscoverSections", []);
      const list = Array.isArray(raw) ? raw.filter(isRecord) : [];
      if (list.length === 0) throw new Error(`${packageId} declares no discover sections, so it has nothing to browse`);
      const label = (section: Record<string, unknown>): string =>
        `${String(section.id ?? "")} ${String(section.title ?? "")}`;
      const popular = list.find((section) => /popular|trending|hot|featured/i.test(label(section))) ?? list[0];
      const latest = list.find((section) => /latest|recent|new|update/i.test(label(section))) ?? list[0];
      return { popular, latest };
    })();
    return sectionsPromise;
  };

  const sectionPage = async (which: "popular" | "latest", page: number): Promise<Paged<Series>> => {
    const section = (await sections())[which];
    return paged(kind, packageId, await runtime.call("getDiscoverSectionItems", [section, { page }]));
  };

  const provider: SourceProvider = {
    kind,
    // A Paperback source has no read-state call, so this app's database is the only writer.
    ownsProgress: true,

    sources: async (): Promise<Source[]> => {
      const source: Source = { id: sourceId, provider: kind, name: runtime.name };
      if (runtime.lang !== undefined) source.lang = runtime.lang;
      if (runtime.website !== undefined) source.baseUrl = runtime.website;
      if (runtime.nsfw === true) source.nsfw = true;
      source.supportsLatest = true;
      return [source];
    },

    popular: async (_source, page) => sectionPage("popular", page),
    latest: async (_source, page) => sectionPage("latest", page),

    // The page goes in the *second* argument (`{ page }`); the third is the source's sort choice.
    search: async (_source, query, page) =>
      paged(kind, packageId, await runtime.call("getSearchResults", [{ title: query }, { page }, undefined])),

    details: async (series) =>
      seriesFromDetails(kind, packageId, await runtime.call("getMangaDetails", [native(series)]), native(series)),

    chapters: async (series) => {
      const manga = native(series);
      const raw = await runtime.call<unknown[]>("getChapters", [{ mangaId: manga }]);
      if (!Array.isArray(raw)) throw new Error(`${packageId} answered a chapter list that is not an array`);
      return raw.map((chapter) => chapterOf(kind, packageId, manga, chapter));
    },

    pages: async (chapterId) => {
      const [manga, chapter] = native(chapterId).split(SERIES_SEPARATOR);
      if (manga === undefined || chapter === undefined || manga === "" || chapter === "") {
        throw new Error(`${chapterId} does not name a manga and a chapter`);
      }
      const raw = await runtime.call<{ pages?: unknown }>("getChapterDetails", [
        { chapterId: chapter, sourceManga: { mangaId: manga } },
      ]);
      const pages = isRecord(raw) && Array.isArray(raw.pages) ? raw.pages : undefined;
      if (pages === undefined) throw new Error(`${packageId} answered a chapter without a page list`);
      return pages.map((page, index) => pageOf(packageId, page, index));
    },

    // Refused, not faked: nothing in this source's API can store a read mark.
    setRead: async () => {
      throw new Error(`${packageId} keeps no read state; this app's library does`);
    },
  };

  return provider;
}

/** Adapt a loaded source (`loadPaperback`) to the runtime this provider asks for. */
export function runtimeOf(loaded: {
  metadata: { id: string; name: string; website?: string; languages?: string[]; rating?: number };
  source: unknown;
  methods: string[];
}): RunnerRuntime {
  const methods = new Set(loaded.methods);
  const instance = loaded.source as Record<string, (...args: unknown[]) => unknown>;
  return {
    id: loaded.metadata.id,
    name: loaded.metadata.name,
    ...(loaded.metadata.website === undefined ? {} : { website: loaded.metadata.website }),
    ...(loaded.metadata.languages?.[0] === undefined ? {} : { lang: loaded.metadata.languages[0] }),
    ...(typeof loaded.metadata.rating === "number" && loaded.metadata.rating >= 2 ? { nsfw: true } : {}),
    supports: (method) => methods.has(method),
    call: async <T>(method: string, args: readonly unknown[]): Promise<T> => {
      if (!methods.has(method)) throw new Error(`${loaded.metadata.id} has no ${method}()`);
      return (await instance[method](...args)) as T;
    },
  };
}