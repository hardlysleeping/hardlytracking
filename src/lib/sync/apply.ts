/**
 * Writing a document back into this device's library.
 *
 * Used by manual import — the free, always-available path — and by sync when it lands. It writes
 * rows and nothing else: no deletion, no rows removed because the file does not carry them, because
 * an import is "bring this in", not "make this device match that one". A row that already exists is
 * overwritten by the document, which is the behaviour a restore from your own backup should have.
 *
 * Three things it writes that are easy to forget and expensive to omit:
 *
 * - **chapters**, so an imported series opens to a chapter list instead of an empty page;
 * - **positions**, the one row Continue Reading reads, stamped with the time the document carries;
 * - **tombstones**, as facts and not as deletions. Recording "this was deleted at T" is what stops
 *   a later sync from resurrecting it; it never removes a local row, and a local row newer than the
 *   tombstone still wins in the merge.
 *
 * Read marks are prefs named `read:<chapterId>`, the same naming `documentFromStore` lifts out;
 * that pair of names is the only coupling, and both sides say so.
 */
import type { LibraryStore } from "../db/store";
import type { SyncDocument } from "./document";

export interface ApplySummary {
  series: number;
  chapters: number;
  categories: number;
  progress: number;
  positions: number;
  prefs: number;
  read: number;
  history: number;
  sessions: number;
  mappings: number;
  repos: number;
  tombstones: number;
}

export async function applyDocument(store: LibraryStore, doc: SyncDocument,
  onProgress?: (stage: string, done: number, total: number) => void,
): Promise<ApplySummary> {
  const summary: ApplySummary = {
    series: 0,
    chapters: 0,
    categories: 0,
    progress: 0,
    positions: 0,
    prefs: 0,
    read: 0,
    history: 0,
    sessions: 0,
    mappings: 0,
    repos: 0,
    tombstones: 0,
  };

  const total = [doc.categories, doc.series, doc.chapters, doc.progress, doc.positions,
    doc.preferences, doc.readState, doc.history, doc.sessions, doc.sourceMappings,
    doc.repos, doc.tombstones].reduce((n, rows) => n + rows.length, 0);
  let done = 0;
  let last = 0;
  async function advance(stage: string, count = 1) {
    done += count;
    if (!onProgress || (done < total && Date.now() - last < 60)) return;
    last = Date.now();
    onProgress(stage, done, total);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  onProgress?.("Restoring library", 0, total);

  for (const category of doc.categories) {
    await store.putCategory({
      id: category.id,
      name: category.name,
      order: category.order,
      hidden: category.hidden,
      pinned: category.pinned,
    });
    summary.categories += 1;
    await advance("Restoring collections");
  }

  for (let i = 0; i < doc.series.length; i += 400) {
    const batch = doc.series.slice(i, i + 400);
    const saved = [];
    const known = [];
    for (const { at, device, favorite, ...series } of batch) {
      if (favorite === false) {
        known.push({ id: series.id, title: series.title, cover: series.cover, at, imported: series });
      } else {
        saved.push({ ...series, addedAt: at });
      }
    }
    await store.restoreBatch("series", saved);
    await store.restoreBatch("knownSeries", known);
    summary.series += batch.length;
    await advance("Restoring series", batch.length);
  }

  // Chapter rows already have an owner, so a batch can span many small titles.
  for (let i = 0; i < doc.chapters.length; i += 400) {
    const batch = doc.chapters.slice(i, i + 400);
    await store.restoreBatch("chapters", batch.map(({ at, device, ...row }) => ({ ...row, read: false })));
    summary.chapters += batch.length;
    await advance("Restoring chapters", batch.length);
  }

  for (let i = 0; i < doc.progress.length; i += 400) {
    const batch = doc.progress.slice(i, i + 400);
    await store.restoreProgress(batch);
    summary.progress += batch.length;
    await advance("Restoring progress", batch.length);
  }

  for (let i = 0; i < doc.positions.length; i += 400) {
    const batch = doc.positions.slice(i, i + 400);
    await store.restoreBatch("position", batch.map(({ device, ...row }) => row));
    summary.positions += batch.length;
    await advance("Restoring positions", batch.length);
  }

  // Settings travel as rows. They are written before the read marks, so a file that carries a
  // `read:` key in `preferences` cannot overwrite the `readState` row that is the real answer.
  for (let i = 0; i < doc.preferences.length; i += 400) {
    const batch = doc.preferences.slice(i, i + 400);
    const portable = batch.filter(row => !row.key.startsWith("mihonDownload:"));
    await store.restorePrefs(portable.map(({ key, value }) => ({ key, value })));
    summary.prefs += portable.length;
    await advance("Restoring settings", batch.length);
  }
  for (let i = 0; i < doc.readState.length; i += 400) {
    const batch = doc.readState.slice(i, i + 400);
    await store.restorePrefs(batch.map(row => ({ key: `read:${row.chapterId}`, value: row.read })));
    summary.read += batch.length;
    await advance("Restoring read marks", batch.length);
  }

  for (let i = 0; i < doc.history.length; i += 400) {
    const batch = doc.history.slice(i, i + 400);
    await store.restoreHistory(batch);
    summary.history += batch.length;
    await advance("Restoring history", batch.length);
  }

  for (let i = 0; i < doc.sessions.length; i += 400) {
    const batch = doc.sessions.slice(i, i + 400);
    await store.restoreBatch("sessions", batch.map(({ at, device, ...row }) => row));
    summary.sessions += batch.length;
    await advance("Restoring sessions", batch.length);
  }

  for (let i = 0; i < doc.sourceMappings.length; i += 400) {
    const batch = doc.sourceMappings.slice(i, i + 400);
    await store.restoreBatch("mappings", batch.map(({ device, ...row }) => row));
    summary.mappings += batch.length;
    await advance("Restoring sources", batch.length);
  }

  // Repositories are rows, not indexes: the URL is the user's own paste and the index is fetched
  // when it is needed. Writing one here never installs anything.
  for (const row of doc.repos) {
    await store.putRepo({ url: row.url, indexUrl: row.indexUrl, name: row.name, at: row.at });
    summary.repos += 1;
    await advance("Restoring repositories");
  }

  for (const row of doc.tombstones) {
    await store.recordTombstone(row.kind, row.id, row.at);
    summary.tombstones += 1;
    await advance("Restoring sync records");
  }

  return summary;
}
