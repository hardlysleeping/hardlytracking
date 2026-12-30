import { go, pathTo } from "../lib/nav";
import { settings } from "./settings.svelte";
import { library } from "./library.svelte";

/** Only a mounted view with a reader slot can accept a chapter. */
class ReaderPane {
  open = $state<{ seriesId: string; chapterId: string } | null>(null);

  /** True when the library is laid out with panes at all. */
  get available(): boolean {
    return settings.libraryPane !== "single";
  }

  /** Stop displaying a chapter when its last host leaves the screen. */
  private drawn = 0;

  get drawnNow(): boolean {
    return this.drawn > 0;
  }

  /** A screen that is drawing the pane says so; the returned function says it stopped. */
  showsPane(): () => void {
    this.drawn += 1;
    let attached = true;
    return () => {
      if (!attached) return;
      attached = false;
      this.drawn -= 1;
      if (this.drawn === 0) this.close();
    };
  }

  show(seriesId: string, chapterId: string): void {
    this.open = { seriesId, chapterId };
  }

  /** Another chapter of the same book, without leaving the pane. */
  replace(chapterId: string): void {
    const current = this.open;
    if (current === null) return;
    this.open = { seriesId: current.seriesId, chapterId };
  }

  close(): void {
    this.open = null;
  }

  /**
   * A counter that says "this chapter was asked for again".
   *
   * The reader's load effect depends on `chapterId`, which does not change when the same chapter is
   * reopened in the same pane. Restarting needs the load to run again, so a restart bumps this and
   * the reader watches it.
   */
  reloads = $state(0);
}

export const readerPane = new ReaderPane();

/**
 * Where a "Read" press goes.
 *
 * With panes, the chapter opens beside the shelf; without them there is nowhere to put it, so it
 * is the reader screen as before. `allowPane` is for the full-page series view, which is its own
 * screen: offering it a pane the library is not drawing would be a button that does nothing.
 */
export function startReading(seriesId: string, chapterId: string, allowPane = true): void {
  if (allowPane && readerPane.available && readerPane.drawnNow) {
    readerPane.show(seriesId, chapterId);
    return;
  }
  go(pathTo("read", seriesId, chapterId));
}

/**
 * Open a chapter at its first page, whatever this device last stopped on.
 *
 * "Restart chapter" used to call `startReading`, which is the same call as "Continue" — the reader
 * loads its saved page, so both walked back to page 40. The saved page is the one thing that has to
 * go for a restart to mean anything, so it is cleared first, and the reader is told a reload is
 * wanted (`reloads`) in case the very chapter is already open in a pane: a prop that did not change
 * would not mount anything.
 */
export async function restartChapter(seriesId: string, chapterId: string, allowPane = true): Promise<void> {
  const store = library.profile?.store;
  if (store !== undefined) {
    // Page 0, and the `completed` flag is kept: restarting a chapter is not un-reading it.
    await store.setProgress(chapterId, 0, 0).catch(() => undefined);
    await store.setPosition(seriesId, chapterId, 0).catch(() => undefined);
  }
  readerPane.reloads += 1;
  startReading(seriesId, chapterId, allowPane);
}