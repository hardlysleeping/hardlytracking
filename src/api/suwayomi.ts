/** User-owned Suwayomi transport. Provider IDs and read-state stay on the existing Mihon seam. */
import { createMihonProvider, type MihonTransport } from "./mihon";
import { nativeId, type ServerCategory, type ServerManagement, type SourceProvider, type Series, type Paged } from "./source";
import { transport } from "./transport";
import { hasLocalServer } from "../lib/host";
import { RUNTIME_DEADLINE_MS, withDeadline } from "../lib/deadline";
import type { SuwayomiSettings } from "../lib/suwayomi";

const Q_CATEGORIES = `query Categories { categories { nodes { id name default isDefaultCategory } } }`;
const Q_MANGA_CATEGORIES = `query MangaCategories($id: Int!) {
  manga(id: $id) { categories { nodes { id } } }
}`;
const Q_DOWNLOADED_CHAPTERS = `query DownloadedChapters($mangaId: Int!) {
  chapters(condition: { mangaId: $mangaId }, first: 10000) { nodes { id isDownloaded } }
}`;
const M_UPDATE_MANGA_LIBRARY = `mutation UpdateMangaLibrary($input: UpdateMangaInput!) {
  updateManga(input: $input) { manga { id inLibrary } }
}`;
const M_DELETE_DOWNLOADED_CHAPTERS = `mutation DeleteDownloadedChapters($input: DeleteDownloadedChaptersInput!) {
  deleteDownloadedChapters(input: $input) { chapters { id } }
}`;
const M_UPDATE_MANGA_CATEGORIES = `mutation UpdateMangaCategories($input: UpdateMangaCategoriesInput!) {
  updateMangaCategories(input: $input) { manga { id } }
}`;
const M_CREATE_CATEGORY = `mutation CreateCategory($input: CreateCategoryInput!) {
  createCategory(input: $input) { category { id name default isDefaultCategory } }
}`;
const M_REFRESH_SERIES = `mutation RefreshSeries($input: FetchMangaAndChaptersInput!) {
  fetchMangaAndChapters(input: $input) { manga { id } chapters { id } }
}`;

interface RawSuwayomiCategory {
  id: number;
  name: string;
  default?: boolean;
  isDefaultCategory?: boolean;
}

export function mapSuwayomiCategory(raw: RawSuwayomiCategory): ServerCategory {
  return { id: raw.id, name: raw.name, default: raw.default === true || raw.isDefaultCategory === true };
}

export function normalizeSuwayomiBase(value: string): string {
  const url = new URL(value.trim());
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Suwayomi needs an http(s) address without embedded credentials, query or fragment");
  }
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/api$/i, "");
  return url.toString().replace(/\/+$/, "");
}

function encodeBase(value: string): string {
  let bytes = "";
  for (const byte of new TextEncoder().encode(value)) bytes += String.fromCharCode(byte);
  return btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Never attach a saved password to an absolute asset on a different origin. */
export function suwayomiUrl(
  baseUrl: string, path: string, proxied = hasLocalServer(),
  origin = typeof location === "undefined" ? "" : location.origin,
): string {
  const base = normalizeSuwayomiBase(baseUrl);
  const root = new URL(base);
  const apiRoot = `${root.pathname.replace(/\/+$/, "")}/api/`;
  let target: URL;
  if (/^https?:\/\//i.test(path)) target = new URL(path);
  else if (path.startsWith("/api/")) target = new URL(`${root.pathname.replace(/\/+$/, "")}${path}`, root.origin);
  else target = new URL(path.replace(/^\//, ""), `${base}/api/`);
  if (target.origin !== root.origin || !target.pathname.startsWith(apiRoot) || target.username || target.password) {
    throw new Error("Suwayomi asset must stay on its configured origin and API path");
  }
  const tail = `${target.pathname.slice(root.pathname.replace(/\/+$/, "").length)}${target.search}`;
  return proxied ? `${origin}/api/suwayomi/${encodeBase(base)}${tail}` : target.href;
}

export function suwayomiAuthHeaders(settings: SuwayomiSettings): Record<string, string> {
  if (settings.username === "" && settings.password === "") return {};
  let bytes = "";
  for (const byte of new TextEncoder().encode(`${settings.username}:${settings.password}`)) bytes += String.fromCharCode(byte);
  return { authorization: `Basic ${btoa(bytes)}` };
}

export interface SuwayomiOptions extends SuwayomiSettings {
  fetchImpl?: typeof fetch;
  proxied?: boolean;
  origin?: string;
  deadlineMs?: number;
}

export function suwayomiTransport(options: SuwayomiOptions): MihonTransport {
  const headers = suwayomiAuthHeaders(options);
  const request = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => transport(String(input), init));
  const asset = (path: string) => suwayomiUrl(options.baseUrl, path, options.proxied, options.origin);
  return {
    asset,
    async gql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
      // The deadline includes body parsing: a server may send headers and never finish its JSON.
      return withDeadline((async () => {
        const response = await request(asset("graphql"), {
          method: "POST", headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ query, variables }), redirect: "error",
        });
        if (response.status === 401 || response.status === 403) throw new Error(`Suwayomi refused that login (${response.status})`);
        if (!response.ok) throw new Error(`Suwayomi answered ${response.status}`);
        const body = await response.json() as { data?: T; errors?: Array<{ message?: string }> };
        if (body.errors?.length) throw new Error(body.errors[0]?.message ?? "Suwayomi GraphQL error");
        if (body.data === undefined || body.data === null) throw new Error("Suwayomi returned no data");
        return body.data;
      })(), options.deadlineMs ?? RUNTIME_DEADLINE_MS, "your Suwayomi server");
    },
  };
}

/** Decorate only image credentials; browsing, chapters, readState and setRead remain Mihon's. */
export function createSuwayomiProvider(options: SuwayomiOptions): SourceProvider {
  const gqlTransport = suwayomiTransport(options);
  const provider = createMihonProvider(gqlTransport);
  const headers = suwayomiAuthHeaders(options);
  const decorate = (series: Series): Series => series.cover && Object.keys(headers).length ? { ...series, coverHeaders: headers } : series;
  const decoratePage = (page: Paged<Series>): Paged<Series> => ({ ...page, items: page.items.map(decorate) });
  const seriesIdOf = (id: string): number => Number(nativeId(id, "mihon"));

  const manage: ServerManagement = {
    server: "suwayomi",

    async removeFromLibrary(seriesId) {
      await gqlTransport.gql(M_UPDATE_MANGA_LIBRARY, {
        input: { id: seriesIdOf(seriesId), patch: { inLibrary: false } },
      });
    },

    async deleteDownloads(seriesId) {
      const mangaId = seriesIdOf(seriesId);
      const data = await gqlTransport.gql<{ chapters: { nodes: Array<{ id: number; isDownloaded?: boolean }> } }>(
        Q_DOWNLOADED_CHAPTERS,
        { mangaId },
      );
      const ids = data.chapters.nodes.filter((row) => row.isDownloaded === true).map((row) => row.id);
      if (ids.length === 0) return 0;
      await gqlTransport.gql(M_DELETE_DOWNLOADED_CHAPTERS, { input: { ids } });
      return ids.length;
    },

    async refreshSeries(seriesId) {
      await gqlTransport.gql(M_REFRESH_SERIES, {
        input: { id: seriesIdOf(seriesId), fetchManga: true, fetchChapters: true },
      });
    },

    async categories() {
      const data = await gqlTransport.gql<{ categories: { nodes: RawSuwayomiCategory[] } }>(Q_CATEGORIES);
      return data.categories.nodes.map(mapSuwayomiCategory);
    },

    async categoriesForSeries(seriesId) {
      const data = await gqlTransport.gql<{ manga: { categories: { nodes: Array<{ id: number }> } } | null }>(
        Q_MANGA_CATEGORIES,
        { id: seriesIdOf(seriesId) },
      );
      return data.manga?.categories?.nodes.map((row) => row.id) ?? [];
    },

    async setCategories(seriesId, categoryIds) {
      await gqlTransport.gql(M_UPDATE_MANGA_CATEGORIES, {
        input: {
          id: seriesIdOf(seriesId),
          patch: {
            clearCategories: true,
            ...(categoryIds.length === 0 ? {} : { addToCategories: categoryIds }),
          },
        },
      });
    },

    async createCategory(name) {
      const data = await gqlTransport.gql<{ createCategory: { category: RawSuwayomiCategory } | null }>(M_CREATE_CATEGORY, {
        input: { name },
      });
      if (data.createCategory?.category === undefined || data.createCategory?.category === null) {
        throw new Error("Suwayomi did not return the new category");
      }
      return mapSuwayomiCategory(data.createCategory.category);
    },
  };

  return {
    ...provider,
    details: async (id) => decorate(await provider.details(id)),
    popular: async (id, page) => decoratePage(await provider.popular(id, page)),
    latest: async (id, page) => decoratePage(await provider.latest(id, page)),
    search: async (id, query, page, filters) => decoratePage(await provider.search(id, query, page, filters)),
    pages: async (id) => (await provider.pages(id)).map(page => Object.keys(headers).length ? { ...page, headers } : page),
    manage,
  };
}
