<script lang="ts">
  import { describeSaved, saveFile } from "../lib/files/save";
  /**
   * Backup & restore: one file out, one file in. Free, always.
   *
   * The file is the same document sync uses, so a backup is not a second format that can drift.
   * Export writes the whole library; import applies what the file carries and leaves everything
   * else alone — an import is "bring this in", not "make this device match that one".
   *
   * Import is two steps on purpose. Choosing a file only *reads* it: the screen then says what the
   * file holds and which sources are missing before a single row is written, because a restore is
   * the one button where being wrong costs a library. The second step applies, and reports how many
   * series can actually open — a series whose extension is not installed is imported as a row, and
   * is never described as readable.
   */
  import { library } from "../state/library.svelte";
  import { categories } from "../state/categories.svelte";
  import { documentFromStore } from "../lib/sync/from-store";
  import { deviceId } from "../lib/sync/device";
  import type { SyncDocument } from "../lib/sync/document";
  import { applyDocument } from "../lib/sync/apply";
  import { outcomeSentence, plural, summarizeImport, type ImportSummary } from "../lib/backup/report";
  import { readBackupFile } from "../lib/backup/read";
  import { canReadDownloadsFolder } from "../lib/files/mihon-downloads";
  import { EXPORT_FORMATS, exportDocument, type ExportKind } from "../lib/backup/export";
  import { RepositoryError } from "../lib/extensions/repository";
  import { go } from "../lib/nav";

  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let filePicker: HTMLInputElement;
  let canLinkMihon = $state(false);
  $effect(() => {
    void canReadDownloadsFolder().then((available) => { canLinkMihon = available; });
  });

  /**
   * A file that has been read and not yet applied — the whole two-step confirm lives in this.
   *
   * `label` is what the file turned out to be ("Mihon backup (.tachibk, gzipped)"), and `warnings`
   * are the things the reader would want to know before pressing import: settings that were
   * ignored, entries that were skipped. Neither changes what is written; they exist so nothing
   * about the file is a surprise afterwards.
   */
  let pending = $state<{
    doc: SyncDocument;
    summary: ImportSummary;
    name: string;
    label: string;
    warnings: string[];
    mihon: boolean;
  } | null>(null);
  /** The report that stays on screen after an import, so a missing source is still visible. */
  let applied = $state<{ doc: SyncDocument; summary: ImportSummary; message: string; mihon: boolean } | null>(null);
  let addingRepos = $state(false);

  /**
   * Write the library out in one of the formats the app can produce.
   *
   * Every format goes through `exportDocument`, which maps rows and returns bytes — the button only
   * saves the file. A format this build does not write is not offered as a button at all; it says
   * why, in the same card, because "Export" that produces a file another app refuses is worse than
   * a sentence explaining what is missing.
   */
  async function exportBackup(kind: ExportKind): Promise<void> {
    const store = library.profile?.store;
    if (store === undefined) return;
    busy = "Building the file…";
    error = null;
    notice = null;
    try {
      const device = await deviceId(store);
      const doc = $state.snapshot(await documentFromStore(store, { device })) as SyncDocument;
      const file = await exportDocument(doc, kind, { device });
      // Where the file can actually land depends on the shell: a WebView has no downloads at all,
      // so the blob-and-anchor this used to do reported success with nothing written.
      const saved = await saveFile(file.filename, file.bytes, file.mime);
      notice = `${describeSaved(saved)} ${plural(doc.series.length, "series", "series")}, ${plural(doc.chapters.length, "chapter")}, ${plural(doc.categories.length, "category", "categories")}, ${plural(doc.sessions.length, "session")}.`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = null;
    }
  }

  /**
   * Step one: read the file and describe it. Nothing is written here.
   *
   * The file is not assumed to be ours: `readBackupFile` sniffs it and answers with a document
   * whichever format it is, so a Mihon `.tachibk` arrives at the same confirm step a HardlyTracking
   * backup does. The device id is stamped on rows that came from an app that has no such concept.
   */
  async function chooseFile(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    const store = library.profile?.store;
    if (file === undefined || store === undefined) return;
    busy = "Reading the file…";
    error = null;
    notice = null;
    applied = null;
    pending = null;
    try {
      const device = await deviceId(store);
      const read = await readBackupFile(new Uint8Array(await file.arrayBuffer()), { device });
      const summary = summarizeImport(read.doc, await store.listExtensions(), await store.listRepos());
      pending = { doc: read.doc, summary, name: file.name, label: read.label, warnings: read.warnings, mihon: read.kind === "mihon" };
    } catch (e) {
      // A bad file is a plain sentence: which rule it broke, or which app made it.
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = null;
    }
  }

  /** Step two: apply, then say what actually happened. */
  async function applyPending(): Promise<void> {
    const store = library.profile?.store;
    const chosen = pending;
    if (store === undefined || chosen === null) return;
    busy = "Writing the file into this device…";
    error = null;
    try {
      // `pending` lives in `$state`, so its rows are Svelte proxies. IndexedDB's structured clone
      // refuses a proxy with `DataCloneError: [object Array] could not be cloned` — at the write,
      // with no error on the row that caused it. Snapshot first: what the store writes must be
      // plain objects.
      const doc = $state.snapshot(chosen.doc) as SyncDocument;
      const result = await applyDocument(store, doc);
      // The reattach answer is recomputed against what is installed *now* — adding a repository in
      // the confirm step does not install anything, but the answer must never be stale.
      const summary = summarizeImport(doc, await store.listExtensions(), await store.listRepos());
      await library.refreshLibrary();
      await library.reloadRepositories();
      await categories.load(store);
      applied = { doc, summary, message: outcomeSentence(summary, result), mihon: chosen.mihon };
      notice = `${chosen.name} — ${plural(result.series, "series", "series")}, ${plural(result.chapters, "chapter")}, ${plural(result.progress, "progress row")}, ${plural(result.positions, "resume position")}, ${plural(result.read, "read mark")}.`;
      pending = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = null;
    }
  }

  async function linkMihonFolder(): Promise<void> {
    busy = "Reading Mihon downloads…";
    error = null;
    try {
      const outcome = await library.importDownloadsFolder(true);
      if (outcome === null) return;
      const { result, folder } = outcome;
      notice = result.chapters > 0
        ? `${plural(result.chapters, "chapter")} linked from ${folder}.`
        : `No new chapters to link in ${folder}.`;
      if (result.errors.length > 0) error = result.errors.join(" · ");
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = null;
    }
  }

  /**
   * Add the repositories the file names, through the same path Extensions uses (`addRepository`),
   * so a URL is normalised, indexed and remembered exactly as if it had been pasted there.
   */
  async function addRepositories(): Promise<void> {
    const store = library.profile?.store;
    const chosen = pending ?? applied;
    if (store === undefined || chosen === null) return;
    const urls = chosen.summary.reposNotInstalled;
    addingRepos = true;
    error = null;
    const failures: string[] = [];
    let added = 0;
    try {
      for (const url of urls) {
        try {
          await library.addRepository(url);
          added += 1;
        } catch (e) {
          failures.push(e instanceof RepositoryError && e.tried.length > 0 ? `${url} — ${e.message} (tried ${e.tried.join(", ")})` : `${url} — ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      const summary = summarizeImport(chosen.doc, await store.listExtensions(), await store.listRepos());
      if (pending !== null) pending = { ...pending, summary };
      if (applied !== null) applied = { ...applied, summary };
      notice = `${added} ${added === 1 ? "repository" : "repositories"} added. Install the extensions you need from Extensions, then the series that need them will open.`;
      if (failures.length > 0) error = failures.join(" · ");
    } finally {
      addingRepos = false;
    }
  }
</script>

<section class="view">
  <header class="bar">
    <button class="btn ghost icon" aria-label="Back" onclick={() => go("/settings")}>
      <svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" /></svg>
    </button>
    <h1>Backup &amp; restore</h1>
  </header>

  {#if error}<p class="banner">{error}</p>{/if}
  {#if notice}<p class="note">{notice}</p>{/if}
  {#if busy}<p class="empty">{busy}</p>{/if}

  <div class="cards">
    <section class="card">
      <h2>Export</h2>
      <p class="sub">Write this device's library out as a file. No pages, no APKs, no credentials — only what the app knows.</p>
      <ul class="formats">
        {#each EXPORT_FORMATS as format (format.kind)}
          <li>
            <div class="fmt">
              <strong>{format.label}</strong>
              {#if format.ready}
                <span class="sub">{format.detail}</span>
              {:else}
                <span class="sub">{format.why}</span>
              {/if}
            </div>
            {#if format.ready}
              <button class="btn" disabled={busy !== null} onclick={() => void exportBackup(format.kind)}>
                {format.buttonLabel}
              </button>
            {:else}
              <span class="chip static">Not yet</span>
            {/if}
          </li>
        {/each}
      </ul>
    </section>

    <section class="card">
      <h2>Import</h2>
      <p class="sub">Read a backup and see what it holds before anything is written. Existing rows are overwritten by the file; nothing is deleted. A Mihon/Tachiyomi/Komikku <span class="mono">.tachibk</span> works here too.</p>
      {#if pending === null}
        <input type="file" hidden bind:this={filePicker} onchange={(event) => void chooseFile(event)} />
        <button class="btn" disabled={busy !== null} onclick={() => filePicker.click()}>Choose a backup file</button>
      {/if}
      {#if canLinkMihon && applied?.mihon}
        <p class="sub">Choose Mihon’s storage folder or its <span class="mono">downloads</span> folder to read downloaded chapters in this library.</p>
        <button class="btn" disabled={busy !== null} onclick={() => void linkMihonFolder()}>Link Mihon downloads…</button>
      {/if}

      {#if pending !== null}
        <div class="confirm">
          <p class="file">{pending.name}</p>
          <p class="sub">{pending.label}</p>
          {#if pending.warnings.length > 0}
            <ul class="sources">
              {#each pending.warnings as warning (warning)}
                <li><span class="sub">{warning}</span></li>
              {/each}
            </ul>
          {/if}
          <div class="chips" aria-label="What the file holds">
            <span class="chip static">{plural(pending.summary.series, "series", "series")}</span>
            <span class="chip static">{plural(pending.summary.chapters, "chapter")}</span>
            <span class="chip static">{plural(pending.summary.categories, "category", "categories")}</span>
            <span class="chip static">{plural(pending.summary.sessions, "session")}</span>
            {#if pending.summary.progress > 0}<span class="chip static">{plural(pending.summary.progress, "progress row")}</span>{/if}
            {#if pending.summary.repos > 0}<span class="chip static">{plural(pending.summary.repos, "repository", "repositories")}</span>{/if}
          </div>
          <p>{pending.summary.sentence}</p>

          {#if pending.summary.missingSources.length > 0}
            <ul class="sources">
              {#each pending.summary.missingSources as source (source.sourceId)}
                <li>
                  <strong>{source.packageName ?? source.sourceId}</strong>
                  <span class="sub">
                    {source.disabled ? "installed but switched off" : "not installed"} · {source.seriesCount} series · source {source.sourceId}
                  </span>
                </li>
              {/each}
            </ul>
            <p class="sub">Those series will be imported, but they cannot open until the extension is installed and enabled. Nothing here is downloaded automatically.</p>
          {/if}

          {#if pending.summary.reposNotInstalled.length > 0}
            <div class="repos">
              <p class="sub">The file names {pending.summary.reposNotInstalled.length === 1 ? "a repository" : `${pending.summary.reposNotInstalled.length} repositories`} this device has not added:</p>
              <ul class="sources">
                {#each pending.summary.reposNotInstalled as url (url)}
                  <li><span class="sub mono selectable">{url}</span></li>
                {/each}
              </ul>
              <button class="btn" disabled={addingRepos || busy !== null} onclick={() => void addRepositories()}>
                {addingRepos ? "Adding…" : "Add these repositories"}
              </button>
            </div>
          {/if}

          <span class="acts2">
            <button class="chip" onclick={() => (pending = null)}>Cancel</button>
            <button class="chip danger" disabled={busy !== null} onclick={() => void applyPending()}>
              Import {pending.summary.series} series
            </button>
          </span>
        </div>
      {/if}
    </section>
  </div>

  {#if applied !== null}
    <section class="note-block" aria-label="Import report">
      <h2>Last import</h2>
      <p>{applied.message}</p>
      {#if applied.summary.missingSources.length > 0}
        <ul class="sources">
          {#each applied.summary.missingSources as source (source.sourceId)}
            <li>
              <strong>{source.packageName ?? source.sourceId}</strong>
              <span class="sub">{source.disabled ? "installed but switched off" : "not installed"} · {source.seriesCount} series need it</span>
            </li>
          {/each}
        </ul>
      {/if}
      {#if applied.summary.reposNotInstalled.length > 0}
        <p class="sub">The file names {applied.summary.reposNotInstalled.length === 1 ? "a repository" : `${applied.summary.reposNotInstalled.length} repositories`} this device has not added.</p>
        <button class="btn" disabled={addingRepos} onclick={() => void addRepositories()}>Add these repositories</button>
      {/if}
    </section>
  {/if}

  <section class="note-block">
    <h2>What is never in the file</h2>
    <ul>
      <li>Manga pages and downloaded images — those stay on the device.</li>
      <li>Extension APKs — a backup names the package and version, not the binary.</li>
      <li>Passwords or account credentials.</li>
    </ul>
    <p class="sub">Automatic sync is a paid extra and is not required for any of this.</p>
  </section>
</section>

<style>
  .view {
    padding: var(--s3) var(--s4) var(--s7);
    max-width: 720px;
  }

  .bar {
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin-bottom: var(--s4);
  }

  .bar svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  h1 {
    font-size: var(--t-xl);
    font-weight: 650;
  }

  .cards {
    display: grid;
    gap: var(--s3);
    margin-bottom: var(--s5);
  }

  .card {
    display: grid;
    gap: var(--s2);
    justify-items: start;
    padding: var(--s4);
    border: 1px solid var(--line);
    border-radius: var(--r3);
    background: var(--surface);
  }

  h2 {
    font-size: var(--t-md);
    font-weight: 600;
  }

  .sub {
    margin: 0;
    font-size: var(--t-sm);
    color: var(--text-2);
    line-height: 1.6;
  }

  /* One row per export format: name and what it is for on the left, its button on the right. */
  .formats {
    display: grid;
    gap: var(--s3);
    width: 100%;
    margin: var(--s1) 0 0;
    padding: 0;
    list-style: none;
  }

  .formats li {
    display: flex;
    align-items: center;
    gap: var(--s3);
    justify-content: space-between;
    padding-top: var(--s3);
    border-top: 1px solid var(--line);
  }

  .formats li:first-child {
    padding-top: 0;
    border-top: 0;
  }

  .fmt {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .fmt strong {
    font-size: var(--t-sm);
    font-weight: 600;
  }

  .fmt .sub {
    overflow-wrap: anywhere;
  }

  .btn.disabled {
    opacity: 0.5;
    pointer-events: none;
  }

  .confirm {
    display: grid;
    gap: var(--s3);
    width: 100%;
    padding-top: var(--s3);
    border-top: 1px solid var(--line);
  }

  .confirm p {
    margin: 0;
    font-size: var(--t-sm);
    color: var(--text-2);
    line-height: 1.6;
  }

  .confirm .file {
    font-size: var(--t-xs);
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }

  .chip.static {
    cursor: default;
    color: var(--text-1);
    background: var(--surface-2);
  }

  .sources {
    display: grid;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
    width: 100%;
  }

  .sources li {
    display: grid;
    gap: 2px;
    padding: var(--s2) 0;
    border-bottom: 1px solid var(--line);
    font-size: var(--t-sm);
  }

  .mono {
    font-family: var(--font-mono, ui-monospace, monospace);
    word-break: break-all;
  }

  .repos {
    display: grid;
    gap: var(--s2);
    justify-items: start;
    width: 100%;
  }

  .acts2 {
    display: flex;
    gap: var(--s2);
    justify-content: flex-end;
  }

  .chip.danger {
    color: var(--danger, #d9534f);
    border-color: currentColor;
  }

  .note-block {
    border-top: 1px solid var(--line);
    padding-top: var(--s4);
    display: grid;
    gap: var(--s2);
    margin-bottom: var(--s5);
  }

  ul {
    margin: 0;
    padding-left: var(--s4);
    color: var(--text-2);
    font-size: var(--t-sm);
    line-height: 1.7;
  }
</style>
