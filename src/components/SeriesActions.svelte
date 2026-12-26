<script lang="ts">
  import { privacy } from "../state/privacy.svelte";
  /**
   * What tapping a title in a source should offer: read it, keep it, download it, or file it.
   *
   * Three things this is careful about.
   *
   * **Adding is one tap and lands in Uncategorized**, because that is what `categoryIds: []` means and
   * what a Mihon backup writes. Nothing is invented and nothing is guessed.
   *
   * **Uncategorized is a row, not a category.** It is ticked exactly when the title is in nothing, and
   * choosing any shelf clears it — a title cannot be both, because the store cannot hold both.
   *
   * **A count is the whole library's**, including the title being filed. A shelf that says 12 and holds
   * what you are looking at is the truth; a number that changed as you toggled would read as a bug.
   *
   * The four verbs are one row: Add to library keeps its words, Download and Categories are icon
   * buttons beside it, so the sheet's header can carry a larger cover instead of four full-width
   * rows. Categories opens the picker in this same sheet, with a list/grid choice for a library that
   * grows past a handful of shelves.
   */
  import { onDestroy } from "svelte";
  import { providerFor } from "../api/registry";
  import type { Chapter, Series, ServerCategory, ServerManagement, ServerMetadataPatch } from "../api/source";
  import { go, pathTo } from "../lib/nav";
  import { library } from "../state/library.svelte";
  import { categories } from "../state/categories.svelte";
  import { downloads } from "../state/downloads.svelte";
  import { plugins } from "../state/plugins.svelte";
  import Sheet from "./Sheet.svelte";
  import Cover from "./Cover.svelte";
  import {
    UNCATEGORIZED_ID,
    assignmentLabel,
    DOWNLOAD_LIMIT,
    downloadCandidates,
    downloadLabel,
    pickerModel,
    CHAPTER_TIMEOUT_MS,
    readTarget,
    toggleAssignment,
    withTimeout,
  } from "../lib/library/quick-actions";

  interface Props {
    /** The title the sheet is about; `null` closes it. */
    series: Series | null;
    onclose: () => void;
    /** The full series page, for the case where there is nothing to read yet. */
    ondetails?: (series: Series) => void;
  }
  let { series, onclose, ondetails }: Props = $props();

  let view = $state<"actions" | "categories" | "serverCategories" | "metadata">("actions");
  /**
   * How the picker draws its shelves. A list is what a handful of categories look like; a grid is
   * what thirty of them need. The choice is per open, not a stored preference — the sheet is a
   * moment, and the default list is the shape the owner already liked.
   */
  let layout = $state<"list" | "grid">("list");
  let saved = $state(false);
  let categoryIds = $state<string[]>([]);
  let chapters = $state<Chapter[]>([]);
  let loaded = $state(false);
  let busy = $state<"read" | "download" | "save" | "server" | null>(null);
  let notice = $state("");
  let newName = $state("");
  let creating = $state(false);
  let serverCategories = $state<ServerCategory[]>([]);
  let serverCategoryIds = $state<number[]>([]);
  let newServerName = $state("");
  let metaTitle = $state("");
  let metaSummary = $state("");
  let metaStatus = $state("");
  let metaPublisher = $state("");
  let metaLanguage = $state("");
  let metaTags = $state("");
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  const id = $derived(series?.id ?? "");
  /**
   * What the server behind this title allows, when it is one the user runs (Komga, Suwayomi).
   * Absent for ordinary sources, so no server section is drawn for them.
   */
  const management = $derived.by((): ServerManagement | null => {
    if (series === null || library.profile === null) return null;
    try {
      return providerFor(library.profile.providers, series.id).manage ?? null;
    } catch {
      return null;
    }
  });
  const serverName = $derived(management?.server === "komga" ? "Komga" : management?.server === "suwayomi" ? "Suwayomi" : "");
  /** The plugin entries this sheet shows: series-page actions, from plugins that are running. */
  const pluginActions = $derived(plugins.actionsFor("series"));

  const model = $derived(pickerModel(categories.items.filter((c) => !privacy.locked || !c.hidden), { categoryIds }, library.library));
  const names = $derived(
    model.rows.filter((entry) => entry.checked).map((entry) => entry.name),
  );
  /** What the picker says about itself, in the places a two-line label no longer fits. */
  const filed = $derived(assignmentLabel(names));
  // Chapters this tap could still fetch: not on the device and not already waiting in the queue.
  const queued = $derived(
    loaded
      ? downloadCandidates(
          chapters,
          (chapterId) => downloads.isDownloaded(chapterId) || downloads.inQueue(chapterId),
        ).length
      : 0,
  );
  /** Chapters of this series already queued or in flight, so the row can say so. */
  const downloading = $derived(loaded && chapters.some((chapter) => downloads.inQueue(chapter.id)));
  const downloadWords = $derived(downloadLabel(queued, busy === "download", loaded, downloading));

  // A new title resets the sheet: the last one's state must not leak into this one.
  $effect(() => {
    const wanted = series;
    view = "actions";
    layout = "list";
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = null;
    notice = "";
    newName = "";
    newServerName = "";
    serverCategories = [];
    serverCategoryIds = [];
    metaTitle = "";
    metaSummary = "";
    metaStatus = "";
    metaPublisher = "";
    metaLanguage = "";
    metaTags = "";
    loaded = false;
    chapters = [];
    if (wanted === null) return;
    categoryIds = wanted.categoryIds ?? [];
    void (async () => {
      saved = await library.isSaved(wanted.id);
      const mine = library.library.find((entry) => entry.id === wanted.id);
      if (mine !== undefined) categoryIds = mine.categoryIds ?? [];
    })();
  });

  onDestroy(() => {
    if (noticeTimer !== null) clearTimeout(noticeTimer);
  });

  function say(message: string): void {
    notice = message;
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice = ""), 2600);
  }

  /** Chapters once: the read and download rows both need them, and neither should refetch. */
  async function ensureChapters(): Promise<Chapter[]> {
    if (loaded) return chapters;
    // A host that is down answers by never answering; six seconds is long enough to know.
    chapters = await withTimeout(library.chapters(id), CHAPTER_TIMEOUT_MS, []);
    if (chapters.length === 0) {
      // The list may still arrive; the next open asks again rather than remembering nothing.
      loaded = false;
      return chapters;
    }
    loaded = true;
    return chapters;
  }

  async function read(): Promise<void> {
    if (series === null) return;
    // `series` is a prop: closing the sheet sets the parent's state to null, and the getter here is
    // live. Reading `series.id` after `onclose()` threw "Cannot read properties of null (reading
    // 'id')" — a Read button that worked only while its own sheet was still open. The ids are taken
    // first, then the sheet closes.
    const chapterOwner = series.id;
    busy = "read";
    try {
      const target = readTarget(await ensureChapters());
      if (target !== null) {
        const chapterId = target.id;
        onclose();
        go(pathTo("read", chapterOwner, chapterId));
        return;
      }
      // Nothing to read yet: the series page is where the chapters will be, not an empty reader.
      onclose();
      if (ondetails !== undefined) ondetails({ ...series });
      else go(pathTo("series", chapterOwner));
    } finally {
      busy = null;
    }
  }

  async function addToLibrary(): Promise<void> {
    if (series === null || saved) return;
    busy = "save";
    try {
      // Uncategorized is the default and the only thing "add" means: no categories, no guessing.
      await library.save({ ...series, categoryIds: [] }, await ensureChapters());
      categoryIds = [];
      saved = true;
      say("Added to your library · Uncategorized");
    } finally {
      busy = null;
    }
  }

  async function download(): Promise<void> {
    if (series === null) return;
    busy = "download";
    try {
      const all = await ensureChapters();
      const missing = downloadCandidates(all, (chapterId) => downloads.isDownloaded(chapterId), all.length);
      if (missing.length === 0) {
        say("Already downloaded");
        return;
      }
      const candidates = missing.slice(0, DOWNLOAD_LIMIT);
      downloads.enqueueMany(series.id, candidates);
      say(
        missing.length > candidates.length
          ? `Queued ${candidates.length} of ${missing.length} chapters`
          : candidates.length === 1
            ? "Queued 1 chapter"
            : `Queued ${candidates.length} chapters`,
      );
    } finally {
      busy = null;
    }
  }

  /** A category can only hold a title that is in the library, so filing adds first. */
  async function ensureSaved(): Promise<boolean> {
    if (saved) return true;
    if (series === null) return false;
    await library.save({ ...series, categoryIds }, await ensureChapters());
    saved = true;
    return true;
  }

  async function toggle(rowId: string): Promise<void> {
    if (privacy.locked) return;
    if (series === null) return;
    if (!(await ensureSaved())) return;
    const next = toggleAssignment(categoryIds, rowId);
    categoryIds = next;
    await categories.assign(series.id, next);
    // The counts and every "In library" row read `library.library`; without this the shelf you just
    // filed into still says 0 and the one you left still counts this title.
    await library.refreshLibrary();
    const label = assignmentLabel(next.map((entry) => categories.items.find((c) => c.id === entry && (!privacy.locked || !c.hidden))?.name ?? "").filter(Boolean));
    say(next.length === 0 ? "Moved to Uncategorized" : `Filed under ${label}`);
  }

  async function create(): Promise<void> {
    if (privacy.locked) return;
    const name = newName.trim();
    if (name === "" || creating) return;
    creating = true;
    try {
      const created = await categories.create(name);
      if (created === null) {
        say("That name is already taken");
        return;
      }
      newName = "";
      await toggle(created.id);
    } finally {
      creating = false;
    }
  }
  function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /** After a server-side delete/removal, the local row follows: it is no longer something to keep. */
  async function forgetLocally(seriesId: string): Promise<void> {
    if (await library.isSaved(seriesId)) {
      await library.unsave(seriesId);
      saved = false;
      categoryIds = [];
    }
  }

  async function refreshOnServer(): Promise<void> {
    const manage = management;
    if (series === null || manage?.refreshSeries === undefined) return;
    const seriesId = series.id;
    const title = series.title;
    busy = "server";
    try {
      await manage.refreshSeries(seriesId);
      loaded = false;
      chapters = [];
      say(manage.server === "komga" ? "Asked Komga to refresh metadata and books" : `Refreshed ${title} on Suwayomi`);
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  async function deleteFilesOnServer(): Promise<void> {
    const manage = management;
    if (series === null || manage?.deleteSeriesFiles === undefined) return;
    const seriesId = series.id;
    const title = series.title;
    if (!confirm(`Permanently delete every book file for "${title}" from Komga? This removes the files on the server and cannot be undone.`)) return;
    busy = "server";
    try {
      await manage.deleteSeriesFiles(seriesId);
      await forgetLocally(seriesId);
      say(`Deleted files from Komga · ${title}`);
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  async function removeFromServerLibrary(): Promise<void> {
    const manage = management;
    if (series === null || manage?.removeFromLibrary === undefined) return;
    const seriesId = series.id;
    const title = series.title;
    busy = "server";
    try {
      await manage.removeFromLibrary(seriesId);
      await forgetLocally(seriesId);
      say(`Removed from Suwayomi library · ${title}`);
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  async function deleteServerDownloads(): Promise<void> {
    const manage = management;
    if (series === null || manage?.deleteDownloads === undefined) return;
    const seriesId = series.id;
    const title = series.title;
    if (!confirm(`Delete the chapter files Suwayomi downloaded for "${title}"? The title stays in your library.`)) return;
    busy = "server";
    try {
      const count = await manage.deleteDownloads(seriesId);
      if (count === 0) say("Suwayomi had no downloaded chapters for this title");
      else say(`Deleted ${count} downloaded chapter${count === 1 ? "" : "s"} on Suwayomi`);
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  async function openServerCategories(): Promise<void> {
    const manage = management;
    if (series === null || manage?.categories === undefined || manage.categoriesForSeries === undefined) return;
    const seriesId = series.id;
    busy = "server";
    try {
      const [all, mine] = await Promise.all([manage.categories(), manage.categoriesForSeries(seriesId)]);
      if (series?.id !== seriesId) return;
      serverCategories = all;
      serverCategoryIds = mine;
      view = "serverCategories";
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  async function toggleServerCategory(categoryId: number): Promise<void> {
    const manage = management;
    if (series === null || manage?.setCategories === undefined) return;
    const seriesId = series.id;
    const next = serverCategoryIds.includes(categoryId)
      ? serverCategoryIds.filter((id) => id !== categoryId)
      : [...serverCategoryIds, categoryId];
    busy = "server";
    try {
      await manage.setCategories(seriesId, next);
      serverCategoryIds = next;
      say("Saved Suwayomi categories");
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  async function createServerCategory(): Promise<void> {
    const manage = management;
    const name = newServerName.trim();
    if (series === null || manage?.createCategory === undefined || manage.setCategories === undefined || name === "") return;
    const seriesId = series.id;
    busy = "server";
    try {
      const created = await manage.createCategory(name);
      serverCategories = [...serverCategories, created];
      const next = [...serverCategoryIds, created.id];
      await manage.setCategories(seriesId, next);
      serverCategoryIds = next;
      newServerName = "";
      say(`Added to ${created.name} on Suwayomi`);
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  async function openMetadata(): Promise<void> {
    const manage = management;
    if (series === null || manage?.readMetadata === undefined) return;
    const seriesId = series.id;
    busy = "server";
    try {
      const meta = await manage.readMetadata(seriesId);
      if (series?.id !== seriesId) return;
      metaTitle = meta.title;
      metaSummary = meta.summary ?? "";
      metaStatus = meta.status ?? "";
      metaPublisher = meta.publisher ?? "";
      metaLanguage = meta.language ?? "";
      metaTags = meta.tags.join(", ");
      view = "metadata";
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  async function saveMetadata(): Promise<void> {
    const manage = management;
    if (series === null || manage?.updateMetadata === undefined) return;
    const title = metaTitle.trim();
    if (title === "") {
      say("A title is required");
      return;
    }
    const seriesId = series.id;
    const patch: ServerMetadataPatch = {
      title,
      summary: metaSummary.trim() === "" ? null : metaSummary.trim(),
      status: metaStatus === "" ? null : metaStatus,
      publisher: metaPublisher.trim() === "" ? null : metaPublisher.trim(),
      language: metaLanguage.trim() === "" ? null : metaLanguage.trim(),
      tags: [...new Set(metaTags.split(",").map((tag) => tag.trim()).filter((tag) => tag !== ""))],
    };
    busy = "server";
    try {
      await manage.updateMetadata(seriesId, patch);
      view = "actions";
      say("Metadata saved on Komga");
    } catch (error) {
      say(describe(error));
    } finally {
      busy = null;
    }
  }

  $effect(() => { if (privacy.locked) { view = "actions"; notice = ""; } });
</script>

<Sheet open={series !== null} title={view === "actions" ? (series?.title ?? "") : view === "categories" ? "Categories" : view === "serverCategories" ? "Suwayomi categories" : "Metadata on Komga"} onclose={onclose}>
  {#if series !== null}
    {#if view === "actions"}
      <div class="who">
        <button class="thumb" onclick={() => { const opened = { ...series }; onclose(); if (ondetails !== undefined) ondetails(opened); else go(pathTo("series", opened.id)); }} aria-label="Open {series.title}">
          <Cover {series} />
        </button>
        <div class="meta">
          <p class="author">{series.author ?? series.provider}</p>
          {#if series.status}<p class="status">{series.status}</p>{/if}
          <p class="filed">{filed}</p>
        </div>
      </div>

      <div class="acts">
        <button class="act" disabled={busy !== null} onclick={() => void read()}>
          <span class="glyph" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" /></svg>
          </span>
          <span class="words"><strong>Read</strong><em>{chapters.length === 0 ? "Open the series" : "Continue where you are"}</em></span>
        </button>
      </div>

      <!--
        The three verbs that are not "read" share one row. Add to library keeps its words — it is the
        one a new title needs to find — and Download and Categories are 48px icon buttons beside it,
        each carrying its own state as a small numeral so nothing the stacked rows said is lost.
      -->
      <div class="quick">
        <button class="act add" class:done={saved} disabled={busy !== null || saved} onclick={() => void addToLibrary()}>
          <span class="glyph" aria-hidden="true">
            <svg viewBox="0 0 24 24">{#if saved}<path d="M5 12.5 10 17.5 19 7" />{:else}<path d="M12 5v14M5 12h14" />{/if}</svg>
          </span>
          <span class="words"><strong>{saved ? "In library" : "Add to library"}</strong><em>{saved ? "On this device" : "Kept on this device"}</em></span>
        </button>

        <button
          class="iconbtn"
          aria-label={`Download — ${downloadWords}`}
          title={downloadWords}
          disabled={busy !== null || (loaded && queued === 0)}
          onclick={() => void download()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5M5 19h14" /></svg>
          {#if loaded && queued > 0}<span class="pip" aria-hidden="true">{queued}</span>{/if}
        </button>

        <button
          class="iconbtn cat"
          class:on={names.length > 0}
          aria-label={`Categories — ${filed}`}
          title={`Categories — ${filed}`}
          aria-haspopup="dialog"
          disabled={privacy.locked}
          onclick={() => (view = "categories")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v16l-5-3.5L7 20z" /></svg>
          {#if names.length > 0}<span class="pip" aria-hidden="true">{names.length}</span>{/if}
        </button>
      </div>

      {#if pluginActions.length > 0}
        <!--
          A plugin's own entry, in the same sheet as the app's own verbs — the manifest declared it,
          the user granted the permission, and it is dispatched by `<plugin>:<action>` so two plugins
          cannot shadow each other.
        -->
        <div class="acts">
          {#each pluginActions as action (action.pluginId + action.id)}
            <button class="act" onclick={() => { plugins.invoke(action.pluginId, action.id); onclose(); }}>
              <span class="glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M12 3l2.5 5.5L20 11l-5.5 2.5L12 19l-2.5-5.5L4 11l5.5-2.5z" /></svg>
              </span>
              <span class="words"><strong>{action.title}</strong><em>{action.pluginId}</em></span>
            </button>
          {/each}
        </div>
      {/if}

      {#if management !== null}
        <div class="acts server">
          <p class="server-title">On {serverName}</p>
          {#if management.refreshSeries !== undefined}
            <button class="act" disabled={busy !== null} onclick={() => void refreshOnServer()}>
              <span class="glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v4h-4" /></svg>
              </span>
              <span class="words">
                <strong>{management.server === "komga" ? "Refresh from files" : "Refresh from source"}</strong>
                <em>{management.server === "komga" ? "Ask Komga to re-read metadata and books" : "Fetch manga details and chapters again"}</em>
              </span>
            </button>
          {/if}
          {#if management.readMetadata !== undefined && management.updateMetadata !== undefined}
            <button class="act" disabled={busy !== null} onclick={() => void openMetadata()}>
              <span class="glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h10M4 18h7M17 14l3 3-3 3" /></svg>
              </span>
              <span class="words"><strong>Edit metadata on Komga</strong><em>Title, summary, status, publisher, language, tags</em></span>
            </button>
          {/if}
          {#if management.categories !== undefined && management.categoriesForSeries !== undefined && management.setCategories !== undefined}
            <button class="act" disabled={busy !== null} onclick={() => void openServerCategories()}>
              <span class="glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M7 4h10v16l-5-3.5L7 20z" /></svg>
              </span>
              <span class="words"><strong>Categories on Suwayomi</strong><em>Shelves on the server, separate from this device</em></span>
            </button>
          {/if}
          {#if management.deleteSeriesFiles !== undefined}
            <button class="act danger" disabled={busy !== null} onclick={() => void deleteFilesOnServer()}>
              <span class="glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5" /></svg>
              </span>
              <span class="words"><strong>Delete files from Komga</strong><em>Permanent — deletes every book file on the server</em></span>
            </button>
          {/if}
          {#if management.removeFromLibrary !== undefined}
            <button class="act" disabled={busy !== null} onclick={() => void removeFromServerLibrary()}>
              <span class="glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" /></svg>
              </span>
              <span class="words"><strong>Remove from Suwayomi library</strong><em>Keeps files; the title is no longer in Suwayomi's library</em></span>
            </button>
          {/if}
          {#if management.deleteDownloads !== undefined}
            <button class="act danger" disabled={busy !== null} onclick={() => void deleteServerDownloads()}>
              <span class="glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5" /></svg>
              </span>
              <span class="words"><strong>Delete downloaded chapters on Suwayomi</strong><em>Deletes chapter files Suwayomi downloaded; the title stays</em></span>
            </button>
          {/if}
        </div>
      {/if}

      {#if notice !== ""}<p class="notice" role="status">{notice}</p>{/if}
    {:else if view === "categories"}
      <div class="ptools">
        <span class="ptext">{model.rows.length + 1} shelves</span>
        <div class="seg" role="group" aria-label="Category layout">
          <button class="segbtn" class:on={layout === "list"} aria-pressed={layout === "list"} aria-label="List view" title="List view" onclick={() => (layout = "list")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
          </button>
          <button class="segbtn" class:on={layout === "grid"} aria-pressed={layout === "grid"} aria-label="Grid view" title="Grid view" onclick={() => (layout = "grid")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" /></svg>
          </button>
        </div>
      </div>

      <div class="picker {layout}">
        <button
          class="row"
          class:on={model.uncategorized.checked}
          onclick={() => void toggle(UNCATEGORIZED_ID)}
          aria-pressed={model.uncategorized.checked}
        >
          <span class="check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5 10 17.5 19 7" /></svg></span>
          <span class="label">Uncategorized</span>
          <span class="count">{model.uncategorized.count}</span>
        </button>

        {#each model.rows as row (row.id)}
          <button class="row" class:on={row.checked} onclick={() => void toggle(row.id)} aria-pressed={row.checked}>
            <span class="check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5 10 17.5 19 7" /></svg></span>
            <span class="label">{row.name}</span>
            <span class="count">{row.count}</span>
          </button>
        {/each}

        {#if model.rows.length === 0}
          <p class="hint">No categories yet. The title sits in Uncategorized until you make one.</p>
        {/if}
      </div>

      <div class="new">
        <input
          class="field"
          bind:value={newName}
          placeholder="New category"
          aria-label="New category"
          enterkeyhint="done"
          onkeydown={(event) => { if (event.key === "Enter") void create(); }}
        />
        <button class="btn" disabled={creating || newName.trim() === ""} onclick={() => void create()}>
          {creating ? "Adding…" : "Add"}
        </button>
      </div>

      {#if notice !== ""}<p class="notice" role="status">{notice}</p>{/if}

      <div class="foot">
        <button class="btn ghost" onclick={() => (view = "actions")}>Back</button>
        <button class="btn" onclick={onclose}>Done</button>
      </div>
    {:else if view === "serverCategories"}
      <div class="ptools">
        <span class="ptext">{serverCategories.length} Suwayomi shelves</span>
      </div>

      <div class="picker list">
        {#each serverCategories as category (category.id)}
          <button
            class="row"
            class:on={serverCategoryIds.includes(category.id)}
            disabled={busy !== null}
            onclick={() => void toggleServerCategory(category.id)}
            aria-pressed={serverCategoryIds.includes(category.id)}
          >
            <span class="check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5 10 17.5 19 7" /></svg></span>
            <span class="label">{category.name}</span>
            {#if category.default}<span class="count">default</span>{/if}
          </button>
        {/each}
        {#if serverCategories.length === 0}
          <p class="hint">Suwayomi lists no categories yet. Make one below.</p>
        {/if}
      </div>

      <div class="new">
        <input
          class="field"
          bind:value={newServerName}
          placeholder="New Suwayomi category"
          aria-label="New Suwayomi category"
          enterkeyhint="done"
          onkeydown={(event) => { if (event.key === "Enter") void createServerCategory(); }}
        />
        <button class="btn" disabled={busy !== null || newServerName.trim() === ""} onclick={() => void createServerCategory()}>
          Add
        </button>
      </div>

      {#if notice !== ""}<p class="notice" role="status">{notice}</p>{/if}

      <div class="foot">
        <button class="btn ghost" onclick={() => (view = "actions")}>Back</button>
        <button class="btn" onclick={onclose}>Done</button>
      </div>
    {:else}
      <form
        class="metaform"
        onsubmit={(event) => {
          event.preventDefault();
          void saveMetadata();
        }}
      >
        <label><span>Title</span><input class="field" bind:value={metaTitle} /></label>
        <label><span>Summary</span><textarea class="field" rows="3" bind:value={metaSummary}></textarea></label>
        <label>
          <span>Status</span>
          <select class="field" bind:value={metaStatus}>
            <option value="">Not set</option>
            {#if metaStatus !== "" && !["ONGOING", "ENDED", "HIATUS", "ABANDONED"].includes(metaStatus)}
              <option value={metaStatus}>{metaStatus}</option>
            {/if}
            <option value="ONGOING">Ongoing</option>
            <option value="ENDED">Ended</option>
            <option value="HIATUS">Hiatus</option>
            <option value="ABANDONED">Abandoned</option>
          </select>
        </label>
        <label><span>Publisher</span><input class="field" bind:value={metaPublisher} /></label>
        <label><span>Language</span><input class="field" bind:value={metaLanguage} /></label>
        <label><span>Tags</span><input class="field" bind:value={metaTags} placeholder="Comma separated" /></label>
        {#if notice !== ""}<p class="notice" role="status">{notice}</p>{/if}
        <div class="foot">
          <button type="button" class="btn ghost" onclick={() => (view = "actions")}>Back</button>
          <button class="btn primary" type="submit" disabled={busy !== null}>{busy === "server" ? "Saving…" : "Save on Komga"}</button>
        </div>
      </form>
    {/if}
  {/if}
</Sheet>

<style>
  .who {
    display: flex;
    gap: 12px;
    align-items: center;
    margin-bottom: 12px;
  }
  /* The artwork earns the width the stacked rows used to take: it is the one thing that says which
     title you are filing. */
  .thumb {
    width: clamp(64px, 20%, 92px);
    flex: 0 0 clamp(64px, 20%, 92px);
    aspect-ratio: 2 / 3;
    padding: 0;
    border: 0;
    border-radius: 8px;
    overflow: hidden;
    background: var(--surface-2, #1a1a20);
    cursor: pointer;
  }
  .thumb :global(.cover) {
    width: 100%;
    height: 100%;
    border-radius: 8px;
  }
  .meta {
    min-width: 0;
  }
  .author,
  .status,
  .filed {
    margin: 0;
    font-size: var(--t-xs, 12px);
    color: var(--text-2, #9aa);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .filed {
    color: var(--accent, #6aa9ff);
  }

  .acts {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .server-title {
    margin: 10px 10px 2px;
    font-size: var(--t-xs, 12px);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-2, #9aa);
  }
  .acts.server .act.danger strong {
    color: var(--danger, #ef6b6b);
  }
  .metaform {
    display: grid;
    gap: 10px;
  }
  .metaform label {
    display: grid;
    gap: 4px;
    font-size: var(--t-xs, 12px);
    color: var(--text-2, #9aa);
  }
  .metaform .field {
    width: 100%;
    box-sizing: border-box;
  }

  /* One row per action: glyph, two lines of words, and room to press. The whole row is the target. */
  .act {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 12px 10px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--text-1, #eef);
    text-align: left;
    cursor: pointer;
    transition: background 140ms ease, transform 90ms ease;
  }
  .act:active {
    transform: scale(0.985);
    background: var(--surface-2, #22222a);
  }
  .act:disabled {
    cursor: default;
    opacity: 0.55;
  }
  .act.done {
    opacity: 1;
    color: var(--accent, #6aa9ff);
  }
  .glyph {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    flex: 0 0 34px;
    border-radius: 10px;
    background: var(--surface-2, #22222a);
    transition: background 160ms ease, color 160ms ease;
  }
  .act.done .glyph {
    background: color-mix(in srgb, var(--accent, #6aa9ff) 22%, transparent);
  }
  .glyph svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .words {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
  .words strong {
    font-weight: 600;
    font-size: var(--t-md, 15px);
  }
  .words em {
    font-style: normal;
    font-size: var(--t-xs, 12px);
    color: var(--text-2, #9aa);
  }

  /* Add to library grows; the two icon buttons stay a thumb's width. */
  .quick {
    display: flex;
    align-items: stretch;
    gap: 8px;
    margin-top: 2px;
  }
  .quick .act {
    flex: 1;
    min-width: 0;
  }
  .iconbtn {
    position: relative;
    display: grid;
    place-items: center;
    flex: 0 0 48px;
    width: 48px;
    min-height: 48px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: transparent;
    color: var(--text-2);
    cursor: pointer;
    transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
  }
  .iconbtn svg {
    width: 20px;
    height: 20px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .iconbtn:active {
    background: var(--surface-2);
  }
  .iconbtn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  /* Filed: the same accent the shelf chips use, so the button answers "is this filed?" at a glance. */
  .iconbtn.on {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .iconbtn.cat.on svg {
    fill: color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .pip {
    position: absolute;
    top: 3px;
    right: 3px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 999px;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--accent-ink, #0b1020);
    font-size: 10px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .notice {
    margin: 10px 0 0;
    padding: 8px 12px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent, #6aa9ff) 16%, transparent);
    color: var(--text-1, #eef);
    font-size: var(--t-xs, 12px);
  }

  /* The picker's own toolbar: how many shelves, and how they are drawn. */
  .ptools {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ptext {
    font-size: var(--t-xs, 12px);
    color: var(--text-3);
  }
  .seg {
    display: flex;
    gap: 2px;
    padding: 2px;
    border-radius: 10px;
    background: var(--surface-2);
  }
  .segbtn {
    display: grid;
    place-items: center;
    width: 40px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--text-3);
    cursor: pointer;
  }
  .segbtn svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
  }
  .segbtn.on {
    background: var(--elevated);
    color: var(--text-1);
  }

  .picker {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 46vh;
    overflow-y: auto;
  }
  .picker.grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
    gap: 6px;
    align-content: start;
  }

  /*
   * The toggle. Off is a hollow ring on a hairline over nothing — greyer words, quieter surface —
   * and on is the accent with a check drawn in: the same shape in both states so the row does not
   * jump, and the tick animates in rather than appearing.
   */
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 10px;
    border: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
    border-radius: 12px;
    background: transparent;
    color: var(--text-3);
    text-align: left;
    cursor: pointer;
    transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
  }
  .row:active {
    background: var(--surface-2, #22222a);
  }
  .row.on {
    color: var(--text-1);
    border-color: color-mix(in srgb, var(--accent, #6aa9ff) 45%, transparent);
    background: color-mix(in srgb, var(--accent, #6aa9ff) 14%, transparent);
  }
  .check {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    flex: 0 0 22px;
    border-radius: 999px;
    border: 1.5px solid color-mix(in srgb, var(--text-3) 60%, transparent);
    background: transparent;
    transition: background 160ms ease, border-color 160ms ease;
  }
  .check svg {
    width: 13px;
    height: 13px;
    fill: none;
    stroke: #fff;
    stroke-width: 2.6;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0;
    transform: scale(0.6);
    transition: opacity 150ms ease, transform 180ms cubic-bezier(0.2, 1.4, 0.4, 1);
  }
  .row.on .check {
    background: var(--accent, #6aa9ff);
    border-color: var(--accent, #6aa9ff);
  }
  .row.on .check svg {
    opacity: 1;
    transform: scale(1);
  }
  .label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    font-size: var(--t-xs, 12px);
    font-variant-numeric: tabular-nums;
    color: var(--text-3);
    padding: 2px 8px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--surface-2) 70%, transparent);
  }
  .row.on .count {
    color: var(--text-2);
    background: color-mix(in srgb, var(--accent, #6aa9ff) 12%, transparent);
  }

  /*
   * Grid chips: the tick sits in the corner rather than in a column of its own, so the name gets the
   * width of the chip. A name that still does not fit wraps at a word, and only an absurdly long one
   * breaks inside a word — `display: -webkit-box` is deliberately not used here: this browser
   * resolves it to `flow-root`, which turned every "Uncategorized" chip into "Uncateg…".
   */
  .picker.grid .row {
    position: relative;
    display: block;
    padding: 8px 9px;
    min-height: 62px;
  }
  .picker.grid .label {
    display: block;
    white-space: normal;
    overflow-wrap: anywhere;
    text-overflow: clip;
    padding-right: 18px;
    font-size: var(--t-xs, 12px);
    line-height: 1.3;
    max-height: 2.6em;
    overflow: hidden;
  }
  .picker.grid .count {
    display: block;
    margin-top: 2px;
    padding: 0;
    background: transparent;
    font-size: var(--t-xs, 12px);
  }
  .picker.grid .check {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 18px;
    height: 18px;
    flex: none;
  }
  .picker.grid .check svg {
    width: 12px;
    height: 12px;
  }

  .new {
    display: flex;
    gap: 8px;
    margin-top: 12px;
  }
  .field {
    flex: 1;
    min-width: 0;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--edge, #3a3a44);
    background: var(--surface-2, #22222a);
    color: var(--text-1, #eef);
    /* 16px stops iOS zooming the whole app when the field is focused. */
    font-size: 16px;
  }
  .foot {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-top: 14px;
  }
  .hint {
    margin: 10px 2px;
    font-size: var(--t-xs, 12px);
    color: var(--text-2, #9aa);
  }

  /*
   * Very narrow sheet: the quick row wraps, and the icons stay icons on their own line rather than
   * turning into full-width rows again — a stacked Download is still 48px of a 320px screen.
   */
  @media (max-width: 330px) {
    .quick {
      flex-wrap: wrap;
    }
    .quick .act {
      flex: 1 1 100%;
    }
    .quick .iconbtn {
      flex: 1 1 48px;
    }
  }
</style>
