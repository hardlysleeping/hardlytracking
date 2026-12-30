<script lang="ts">
  import { describeSaved, saveFile } from "../lib/files/save";
  import { library } from "../state/library.svelte";
  import { categories } from "../state/categories.svelte";
  import { documentFromStore } from "../lib/sync/from-store";
  import { deviceId } from "../lib/sync/device";
  import { backup, processBackup } from "../state/backup.svelte";
  import { applyDocument } from "../lib/sync/apply";
  import { outcomeSentence, plural, summarizeImport, repoKey } from "../lib/backup/report";
  import { planExtensionInstalls, type RepoCatalog, type PlannedExtension } from "../lib/backup/restore-plan";
  import { canReadDownloadsFolder, latestFolderBackup, pickDownloadsFolder, savedDownloadsFolder } from "../lib/files/mihon-downloads";
  import { EXPORT_FORMATS, type ExportKind } from "../lib/backup/export";
  import { RepositoryError, isMissingIndex } from "../lib/extensions/repository";
  import { go } from "../lib/nav";

  let filePicker = $state<HTMLInputElement>();
  let canLinkMihon = $state(false);
  let savedFolder = $state<string | null>(null);
  const pending = $derived(backup.pending);
  const applied = $derived(backup.applied);
  const disabled = $derived(!!backup.busy || backup.addingRepos || !library.ready);
  $effect(() => {
    void canReadDownloadsFolder().then(async available => {
      canLinkMihon = available;
      if (available) savedFolder = (await savedDownloadsFolder())?.name ?? null;
    });
  });

  function exportBackup(kind: ExportKind) {
    return backup.run("Collecting library…", async () => {
      const store = library.profile!.store;
      const device = await deviceId(store);
      const doc = await documentFromStore(store, {
        device, onProgress: (done, total) => backup.stage("Collecting series", done, total),
      });
      backup.stage("Building backup…");
      const file = await processBackup({ doc, kind, device });
      backup.stage("Saving backup…");
      // Native Documents writes replace an existing file of the same name.
      file.filename = file.filename.replace(/(\.[^.]+)$/, `-${new Date().toISOString().slice(11, 19).replaceAll(":", "")}$1`);
      const saved = await saveFile(file.filename, file.bytes, file.mime);
      const skipped = file.skippedSeries ?? 0;
      backup.notice = `${describeSaved(saved)} ${doc.series.length - skipped} series exported.` +
        (skipped ? ` Skipped ${skipped} without a Mihon source. Use HardlyTracking JSON for the full library.` : "");
    });
  }

  async function preview(name: string, bytes: Uint8Array, folderPath?: string) {
    const store = library.profile!.store;
    backup.stage("Checking backup…");
    const read = await processBackup({ bytes, device: await deviceId(store) });
    const summary = summarizeImport(read.doc, await store.listExtensions(), await store.listRepos());
    backup.applied = null;
    backup.pending = { doc: read.doc, summary, name, label: read.label, warnings: read.warnings, mihon: read.kind === "mihon", folderPath };
  }

  function chooseFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void backup.run("Reading backup…", async () => preview(file.name, new Uint8Array(await file.arrayBuffer())));
  }

  async function linkDownloads(path: string) {
    backup.stage("Scanning downloads…");
    const outcome = await library.importDownloadsFolder(false, ({ done, total }) =>
      backup.stage("Linking downloads", done, total), path);
    if (!outcome) throw new Error("Choose the downloads folder again.");
    const { result, folder } = outcome;
    const message = result.chapters ? `${plural(result.chapters, "chapter")} linked from ${folder}.`
      : result.skipped.length ? "Downloads already linked." : "No readable downloads found in this folder.";
    backup.notice = [backup.notice, message].filter(Boolean).join(" ");
    if (result.errors.length) backup.error = `${result.errors.length} folders need attention. ${result.errors.slice(0, 3).join(" · ")}`;
  }

  function chooseFolder(reuse: boolean, downloadsOnly = false) {
    return backup.run("Looking for backups…", async () => {
      const folder = reuse ? await savedDownloadsFolder() : await pickDownloadsFolder();
      if (!folder) {
        if (reuse) throw new Error("Folder access expired. Choose the folder again.");
        return;
      }
      savedFolder = folder.name;
      const file = downloadsOnly ? null : await latestFolderBackup(folder.path);
      if (file) await preview(file.name, file.bytes, folder.path);
      else await linkDownloads(folder.path);
    });
  }

  function messageOf(cause: unknown): string {
    return cause instanceof Error ? cause.message : String(cause);
  }

  function repoFailureText(url: string, cause: unknown): string {
    return cause instanceof RepositoryError && cause.tried.length > 0
      ? `${url} — ${cause.message} (tried ${cause.tried.join(", ")})`
      : `${url} — ${messageOf(cause)}`;
  }

  function applyPending() {
    const chosen = backup.pending;
    if (!chosen) return;
    return backup.run("Starting restore…", async () => {
      const store = library.profile!.store;
      const { doc, ...report } = chosen;
      // Read this before the apply writes the backup's repository rows: only repositories this
      // device did not already have need their index fetched now.
      const before = summarizeImport(doc, await store.listExtensions(), await store.listRepos());
      let result;
      try {
        result = await applyDocument(store, doc, backup.stage);
      } catch (cause) {
        await library.refreshLibrary();
        throw new Error(`Restore interrupted. Some items may already be saved. ${messageOf(cause)}`);
      }
      backup.pending = null;
      library.historyClearedAt = Date.now();
      const failures: string[] = [];
      const repoFailureUrls: string[] = [];
      const catalogs: RepoCatalog[] = [];
      const handledRepoKeys = new Set<string>();
      const urlsToAdd = before.reposNotInstalled;
      let reposAdded = 0;

      for (let index = 0; index < urlsToAdd.length; index += 1) {
        const url = urlsToAdd[index];
        if (url === undefined) continue;
        backup.stage("Adding repositories", index, urlsToAdd.length);
        try {
          const repository = await library.addRepository(url);
          reposAdded += 1;
          handledRepoKeys.add(repoKey(url));
          handledRepoKeys.add(repoKey(repository.url));
          catalogs.push({ repoUrl: repository.url, entries: repository.extensions });
        } catch (cause) {
          repoFailureUrls.push(url);
          handledRepoKeys.add(repoKey(url));
          failures.push(repoFailureText(url, cause));
        }
      }
      if (urlsToAdd.length > 0) backup.stage("Adding repositories", urlsToAdd.length, urlsToAdd.length);

      // Install only the extensions the restored series actually need, from repositories that are
      // already on this device or were just added. Switched-off extensions are left for the switch.
      const missingNow = summarizeImport(doc, await store.listExtensions(), await store.listRepos()).missingSources;
      let installs: PlannedExtension[] = [];
      if (missingNow.some((source) => source.disabled !== true)) {
        backup.stage("Finding extensions in repositories…");
        let plan = planExtensionInstalls(missingNow, catalogs);
        for (const row of await store.listRepos()) {
          if (plan.unmatched.length === 0) break;
          const key = repoKey(row.url);
          if (key === "" || handledRepoKeys.has(key)) continue;
          handledRepoKeys.add(key);
          try {
            const entries = await library.repoEntries(row.url);
            catalogs.push({ repoUrl: row.url, entries });
          } catch (cause) {
            // A pinned repository that has never been published is a state, not a fault.
            if (!(row.pinned === true && isMissingIndex(cause))) {
              failures.push(`Repository ${row.url} could not be read — ${messageOf(cause)}`);
            }
            continue;
          }
          plan = planExtensionInstalls(missingNow, catalogs);
        }
        installs = plan.installs;
      }

      const installedNames: string[] = [];
      for (let index = 0; index < installs.length; index += 1) {
        const planned = installs[index];
        if (planned === undefined) continue;
        const { entry, repoUrl } = planned;
        backup.stage("Installing extensions", index, installs.length);
        try {
          const installed = await library.installEntry(entry, repoUrl);
          installedNames.push(installed.name ?? entry.name);
        } catch (cause) {
          failures.push(`${entry.name} — ${messageOf(cause)}`);
        }
      }
      if (installs.length > 0) backup.stage("Installing extensions", installs.length, installs.length);

      backup.stage("Refreshing library…");
      const checked = summarizeImport(doc, await store.listExtensions(), await store.listRepos());
      // applyDocument writes every repository row, even one whose index could not be fetched; keep
      // the failed ones visible so the reader can retry them instead of trusting a dead row.
      const summary = repoFailureUrls.length > 0 ? { ...checked, reposNotInstalled: repoFailureUrls } : checked;
      backup.applied = { ...report, summary, message: outcomeSentence(summary, result) };

      const parts = [`Restore complete. ${result.series} series and ${plural(result.chapters, "chapter")} restored.`];
      if (urlsToAdd.length > 0) {
        parts.push(reposAdded > 0 ? `Added ${plural(reposAdded, "repository", "repositories")}.` : "No repositories could be added.");
      }
      if (installedNames.length > 0) parts.push(`Installed ${plural(installedNames.length, "extension")}: ${installedNames.join(", ")}.`);
      if (installs.length > installedNames.length) {
        parts.push(`Could not install ${plural(installs.length - installedNames.length, "extension")}.`);
      }
      if (doc.series.length > 0) {
        parts.push(
          summary.missingSources.length > 0
            ? `${plural(summary.missingSources.length, "source")} still ${summary.missingSources.length === 1 ? "needs" : "need"} attention.`
            : "All restored sources are ready.",
        );
      }
      backup.notice = parts.join(" ");
      if (failures.length > 0) backup.error = failures.join(" · ");

      await library.refreshLibrary();
      await library.reloadRepositories();
      await categories.load(store);
      if (chosen.folderPath) await linkDownloads(chosen.folderPath);
    });
  }

  async function addRepositories(): Promise<void> {
    const store = library.profile?.store;
    const chosen = backup.pending ?? backup.applied;
    if (store === undefined || chosen === null) return;
    const urls = chosen.summary.reposNotInstalled;
    const addingBeforeRestore = backup.pending !== null;
    backup.addingRepos = true;
    backup.error = null;
    const failures: string[] = [];
    const failedKeys = new Set<string>();
    const addedKeys = new Set<string>();
    let added = 0;
    try {
      for (const url of urls) {
        const key = repoKey(url);
        try {
          await library.addRepository(url);
          added += 1;
          addedKeys.add(key);
        } catch (e) {
          failedKeys.add(key);
          failures.push(repoFailureText(url, e));
        }
      }
      const installed = new Set((await store.listRepos()).map(row => repoKey(row.url)));
      const remaining = urls.filter(url => {
        const key = repoKey(url);
        if (failedKeys.has(key)) return true;
        if (addedKeys.has(key)) return false;
        return !installed.has(key);
      });
      const summary = { ...chosen.summary, reposNotInstalled: remaining };
      if (backup.pending) backup.pending = { ...backup.pending, summary };
      if (backup.applied) backup.applied = { ...backup.applied, summary };
      backup.notice = added > 0
        ? `${added} ${added === 1 ? "repository" : "repositories"} added.${addingBeforeRestore ? " Restoring will install the extensions your series need." : " Any missing sources can now be installed from Extensions."}`
        : "No repositories added.";
      if (failures.length > 0) backup.error = failures.join(" · ");
    } catch (cause) {
      backup.error = messageOf(cause);
    } finally {
      backup.addingRepos = false;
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

  {#if backup.error}<p class="banner" role="alert">{backup.error}</p>{/if}
  {#if backup.notice}<p class="note selectable" role="status">{backup.notice}</p>{/if}
  {#if backup.busy}
    <div class="activity" role="status">
      <strong>{backup.busy}</strong>
      {#if backup.counts}
        <span>{backup.counts.done.toLocaleString()} / {backup.counts.total.toLocaleString()}</span>
      {/if}
      <progress class="progress" aria-label={backup.busy} value={backup.counts?.done} max={backup.counts?.total ?? 1}></progress>
      <p class="sub">You can browse while this runs. Keep the app open.</p>
    </div>
  {/if}

  <div class="cards">
    <section class="card">
      <h2>Restore</h2>
      {#if !pending}
        <p class="sub">Choose a HardlyTracking JSON or a Mihon, Komikku or Tachiyomi .tachibk file.</p>
        <input type="file" hidden bind:this={filePicker} onchange={chooseFile} />
        <button class="btn" {disabled} onclick={() => filePicker?.click()}>Choose a backup file</button>
        {#if canLinkMihon}
          <p class="sub">Choose your Mihon or Komikku folder to review the newest backup and link downloads in place. A folder without a backup links downloads only.</p>
          <button class="btn" {disabled} onclick={() => chooseFolder(false)}>Choose Mihon or Komikku folder</button>
          {#if savedFolder}
            <button class="btn ghost" {disabled} onclick={() => chooseFolder(true)}>Latest backup in {savedFolder}</button>
            <button class="btn ghost" {disabled} onclick={() => chooseFolder(true, true)}>Rescan downloads</button>
          {/if}
          <button class="btn ghost" {disabled} onclick={() => chooseFolder(false, true)}>Link downloads only</button>
        {/if}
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
          <p class="sub">Matching records will be overwritten. Other titles stay in your library.</p>
          <div class="acts2">
            <button class="btn" {disabled} onclick={applyPending}>{pending.folderPath ? "Restore & link downloads" : "Restore backup"}</button>
            <button class="btn ghost" {disabled} onclick={() => backup.pending = null}>Cancel</button>
          </div>

          {#if pending.summary.missingSources.length > 0}
            <details><summary>{pending.summary.missingSources.length} sources need attention</summary>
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
            <p class="sub">Linked downloads work offline. Restoring will try to install missing sources automatically.</p></details>
          {/if}

          {#if pending.summary.reposNotInstalled.length > 0}
            <div class="repos">
              <p class="sub">The file names {pending.summary.reposNotInstalled.length === 1 ? "a repository" : `${pending.summary.reposNotInstalled.length} repositories`} this device has not added:</p>
              <ul class="sources">
                {#each pending.summary.reposNotInstalled as url (url)}
                  <li><span class="sub mono selectable">{url}</span></li>
                {/each}
              </ul>
              <p class="sub">Restoring adds these automatically and installs the extensions your series need.</p>
              <button class="btn" {disabled} onclick={() => void addRepositories()}>
                {backup.addingRepos ? "Adding…" : "Add these repositories"}
              </button>
            </div>
          {/if}

        </div>
      {/if}
    </section>
  </div>

  {#if applied !== null}
    <section class="note-block" aria-label="Import report">
      <h2>Last import</h2>
      <button class="btn" onclick={() => go("/library")}>Open library</button>
      <p>{applied.message}</p>
      {#if applied.summary.missingSources.length > 0}
        <details><summary>{applied.summary.missingSources.length} sources need attention for online reading</summary>
        <ul class="sources">
          {#each applied.summary.missingSources as source (source.sourceId)}
            <li>
              <strong>{source.packageName ?? source.sourceId}</strong>
              <span class="sub">{source.disabled ? "installed but switched off" : "not installed"} · {source.seriesCount} series need it</span>
            </li>
          {/each}
        </ul></details>
      {/if}
      {#if applied.summary.reposNotInstalled.length > 0}
        <p class="sub">These repositories could not be added yet:</p>
        <ul class="sources">
          {#each applied.summary.reposNotInstalled as url (url)}
            <li><span class="sub mono selectable">{url}</span></li>
          {/each}
        </ul>
        <button class="btn" {disabled} onclick={() => void addRepositories()}>Retry adding repositories</button>
      {/if}
    </section>
  {/if}

  <section class="card">
    <h2>Export</h2>
    <ul class="formats">
      {#each EXPORT_FORMATS.filter(format => format.ready) as format (format.kind)}
        <li>
          <div class="fmt">
            <strong>{format.label}</strong>
            <span class="sub">{format.detail}</span>
          </div>
          <button class="btn" disabled={disabled || !!pending} onclick={() => void exportBackup(format.kind)}>
            {format.buttonLabel}
          </button>
        </li>
      {/each}
    </ul>
  </section>

  <section class="note-block">
    <h2>What stays on this device</h2>
    <ul>
      <li>Manga pages and downloaded images — those stay on the device.</li>
      <li>Extension APKs. Restore adds the backup's repositories and installs the extensions your series need when they are available.</li>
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

  .btn:disabled {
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

  .activity { margin-bottom: var(--s4); }
  .activity span { float: right; }
  progress { width: 100%; accent-color: var(--accent); }
  .card { min-width: 0; margin-bottom: var(--s3); overflow-wrap: anywhere; }
  .card .btn, summary { min-height: 44px; }
  .acts2, .formats li { flex-wrap: wrap; }
  summary { cursor: pointer; }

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
