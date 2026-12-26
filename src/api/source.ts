/**
 * The seam.
 *
 * Everything the app reads comes through a `SourceProvider`. The UI never learns
 * whether a series lives in a Mihon extension host, a Komga server or a folder on
 * this device — it asks the same nine questions and renders the same objects.
 *
 * This is HardlyReader's `ReaderBackend` idea (`~/apps/hardlyread/src/api/backend.ts`)
 * applied to comics. Two rules keep it honest:
 *
 * 1. **Ids are namespaced strings.** `mihon:12`, `mihon:ch:1`, `local:src:library`.
 *    A provider strips its own prefix and nothing else, so a row drawn from the
 *    runtime and a row drawn from our own database can never collide.
 * 2. **A provider that cannot honour an operation rejects.** It never resolves to
 *    something plausible: a wrong "read" mark is worse than a visible failure.
 */

/**
 * `mihon` is the Suwayomi runtime and `dalvik` a M-Extension-Server host. They run the
 * same extension format but they are two different servers with two different id spaces,
 * so they get two kinds: sharing `mihon` would make `providerFor` hand a dalvik id to
 * Suwayomi (first match wins) and every lookup would land on the wrong host.
 */
export type ProviderKind =
  | "mihon"
  | "dalvik"
  | "htserver"
  | "komga"
  | "local"
  | "archive"
  | "webdav"
  // A Suwatte runner (`.stt`, JavaScript in the worker) — its own id space, like every other host.
  | "suwatte"
  // A Paperback source (`index.js`, also JavaScript in the worker, but a different bundle contract).
  | "paperback"
  // An Aidoku source (`.aix`, wasm in the worker) — search-only for now, its own id space.
  | "aidoku";

export interface Source {
  /** Namespaced: `mihon:src:0`. */
  id: string;
  provider: ProviderKind;
  name: string;
  lang?: string;
  nsfw?: boolean;
  supportsLatest?: boolean;
  /**
   * The site this source reads, when it has one.
   *
   * It is what lets a pasted link be recognised as belonging to a source the user installed: the
   * host is the only thing a URL and an extension have in common. Absent for sources that are not a
   * website (a local folder, a server the user runs).
   */
  baseUrl?: string;
  /**
   * The listings this source has, in the order its page shows them.
   *
   * Absent means the pair every source has had all along: Popular, then Latest. A source that can
   * offer something else — archive.org's Trending, which is downloads *this week* rather than of all
   * time — declares the whole row here, so the page draws what the source actually has instead of
   * two buttons one of which never moves.
   */
  browseTabs?: readonly BrowseTab[];
}

/** A source's own listing, in the order its page offers them. */
export type BrowseTab = "trending" | "popular" | "latest";

export interface Series {
  /** Namespaced: `mihon:12`. */
  id: string;
  provider: ProviderKind;
  title: string;
  cover?: string;
  /**
   * Headers the cover needs, for a server that will not serve it to an anonymous `<img>` (Komga).
   *
   * An `<img>` cannot send them, so the image cache fetches the bytes itself and the UI gets a blob.
   * Absent for every source that serves its covers openly.
   */
  coverHeaders?: Record<string, string>;
  author?: string;
  description?: string;
  status?: string;
  /** Ids of the local categories this row is filed under. Empty/absent = uncategorised. */
  categoryIds?: string[];
  /**
   * The *source row* this title came from, when the id cannot spell it.
   *
   * Most providers are a single source, so `provider` plus the id is enough. Komga with several
   * servers (and several libraries each) is not: `komga:<server>:<series>` names a series but not the
   * library it lives in, and the library is what the eye, the ghost and the pin are marked on. Set by
   * the provider that knows, and recorded on the mapping row so every later read resolves the same.
   */
  sourceId?: string;
  /**
   * The source's own page for this title, when it has a web page at all.
   *
   * Absent for the sources that are only an API or a folder: a Mihon extension answers with an id and
   * nothing else, and a file on this device has no page to open. Present for archive.org and Komga,
   * where "open it where it lives" is a real thing to do — the same affordance HardlyReading's panel
   * has for archive.org.
   */
  url?: string;
}

export interface Chapter {
  /** Namespaced: `mihon:ch:1`. */
  id: string;
  seriesId: string;
  name: string;
  number: number;
  pageCount: number;
  read: boolean;
  /**
   * When the chapter was published, in ms, when the host says so.
   *
   * Optional because the runtime does not always know: a missing date is left missing rather than
   * filled with "now", which would make every chapter look new on every refresh.
   */
  uploadedAt?: number;
}

/** What a server says about one chapter's read state. */
export interface RemoteRead {
  chapterId: string;
  read: boolean;
  /** The page the server has the reader on, 1-based as the source reports it. */
  page?: number;
  /** When the server says it was read, in ms. */
  at?: number;
}

export interface Page {
  index: number;
  url: string;
  /**
   * Headers the source requires to serve this image (`Referer`, `Origin`, …).
   *
   * An `<img>` cannot send them, so a page that carries headers is fetched through the app's
   * `/api/img` route instead of being pointed at directly. Absent means "plain URL, load it".
   */
  headers?: Record<string, string>;
  /**
   * A page this device can produce itself — an image inside a CBZ or a PDF page.
   *
   * A local book is never unpacked up front, so its pages have no URL until they are asked for.
   * `pageSrc` calls this once per visible page and hands the reader a blob URL.
   */
  open?: () => Promise<Blob>;
}

/**
 * One entry of a source's own filter list, in the order the source declares it.
 *
 * This is not our library filter (`lib/library/filter.ts`): that one narrows rows we already hold
 * and is ours to define. This is the extension's own form — the albums, the languages, the sort —
 * and only the source can say what it holds. Positions are the contract: the runtime reads
 * `position`, so an entry this client cannot draw is kept in the list as `unknown` rather than
 * dropped, or every later filter would be sent under the wrong index.
 */
export type TriState = "IGNORE" | "INCLUDE" | "EXCLUDE";

/**
 * A row that belongs to a group the source declares.
 *
 * Suwayomi's GraphQL flattens a group away; an M-Extension-Server hands back the extension's own
 * Java object graph, where a group is a filter whose state is a list of children. The row is drawn
 * as a plain control either way, and `group` carries the parent's name so a host that addresses a
 * filter by name (rather than by position) can send the change back inside its group.
 */
export type Grouped<T> = T & { group?: string };

export type SourceFilter = Grouped<
  | { kind: "header"; name: string }
  | { kind: "separator"; name: string }
  | { kind: "select"; name: string; values: string[]; default: number }
  | { kind: "checkbox"; name: string; default: boolean }
  | { kind: "text"; name: string; default: string }
  | { kind: "sort"; name: string; values: string[]; default: { index: number; ascending: boolean } }
  | { kind: "tristate"; name: string; default: TriState }
  | { kind: "unknown"; name: string }
>;

/**
 * What the user chose for one filter, in the wire shape the runtime reads.
 *
 * One variant per filter kind, so a selector cannot carry a `textState` to a checkbox. The map is
 * keyed by position (as a string, because prefs are JSON), and an absent position means "leave the
 * source's own default alone" — which is not the same as sending the default explicitly.
 */
export type FilterState =
  | { selectState: number }
  | { checkBoxState: boolean }
  | { textState: string }
  | { triState: TriState }
  | { sortState: { index: number; ascending: boolean } };

/** A source's filter choices: position -> state. Persisted as one pref per source. */
export type SourceFilterSelection = Record<string, FilterState>;

export interface Paged<T> {
  items: T[];
  hasNext: boolean;
}

/** One of a hosted server's own shelves. Only Suwayomi has these so far. */
export interface ServerCategory {
  id: number;
  name: string;
  default: boolean;
}

/** A series' metadata on a hosted server, for prefilling an editor. */
export interface ServerMetadata {
  title: string;
  summary?: string;
  status?: string;
  publisher?: string;
  language?: string;
  tags: string[];
}

/** What a metadata edit sends. Absent fields are left alone; null clears a field. */
export interface ServerMetadataPatch {
  title?: string;
  summary?: string | null;
  status?: string | null;
  publisher?: string | null;
  language?: string | null;
  tags?: string[];
}

/**
 * What a hosted server lets the app change, beyond reading.
 *
 * Capability is the presence of a method: a server that cannot do a thing has no method and the UI
 * draws no button for it. Labels in the UI must stay honest about what each call does — Komga's
 * delete removes files from disk and needs an ADMIN login; Suwayomi has no file deletion, only
 * removing a title from its library and deleting its downloaded chapter files.
 */
export interface ServerManagement {
  /** Which server family this is. Suwayomi also arrives through the Mihon provider kind. */
  readonly server: "komga" | "suwayomi";
  /** Permanently delete every book file of a series on disk (Komga, ADMIN). */
  deleteSeriesFiles?(seriesId: string): Promise<void>;
  /** Permanently delete one book's file on disk (Komga, ADMIN). */
  deleteBookFile?(chapterId: string): Promise<void>;
  /** Remove a title from the server's library. Does not delete files. */
  removeFromLibrary?(seriesId: string): Promise<void>;
  /** Delete the server-side downloaded chapter files for a series; returns how many chapters. */
  deleteDownloads?(seriesId: string): Promise<number>;
  /** Ask the server to scan a library (Komga). Returns how many libraries were asked. */
  scanLibrary?(sourceId: string): Promise<number>;
  /** Re-read a series: Komga refreshes metadata from files; Suwayomi fetches manga and chapters. */
  refreshSeries?(seriesId: string): Promise<void>;
  readMetadata?(seriesId: string): Promise<ServerMetadata>;
  updateMetadata?(seriesId: string, patch: ServerMetadataPatch): Promise<void>;
  categories?(): Promise<ServerCategory[]>;
  categoriesForSeries?(seriesId: string): Promise<number[]>;
  setCategories?(seriesId: string, categoryIds: number[]): Promise<void>;
  createCategory?(name: string): Promise<ServerCategory>;
}

/**
 * Who owns reading progress for a provider's series.
 *
 * `ownsProgress: false` means the server already keeps it (Suwayomi, Komga) and
 * our database only mirrors it for offline display; `true` means the library is
 * ours to write. Two writers on one row is the failure this flag exists to stop.
 */
export interface SourceProvider {
  readonly kind: ProviderKind;
  readonly ownsProgress: boolean;

  sources(): Promise<Source[]>;
  popular(sourceId: string, page: number): Promise<Paged<Series>>;
  /**
   * What is being read *now*, when the source can tell.
   *
   * Absent for every source that only knows its own catalogue order. archive.org answers it by
   * downloads this week, which is why it differs from `popular` — that one is sorted by all-time
   * downloads and reads the same for months.
   */
  trending?(sourceId: string, page: number): Promise<Paged<Series>>;
  latest(sourceId: string, page: number): Promise<Paged<Series>>;
  /**
   * A title search, carrying the source's own filter choices when the user made any.
   *
   * Only search: a Mihon extension applies its filters in `getSearchManga` and ignores them in
   * popular/latest, and a provider that pretended otherwise would return an unfiltered list under a
   * filtered heading. `filters` is keyed by the source's own filter position and is absent when the
   * user changed nothing.
   */
  search(sourceId: string, query: string, page: number, filters?: SourceFilterSelection): Promise<Paged<Series>>;
  /**
   * What this source can filter on, in its own order, or absent when the provider cannot ask.
   *
   * Absent is a real answer: a folder, archive.org and a host that does not answer `filtersManga`
   * have no form, and the UI draws no Filters button rather than an empty sheet.
   */
  filters?(sourceId: string): Promise<SourceFilter[]>;
  details(seriesId: string): Promise<Series>;
  chapters(seriesId: string): Promise<Chapter[]>;
  pages(chapterId: string): Promise<Page[]>;
  /**
   * No-op semantics are not allowed: when `ownsProgress` is false this writes through to the server.
   *
   * `page` is the bookmark to carry along where the server keeps one (Suwayomi's `lastPageRead`),
   * so a chapter read to page 7 on this device is at page 7 on the server too.
   */
  setRead(chapterId: string, read: boolean, page?: number): Promise<void>;

  /**
   * Server-side management, when the thing behind this provider is a hosted server the user runs.
   *
   * Absent for every source that has no server to manage (Archive, a local folder, a dalvik
   * extension). A source with a server exposes only the actions that server actually supports.
   */
  manage?: ServerManagement;

  /**
   * The server's own read state for a series, or absent when this provider keeps none.
   *
   * Absent is the honest answer for a source that has no server (Archive, a local folder, a dalvik
   * extension): there is nothing to reconcile, and a caller must not invent one.
   */
  readState?(seriesId: string): Promise<RemoteRead[]>;

  /**
   * Does this provider own this id?
   *
   * Needed only when two providers share a kind — several Komga servers, which may even share an
   * address. `providerFor` asks it so an id namespaced to one server is never answered by another.
   * Absent means "the kind is enough", which is true for every single-instance provider.
   */
  owns?(id: string): boolean;
}

/**
 * Every kind this app can run, in one exported list.
 *
 * Exported because a portable extension *declares* the kind it presents, and the parser that reads
 * that declaration must refuse an unknown one by name. A second copy of this list in the extension
 * layer would drift the first time a kind is added, and the drift would show up as an extension that
 * installs and then never appears in Browse.
 */
export const PROVIDER_KINDS: readonly ProviderKind[] = [
  "mihon",
  "dalvik",
  "htserver",
  "komga",
  "local",
  "archive",
  "webdav",
  "suwatte",
  "paperback",
  "aidoku",
];

const KINDS: ProviderKind[] = [...PROVIDER_KINDS];

/**
 * What to call a provider on screen.
 *
 * A heading that says `htserver` or `dalvik` is the seam leaking into the UI: the user paired a
 * machine and installed an extension, they did not choose a provider kind. Browse groups sources by
 * this label, so "HT-Server" is what the PC's sources sit under.
 */
const LABELS: Record<ProviderKind, string> = {
  mihon: "Mihon",
  dalvik: "Extension host",
  htserver: "HT-Server",
  komga: "Komga",
  local: "On this device",
  archive: "Internet Archive",
  webdav: "WebDAV",
  suwatte: "Suwatte",
  paperback: "Paperback",
  aidoku: "Aidoku",
};

export function providerLabel(kind: ProviderKind): string {
  return LABELS[kind] ?? kind;
}

export function joinId(provider: ProviderKind, native: string | number): string {
  return `${provider}:${native}`;
}

/** `mihon:ch:1` -> `{ provider: "mihon", native: "ch:1" }`. Throws on a foreign id. */
export function splitId(id: string): { provider: ProviderKind; native: string } {
  const at = id.indexOf(":");
  if (at < 1) throw new Error(`not a namespaced id: ${id}`);
  const provider = id.slice(0, at) as ProviderKind;
  if (!KINDS.includes(provider)) throw new Error(`unknown provider in id: ${id}`);
  return { provider, native: id.slice(at + 1) };
}

/** The bare id a provider's API expects, or an error naming the mismatch. */
export function nativeId(id: string, expected: ProviderKind): string {
  const { provider, native } = splitId(id);
  if (provider !== expected) throw new Error(`${id} is not a ${expected} id`);
  return native;
}

export function paged<T>(items: T[], hasNext: boolean): Paged<T> {
  return { items, hasNext };
}
