/**
 * The library screen's memory of itself.
 *
 * Module state, not component state: a route change (Library → Series → back) destroys the view and
 * Svelte keeps this module alive, so the shelf comes back on the same collection, with the same
 * words in the search box and the same row under the thumb. Component-local `$state` made all of
 * that survive only by accident.
 *
 * Two kinds of memory live here, and they are not the same promise:
 *
 * - `collection` is durable. It is written to `settings.libraryCollection` too, so a relaunch opens
 *   the shelf the owner last looked at (§31's list of things a reload must keep).
 * - `query` is session-only, on purpose. A search box that comes back filled after a relaunch reads
 *   as an empty library — the plan says not to persist it, and it does not.
 */
import type { SearchScope } from "../lib/library/search";
import type { LibraryStore } from "../lib/db/store";

export interface LibraryMemory {
  /** The collection the rail points at; `null` is the whole library. */
  collection: string | null;
  query: string;
  searching: boolean;
  scope: SearchScope;
  /** The scroller's offset, so coming back from a series lands on the same row. */
  scroll: number;
  /**
   * Whether this module has been through a mount in this page's lifetime. A reload starts false and
   * takes the durable collection from settings; a route change keeps it true and keeps what the
   * owner was looking at.
   */
  mounted: boolean;
  /**
   * The collection whose stored view is currently applied to `settings`. A route change to the same
   * collection keeps it; a different collection reads its own row once, and a relaunch starts null.
   */
  viewKey: string | null;
}

export const libraryMemory = $state<LibraryMemory>({
  collection: null,
  query: "",
  searching: false,
  scope: "category",
  scroll: 0,
  mounted: false,
  viewKey: null,
});

export interface LibraryCountsView {
  unread: Map<string, number>;
  total: Map<string, number>;
  lastRead: Map<string, number>;
  status: Map<string, string>;
  lastUpdated: Map<string, number>;
  /** Series bound to a tracker. A tracker row is not a source mapping — it is a list entry. */
  tracked: Set<string>;
}

export interface ContinuingRow {
  seriesId: string;
  chapterId: string;
  page: number;
  title: string;
  cover?: string;
  chapterName: string;
}

/**
 * The shelf's loaded data, kept beside the module memory.
 *
 * `counts`, mappings, file sizes, linked chapters and Continue Reading are read from the database
 * when the Library opens. A route change destroys the view; keeping the answer here lets coming back
 * paint the loaded shelf immediately. `revision` is the store's `screenRevision()` at the moment the
 * data was read: if any row the shelf displays was written since (a read mark, a saved title, a new
 * download), the next mount shows this copy at once and refreshes it in the background.
 */
export interface LibraryScreenCache {
  store: LibraryStore | null;
  revision: number;
  loaded: boolean;
  counts: LibraryCountsView;
  mappedSource: Map<string, { provider: string; sourceId: string }>;
  bookSizes: Map<string, number>;
  linkedCounts: Map<string, number>;
  linkedChapters: Set<string>;
  continuing: ContinuingRow[];
}

export const libraryCache = $state<LibraryScreenCache>({
  store: null,
  revision: -1,
  loaded: false,
  counts: {
    unread: new Map(),
    total: new Map(),
    lastRead: new Map(),
    status: new Map(),
    lastUpdated: new Map(),
    tracked: new Set(),
  },
  mappedSource: new Map(),
  bookSizes: new Map(),
  linkedCounts: new Map(),
  linkedChapters: new Set(),
  continuing: [],
});
