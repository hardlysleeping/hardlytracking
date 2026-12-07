/**
 * `SourceProvider` over a Suwatte runner, in the worker.
 *
 * The seam does not move: the UI asks its nine questions and gets the same objects. What this file
 * does is translate, and the translations are the ones the runner's own measurements forced
 * (`docs/suwatte-runner-spike.md`):
 *
 * | our answer | runner call | shape it really returned |
 * |---|---|---|
 * | a source | `SourceMetadata` | one runner is one source; its `languages[0]` and `website` are the `lang`/`baseUrl` |
 * | popular / latest | `getItemList({key}, page)` with a feed key from `getHomePage()` | `{items, isLastPage}` |
 * | search | `getSearchResults({query}, page)` | `{items, isLastPage}` |
 * | details | `getContent(mangaId)` | `{title, coverImage, webUrl, summary, credits[], status: 2}` — **no id** |
 * | chapters | `getChapters(mangaId)` | `{id, number, title, date}` where `date` is ISO |
 * | pages | `getChapterPages(mangaId, chapterId)` | `{url}` per page |
 *
 * Two ids need care and both are the host's job, as in the portable provider: a **chapter** needs its
 * manga to fetch pages, so it is namespaced as `suwatte:<manga>::<chapter>` (runner chapter ids are
 * short aliases like `2tqg5PYX`, so `::` is unambiguous); and a **series** is `suwatte:<manga>`.
 *
 * Nothing here writes read state. The measured API has no read-state call, so `ownsProgress` is true
 * and `setRead` refuses by name — a wrong read mark is worse than a visible refusal.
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
import type { RunnerChapter, RunnerContent, RunnerPage, SuwatteSource } from "./host";

/** The smallest surface the provider needs from a loaded runner. A fake one is enough to test it. */
export interface SuwatteRunnerRuntime {
  /** `SourceMetadata.id` — the runner's own identity, used for the source row. */
  id: string;
  name: string;
  lang?: string;
  website?: string;
  nsfw?: boolean;
  /** Which methods this runner defines, so an absent one is absent instead of throwing on tap. */
  supports(method: string): boolean;
  call<T>(method: string, args: readonly unknown[]): Promise<T>;
}

export interface SuwatteProviderOptions {
  /** The namespace every id is emitted under. `suwatte`, and only `suwatte`. */
  kind: ProviderKind;
  packageId: string;
  runtime: SuwatteRunnerRuntime;
}

const SERIES_SEPARATOR = "::";

/** Suwatte's own status numbers, as seen on a live runner. Unknown values are left unspoken. */
const STATUS: Record<number, string> = { 1: "Ongoing", 2: "Completed", 3: "Hiatus", 4: "Cancelled" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function seriesOf(kind: ProviderKind, packageId: string, raw: unknown, fallbackNativeId: string): Series {
  if (!isRecord(raw)) throw new Error(`${packageId} answered a series that is not an object`);
  // `getContent` carries no id at all — the id is the one that was asked for.
  const id = text(raw.id) ?? fallbackNativeId;
  const title = text(raw.title);
  if (title === undefined) throw new Error(`${packageId} answered a series without a title`);
  const series: Series = { id: joinId(kind, id), provider: kind, title };
  const cover = text(raw.coverImage) ?? text(raw.cover);
  if (cover !== undefined) series.cover = cover;
  const summary = text(raw.summary) ?? text(raw.description);
  if (summary !== undefined) series.description = summary;
  const url = text(raw.webUrl) ?? text(raw.url);
  if (url !== undefined) series.url = url;
  // `credits: [{ name, role }]` — the author is the row's author; the artist is not a second field.
  const credits = Array.isArray(raw.credits) ? raw.credits.filter(isRecord) : [];
  const author = credits.find((credit) => /author|story|writer/i.test(String(credit.role ?? ""))) ?? credits[0];
  if (author !== undefined && text(author.name) !== undefined) series.author = text(author.name);
  const status = typeof raw.status === "number" ? STATUS[raw.status] : undefined;
  if (status !== undefined) series.status = status;
  return series;
}

function chapterOf(kind: ProviderKind, packageId: string, mangaId: string, raw: unknown): Chapter {
  if (!isRecord(raw)) throw new Error(`${packageId} answered a chapter that is not an object`);
  const id = text(raw.id);
  if (id === undefined) throw new Error(`${packageId} answered a chapter without an id`);
  const name = text(raw.title) ?? text(raw.name) ?? id;
  const number = typeof raw.number === "number" && Number.isFinite(raw.number) ? raw.number : 0;
  const chapter: Chapter = {
    // The manga is part of the id because `getChapterPages` needs both and `pages()` is only handed a
    // chapter id. Runner ids are short aliases, so the separator cannot collide with one.
    id: joinId(kind, `${mangaId}${SERIES_SEPARATOR}${id}`),
    seriesId: joinId(kind, mangaId),
    name,
    number,
    // The runner does not say how many pages a chapter has until the pages are fetched.
    pageCount: 0,
    read: false,
  };
  const parsed = typeof raw.date === "string" ? Date.parse(raw.date) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) chapter.uploadedAt = parsed;
  return chapter;
}

function pageOf(packageId: string, raw: unknown, index: number): Page {
  if (!isRecord(raw)) throw new Error(`${packageId} answered a page that is not an object`);
  const url = text(raw.url);
  if (url === undefined) throw new Error(`${packageId} answered a page without a url`);
  return { index, url };
}

function paged(kind: ProviderKind, packageId: string, raw: unknown, fallbackNativeId: string): Paged<Series> {
  if (!isRecord(raw) || !Array.isArray(raw.items)) {
    throw new Error(`${packageId} answered a page of results that is not { items, isLastPage }`);
  }
  return {
    items: raw.items.map((item) => seriesOf(kind, packageId, item, fallbackNativeId)),
    // `isLastPage` is the runner's word; ours is the opposite question.
    hasNext: raw.isLastPage !== true,
  };
}

export function createSuwatteProvider(options: SuwatteProviderOptions): SourceProvider {
  const { kind, packageId, runtime } = options;
  const sourceId = joinId(kind, runtime.id);
  const native = (id: string): string => nativeId(id, kind);

  /** The runner's feeds, asked once: `getItemList` takes a key and the key comes from the home page. */
  let feedsPromise: Promise<{ popular: string; latest: string }> | null = null;
  const feeds = (): Promise<{ popular: string; latest: string }> => {
    feedsPromise ??= (async () => {
      const home = await runtime.call<{ feeds?: unknown }>("getHomePage", []);
      const list = isRecord(home) && Array.isArray(home.feeds) ? home.feeds.filter(isRecord) : [];
      const keys = list.map((feed) => text(feed.id)).filter((key): key is string => key !== undefined);
      const popular = keys.find((key) => /popular|trending|hot/i.test(key)) ?? keys[0];
      const latest = keys.find((key) => /recent|latest|new/i.test(key)) ?? keys[keys.length - 1];
      if (popular === undefined || latest === undefined) {
        throw new Error(`${packageId} declares no home feeds, so it has nothing to browse`);
      }
      return { popular, latest };
    })();
    return feedsPromise;
  };

  const listPage = async (key: string, page: number): Promise<Paged<Series>> =>
    paged(kind, packageId, await runtime.call("getItemList", [{ key }, page]), native(sourceId));

  const provider: SourceProvider = {
    kind,
    // The runner has no read-state call, so this app's own database is the only writer.
    ownsProgress: true,

    sources: async (): Promise<Source[]> => {
      const source: Source = { id: sourceId, provider: kind, name: runtime.name };
      if (runtime.lang !== undefined) source.lang = runtime.lang;
      if (runtime.website !== undefined) source.baseUrl = runtime.website;
      if (runtime.nsfw === true) source.nsfw = true;
      source.supportsLatest = true;
      return [source];
    },

    popular: async (_source, page) => listPage((await feeds()).popular, page),
    latest: async (_source, page) => listPage((await feeds()).latest, page),
    search: async (_source, query, page) =>
      paged(kind, packageId, await runtime.call("getSearchResults", [{ query }, page]), native(sourceId)),

    details: async (series) =>
      seriesOf(kind, packageId, await runtime.call<RunnerContent>("getContent", [native(series)]), native(series)),

    chapters: async (series) => {
      const manga = native(series);
      const raw = await runtime.call<RunnerChapter[]>("getChapters", [manga]);
      if (!Array.isArray(raw)) throw new Error(`${packageId} answered a chapter list that is not an array`);
      return raw.map((chapter) => chapterOf(kind, packageId, manga, chapter));
    },

    pages: async (chapterId) => {
      const [manga, chapter] = native(chapterId).split(SERIES_SEPARATOR);
      if (manga === undefined || chapter === undefined || manga === "" || chapter === "") {
        throw new Error(`${chapterId} does not name a manga and a chapter`);
      }
      // A novel runner carries chapter *text* where a comic carries pages (`en.ldez.lnori`: 13
      // methods, `getChapterText` and no `getChapterPages`). Reading a novel is a shelf this app
      // does not have yet, so name that instead of reporting a missing method, which reads like a
      // broken runner.
      if (!runtime.supports("getChapterPages")) {
        if (runtime.supports("getChapterText")) {
          throw new Error(`${packageId} is a novel source — its chapters are text, and this app does not read novels yet`);
        }
        throw new Error(`${packageId} cannot list chapter pages`);
      }
      const raw = await runtime.call<RunnerPage[]>("getChapterPages", [manga, chapter]);
      if (!Array.isArray(raw)) throw new Error(`${packageId} answered a page list that is not an array`);
      return raw.map((page, index) => pageOf(packageId, page, index));
    },

    // Refused, not faked: nothing in this runner's API can store a read mark.
    setRead: async () => {
      throw new Error(`${packageId} keeps no read state; this app's library does`);
    },
  };

  return provider;
}

/** Adapt a loaded runner (`loadRunner`) to the runtime this provider asks for. */
export function runtimeOf(loaded: {
  metadata: { id: string; name: string; website?: string; languages?: string[]; rating?: number };
  source: SuwatteSource;
  methods: string[];
}): SuwatteRunnerRuntime {
  const methods = new Set(loaded.methods);
  const instance = loaded.source as unknown as Record<string, (...args: unknown[]) => unknown>;
  return {
    id: loaded.metadata.id,
    name: loaded.metadata.name,
    ...(loaded.metadata.website === undefined ? {} : { website: loaded.metadata.website }),
    ...(loaded.metadata.languages?.[0] === undefined ? {} : { lang: loaded.metadata.languages[0] }),
    // Suwatte's rating 2 is the mature tier, the same number its list uses for `contentWarning`.
    ...(typeof loaded.metadata.rating === "number" && loaded.metadata.rating >= 2 ? { nsfw: true } : {}),
    supports: (method) => methods.has(method),
    call: async <T>(method: string, args: readonly unknown[]): Promise<T> => {
      if (!methods.has(method)) throw new Error(`${loaded.metadata.id} has no ${method}()`);
      return (await instance[method](...args)) as T;
    },
  };
}

