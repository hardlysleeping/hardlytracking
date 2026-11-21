/**
 * Komga as a portable extension.
 *
 * This is the same source the app used to build in `src/api/komga.ts`, written as one ES module so
 * it arrives from the repository like every other extension and can be updated without a new build.
 * The rules it lives under (see `docs/extensions-portable.md`):
 *
 * - **Ids are the contract.** It speaks the ids the native provider spoke, *before* the host
 *   namespace: `serverId:libraryId` for a source, `serverId:seriesId` for a series and
 *   `serverId:ch:bookId` for a chapter. The host adds `komga:` — a port that renamed an id would
 *   orphan every library row, read mark and page position already saved.
 * - **Only `api.fetch` leaves.** No `window`, no `document`, no storage, no `fetch`.
 * - **Its server and login arrive in `api.config`.** A package cannot read a settings screen, so the
 *   host hands over the enabled Komga entries it already has: `{ servers, proxied, origin }`.
 *
 * The server segment is not decoration: two entries may point at one address with different logins,
 * and their libraries must stay distinct.
 */

/** The library segment of the one server-level source; Komga's own library ids are UUIDs. */
const AGGREGATE = "all";

/** How many rows one browse page asks for. Komga caps it server-side; 40 is a grid on a phone. */
const PAGE_SIZE = 40;

function trimBase(baseUrl) {
  return String(baseUrl).replace(/\/+$/, "");
}

function base64Url(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function basicAuth(username, password) {
  // `btoa` is Latin-1; a password can be anything, so encode UTF-8 first.
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { authorization: `Basic ${btoa(binary)}` };
}

/**
 * A Komga URL the app can actually load.
 *
 * In a browser build Komga sends no CORS headers at all, so every URL goes through the app's own
 * `/api/komga/<base64 base>/…` hop. In a packaged app (Tauri, iPhone) the request leaves from the
 * app itself and the address is used directly.
 */
function komgaUrl(config, base, path) {
  const tail = path.startsWith("/") ? path : `/${path}`;
  if (!config.proxied) return `${trimBase(base)}${tail}`;
  return `${config.origin}/api/komga/${base64Url(trimBase(base))}${tail}`;
}

function serversOf(config) {
  const list = Array.isArray(config.servers) ? config.servers : [];
  return list.filter(
    (server) =>
      typeof server.id === "string" &&
      server.id !== "" &&
      typeof server.baseUrl === "string" &&
      server.baseUrl !== "" &&
      typeof server.username === "string" &&
      typeof server.password === "string",
  );
}

/** The server a native id names, or a sentence saying why this call cannot answer it. */
function serverFor(config, nativeId) {
  const at = String(nativeId).indexOf(":");
  const owner = at < 0 ? String(nativeId) : String(nativeId).slice(0, at);
  const server = serversOf(config).find((entry) => entry.id === owner);
  if (server === undefined) {
    throw new Error(`Komga server "${owner}" is not configured in this app`);
  }
  return server;
}

function split(nativeId) {
  const at = String(nativeId).indexOf(":");
  return { server: at < 0 ? String(nativeId) : String(nativeId).slice(0, at), rest: at < 0 ? "" : String(nativeId).slice(at + 1) };
}

/**
 * One request to one Komga, and the answer as JSON.
 *
 * Every failure names the server it was talking to: "no series here" and "your login was refused"
 * are different problems, and a 404 with a right login is almost always a wrong path behind a proxy.
 */
async function json(api, config, server, path, init = {}) {
  const base = trimBase(server.baseUrl);
  const headers = {
    accept: "application/json",
    ...basicAuth(server.username, server.password),
    ...(init.headers === undefined ? {} : init.headers),
  };
  const response = await api.fetch({
    url: komgaUrl(config, base, path),
    ...(init.method === undefined ? {} : { method: init.method }),
    ...(init.body === undefined ? {} : { body: init.body }),
    headers,
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error(`Komga refused the login for "${server.username}" at ${base}`);
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).trim().slice(0, 160);
    throw new Error(`Komga answered ${response.status} for ${base}${path}${detail === "" ? "" : `: ${detail}`}`);
  }
  if (response.status === 204) return undefined;
  const text = await response.text();
  return text === "" ? undefined : JSON.parse(text);
}

function mapSeries(raw, server, config) {
  const base = trimBase(server.baseUrl);
  const authors = ((raw.booksMetadata && raw.booksMetadata.authors) || [])
    .map((author) => (typeof author.name === "string" ? author.name : ""))
    .filter((name) => name !== "");
  const unique = [...new Set(authors)];
  const metadata = raw.metadata || {};
  const series = {
    id: `${server.id}:${raw.id}`,
    provider: "komga",
    title: typeof metadata.title === "string" && metadata.title !== "" ? metadata.title : raw.name,
    cover: `/api/v1/series/${raw.id}/thumbnail`,
    coverHeaders: basicAuth(server.username, server.password),
    url: `${base}/series/${raw.id}`,
  };
  if (typeof raw.libraryId === "string" && raw.libraryId !== "") series.sourceId = `${server.id}:${raw.libraryId}`;
  if (unique.length > 0) series.author = unique.slice(0, 3).join(", ");
  if (typeof metadata.summary === "string" && metadata.summary !== "") series.description = metadata.summary;
  if (typeof metadata.status === "string" && metadata.status !== "") series.status = metadata.status;
  // The cover is a Komga URL plus the header it needs; the app fetches those bytes itself because an
  // `<img>` cannot send a login. It is resolved against this server here, not left relative.
  series.cover = komgaUrl(config, base, series.cover);
  return series;
}

/** A book is a chapter; `numberSort` is the sort key and `number` the printed one. */
function mapBook(raw, server) {
  const metadata = raw.metadata || {};
  const number = metadata.numberSort !== undefined ? metadata.numberSort : raw.number !== undefined ? raw.number : -1;
  const book = {
    id: `${server.id}:ch:${raw.id}`,
    name: typeof metadata.title === "string" && metadata.title !== "" ? metadata.title : raw.name,
    number: typeof number === "number" ? number : -1,
    pageCount: raw.media && typeof raw.media.pagesCount === "number" ? raw.media.pagesCount : 0,
    read: raw.readProgress !== undefined && raw.readProgress.completed === true,
  };
  const release = metadata.releaseDate;
  if (typeof release === "string" && release !== "") {
    const uploaded = Date.parse(`${release}T00:00:00Z`);
    if (!Number.isNaN(uploaded)) book.uploadedAt = uploaded;
  }
  return book;
}

export default {
  async sources(api) {
    const config = api.config || {};
    const sources = [];
    for (const server of serversOf(config)) {
      const label = typeof server.label === "string" && server.label.trim() !== "" ? server.label.trim() : "Komga";
      sources.push({ id: `${server.id}:${AGGREGATE}`, name: `Komga — ${label}`, supportsLatest: true });
      const libraries = (await json(api, config, server, "/api/v1/libraries")) || [];
      for (const library of libraries) {
        sources.push({ id: `${server.id}:${library.id}`, name: library.name, supportsLatest: true });
      }
    }
    return sources;
  },

  // Komga has no popularity: newest *added* is the honest stand-in, and it is stable, unlike a random
  // order that would hand back rows the reader already scrolled past.
  async popular(sourceId, page, api) {
    return seriesPage(api, sourceId, page, "created,desc");
  },

  async latest(sourceId, page, api) {
    return seriesPage(api, sourceId, page, "lastModified,desc");
  },

  // The host passes filters only when one was picked, so `api` can be in either position here.
  async search(sourceId, query, page, filtersOrApi, maybeApi) {
    const api = maybeApi === undefined ? filtersOrApi : maybeApi;
    return seriesPage(api, sourceId, page, "metadata.titleSort,asc", query);
  },

  async details(seriesId, api) {
    const config = api.config || {};
    const server = serverFor(config, seriesId);
    const native = split(seriesId).rest;
    const raw = await json(api, config, server, `/api/v1/series/${encodeURIComponent(native)}`);
    return mapSeries(raw, server, config);
  },

  async chapters(seriesId, api) {
    const config = api.config || {};
    const server = serverFor(config, seriesId);
    const rows = await books(api, config, server, split(seriesId).rest);
    return rows.map((row) => mapBook(row, server));
  },

  async pages(chapterId, api) {
    const config = api.config || {};
    const server = serverFor(config, chapterId);
    const book = split(chapterId).rest.replace(/^ch:/, "");
    const list = (await json(api, config, server, `/api/v1/books/${encodeURIComponent(book)}/pages`)) || [];
    return list.map((row) => ({
      url: komgaUrl(config, server.baseUrl, `/api/v1/books/${encodeURIComponent(book)}/pages/${row.number}`),
      // The login, because Komga serves the image to a logged-in client and an `<img>` cannot send one.
      headers: basicAuth(server.username, server.password),
    }));
  },

  async readState(seriesId, api) {
    const config = api.config || {};
    const server = serverFor(config, seriesId);
    const rows = await books(api, config, server, split(seriesId).rest);
    return rows.map((row) => {
      const progress = row.readProgress || {};
      const read = progress.completed === true;
      const state = { chapterId: `${server.id}:ch:${row.id}`, read };
      // Komga's `page` is a 0-based index, which is what this app's progress stores — no +1 here.
      if (typeof progress.page === "number" && progress.page > 0) state.page = progress.page;
      const at = typeof progress.readDate === "string" ? Date.parse(progress.readDate) : Number.NaN;
      if (!Number.isNaN(at)) state.at = at;
      return state;
    });
  },

  /**
   * Write one book's read state back to Komga.
   *
   * `completed` is the honest flag for "read", and a page is only sent when the caller has one —
   * PATCHing `page: 0` would claim the reader is at the top of a book they finished.
   */
  async setRead(chapterId, read, pageOrApi, maybeApi) {
    const api = maybeApi === undefined ? pageOrApi : maybeApi;
    const page = maybeApi === undefined ? undefined : pageOrApi;
    const config = api.config || {};
    const server = serverFor(config, chapterId);
    const book = split(chapterId).rest.replace(/^ch:/, "");
    const path = `/api/v1/books/${encodeURIComponent(book)}/read-progress`;
    if (!read) {
      await json(api, config, server, path, { method: "DELETE" });
      return;
    }
    const body = typeof page === "number" && page > 0 ? { page } : { completed: true };
    await json(api, config, server, path, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },
};

/** One page of series, for a library or a search. `popular` and `latest` differ only in the sort. */
async function seriesPage(api, sourceId, page, sort, query) {
  const config = api.config || {};
  const server = serverFor(config, sourceId);
  const native = split(sourceId).rest;
  const params = new URLSearchParams({
    page: String(Math.max(0, Number(page) - 1)),
    size: String(PAGE_SIZE),
    sort,
  });
  // The aggregate source answers `all`; it is a picker, not a library, so the saved choice is used
  // instead. Assigned, not searched in the URL: `library_id=` would filter on an id that cannot exist.
  const picked = native === AGGREGATE ? (typeof server.libraryId === "string" ? server.libraryId.trim() : "") : native;
  if (picked !== "") params.set("library_id", picked);
  if (typeof query === "string" && query !== "") params.set("search", query);
  const data = (await json(api, config, server, `/api/v1/series?${params.toString()}`)) || {};
  const rows = Array.isArray(data.content) ? data.content : [];
  const more =
    data.last === false ||
    (typeof data.totalPages === "number" && typeof data.number === "number" && data.number + 1 < data.totalPages);
  return { items: rows.map((row) => mapSeries(row, server, config)), hasNext: more === true };
}

/** A series' books, asked once per call. Komga ignores an unknown `series_id`, so rows are checked. */
async function books(api, config, server, seriesId) {
  const params = new URLSearchParams({
    series_id: seriesId,
    size: "500",
    sort: "metadata.numberSort,asc",
  });
  const data = (await json(api, config, server, `/api/v1/books?${params.toString()}`)) || {};
  // Komga answers an unrecognised `series_id` by ignoring the filter rather than refusing it, so one
  // bad id would hand back the whole library as "this title's issues".
  return (Array.isArray(data.content) ? data.content : []).filter(
    (row) => typeof row.seriesId !== "string" || row.seriesId === "" || row.seriesId === seriesId,
  );
}
