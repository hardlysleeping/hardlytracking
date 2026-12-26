/**
 * Who is reading, and where the library lives.
 *
 * A profile is the honest answer to "is there a server behind this?" — the same
 * shape as HardlyReader's `ReaderProfile`, minus the sync half: a library on this
 * device is not a session with a fake token, it is a profile whose database is
 * local and whose providers are whatever the build configured.
 */
import { apiUrl } from "../lib/host";
import { createProviders, configuredMihonProvider, openDalvik, openHtServer, type DalvikHost, type RegistryConfig } from "./registry";
import { BUILTIN_ARCHIVE_ID, BUILTIN_HT_SERVER_ID, BUILTIN_SUWAYOMI_ID, ensureBuiltinExtensions, isBuiltin } from "./builtin";
import { suwayomiEnabled, setSuwayomiEnabled } from "../lib/suwayomi";
import { htServerEnabled, setHtServerEnabled } from "../lib/host";
import type { InstalledExtension } from "./dalvik";
import type { SourceProvider } from "./source";
import { openDatabase, type Database } from "../lib/db/open";
import { LibraryStore } from "../lib/db/store";
import { dbCookieJar, type CookieJar } from "../lib/webview/store";
import { detectPlatform } from "../lib/webview/index";
import { hostOf } from "../lib/webview/cookies";
import { loginSource, type LoginConsent, type LoginResult } from "./mihon-bridge";
import { grantConsent, isGranted, revokeConsent, type ConsentGrant } from "../lib/webview/consent";

/** Where the cookie grants live in this device's preferences. */
const CONSENT_PREF = "settings.consentGrants";
import { openHostRegistry } from "../lib/extensions/host-registry";
import { activeKomgaServers } from "../lib/komga";
import { createKomgaProvider, isKomgaAggregateSource } from "./komga";
import { createWebdavProvider } from "./webdav";
import { webdavEnabled, webdavSettings } from "../lib/webdav";
import { ensurePinnedRepo } from "../lib/extensions/pinned-repo";
import { portableRow, startPortable, type PortableInstallInput } from "../lib/extensions/portable-install";
import { portableConfig, portableCoversKind } from "../lib/extensions/portable-config";
import { createPortableProvider, type PortableRuntime } from "../lib/extensions/portable-provider";
import { splitId } from "./source";
import type { Source } from "./source";
import { createRunnerProvider, runtimeWithLang } from "../lib/hosts/runners/provider";
import { openRunnerWorker, type OpenRunner, type RunnerFormat } from "../lib/hosts/runners/runner-worker";
import { createAidokuProvider } from "../lib/hosts/wasm/aidoku-provider";
import {
  aidokuRow,
  aidokuRuntimeFromRow,
  validateAidokuPackage,
  type AidokuInstallInput,
} from "../lib/extensions/aidoku-install";
import {
  aidokuWorkerConfig,
  openAidokuWorker,
  requireAidokuTransport,
} from "../lib/extensions/worker/aidoku-runtime";
import type { WorkerLike } from "../lib/extensions/worker/portable-worker";

export interface LibraryProfile {
  readonly kind: "device";
  /** Stable, secret-free tag for scoping device keys. */
  readonly slug: string;
  readonly label: string;
  readonly store: LibraryStore;
  readonly providers: SourceProvider[];
  /** The extension host, when one answered `/capabilities`. Assigned again by `attachDalvik`. */
  dalvik: DalvikHost | null;
  /**
   * The paired HT-Server, when one answered.
   *
   * Replaced by `refreshHtServer()` when the address or the token changes — the pairing is a live
   * setting, and a card that saves an address while the provider keeps the old one reads as broken.
   */
  htServer: DalvikHost | null;
  /**
   * The cookie consent gate: which sources have been allowed to use which domains.
   *
   * On the profile rather than in a screen because the webview hand-off goes through `login()`,
   * and a permission that only some callers check is not a permission.
   */
  readonly consent: LoginConsent & { revoke(sourceId: string): Promise<void> };
  /** Where this build's APK extensions live: this device's database, or the host registry serving it. */
  readonly extensionWhere: "device" | "host";
  /** Every extension row the UI draws: the built-ins (this device's) plus the APK rows. */
  listExtensions(): Promise<InstalledExtension[]>;
  /** Re-probe the paired HT-Server. Resolves to a warning line, or `null` when it answered. */
  refreshHtServer(): Promise<string | null>;
  /**
   * Add this device's extension host after the library is already open.
   *
   * The host has to be started by someone — on a phone that is a JVM inside the app, which takes as
   * long as it takes. Opening the library must not wait for it: the database, the titles, the reading
   * history and the files are all this device's own, and a host that never answers used to hold all of
   * them behind one sentence. Called in the background; resolves to a warning line, or `null` when the
   * host answered and its sources are live.
   */
  attachDalvik(baseUrl: string): Promise<string | null>;
  /**
   * Rebuild the Komga provider from the saved address and login.
   *
   * Called when the card is saved: a provider built from the old address would leave the card and
   * Browse disagreeing, which reads as "the setting did nothing".
   */
  refreshKomga(): Promise<string | null>;
  /** Swap the existing Mihon provider after hosted settings change; no startup/network gate. */
  refreshSuwayomi(): Promise<string | null>;
  /** Rebuild the WebDAV provider after its card changes — the address and login are read then. */
  refreshWebdav(): Promise<string | null>;
  /** Configured hosts that did not answer — a banner, not silence. */
  readonly warnings: string[];
  /**
   * Install an APK's bytes on the host and remember what it exposes.
   *
   * The bytes are the install: the runtime has no install route, so this is one `/dalvik`
   * call carrying base64, and the id it answers with (sha256 of those bytes) is what every
   * later call names. The row lands in our database because the runtime keeps no list.
   */
  installApk(apk: Uint8Array, packageId: string, meta?: InstallMeta): Promise<InstalledExtension>;
  /**
   * Install a portable package: its `provider.js` is the install, kept on the row.
   *
   * It is started before the row is written, so a package that cannot answer `sources()` leaves the
   * working version in place rather than replacing it with one that draws nothing.
   */
  installPortable(input: PortableInstallInput & { repoUrl?: string }): Promise<InstalledExtension>;
  /**
   * Install a Suwatte runner: the bundle is booted before the row is written, for the same reason a
   * portable package is — a broken update must leave the working install in place.
   */
  installRunner(input: RunnerInstallInput): Promise<InstalledExtension>;
  /**
   * Install an Aidoku package: the `.aix` is validated and its provider asked for `sources()`
   * before the row is written, so a broken update leaves the working install untouched.
   */
  installAidoku(input: AidokuInstallInput): Promise<InstalledExtension>;
  /** Turn an installed extension on or off. Its row and its APK stay; its sources stop appearing. */
  setExtensionEnabled(extensionId: string, enabled: boolean): Promise<void>;
  /** Forget an extension: its row, and its sources with it. The APK is the host's to drop. */
  uninstallExtension(extensionId: string): Promise<void>;
  /** Where source cookies live on this device. */
  readonly cookies: CookieJar;
  /**
   * Log a source in through the in-app webview and hand what it set to the runtime.
   *
   * Resolves to what happened — `ok`, `cancelled`, `unsupported`, `failed`, `rejected` — because a
   * login that did not take has to be visible in the UI, not thrown away (matrix rows WEB-07/09).
   */
  login(sourceId: string, options?: { loginUrl?: string | null }): Promise<LoginResult>;
}

/**
 * A runner's channel is its own (`runnerCall`), so the portable runtime shape exists only to give the
 * registry something to close when the extension is removed or switched off.
 */
function runnerRuntime(opened: OpenRunner): PortableRuntime {
  return {
    supports: () => false,
    call: () => Promise.reject(new Error("this extension is a JavaScript runner; it answers the runner channel")),
    close: () => opened.close(),
  };
}

export const LOCAL_PROFILE_SLUG = "device://library";

/** What a repository knows about an APK that the host cannot tell us. */
export interface InstallMeta {
  repoUrl?: string;
  /** The index's name and icon, so the card says "MangaFire" instead of a package id. */
  name?: string;
  iconUrl?: string;
  versionName?: string;
  versionCode?: number;
  enabled?: boolean;
}

/** What the repository and the index say about a runner, so its card and updates can name it. */
export interface RunnerInstallInput {
  packageId: string;
  /** The index's name for it, which is what a person reads; the bundle's own name is the fallback. */
  name?: string;
  iconUrl?: string;
  /** The bundle text: a Suwatte `.stt`, or a Paperback `index.js`. */
  source: string;
  /** Which dialect the text is written in. Absent is Suwatte, the only format there used to be. */
  format?: RunnerFormat;
  /**
   * The repository's language code (`en`), from the index.
   *
   * A PaperBack source's own `langCode` is a flag emoji, so the index is the only place a real code
   * comes from; a Suwatte bundle declares its own and this is ignored for it.
   */
  lang?: string;
  metadata: { id: string; name: string; version: number | string; website?: string; languages?: string[]; rating?: number };
  versionName?: string;
  versionCode?: number;
  repoUrl?: string;
}

export interface OpenProfileOptions {
  /** No server requests on the path to opening the saved library. */
  localFirst?: boolean;
  database?: Database;
  label?: string;
  mihonBase?: string | null;
  /** Where the dalvik host answers; `undefined` = the app's own `/api/dalvik` proxy. */
  dalvikBase?: string | null;
  /** Probe override for tests. */
  fetchImpl?: typeof fetch;
  /** Worker spawn override for Aidoku install/enable/restore tests. */
  aidokuSpawn?: () => WorkerLike;
}

/**
 * Opens (or creates) the library on this device. First launch is this call and
 * nothing else: an empty IndexedDB opens in milliseconds, where a runtime probe is
 * a network round-trip that can fail. The one probe that does happen — `/capabilities`
 * on the dalvik host — is bounded to 4 s and its failure is a warning, never a throw:
 * the library must open with no server at all.
 */
export async function openLibraryProfile(options: OpenProfileOptions = {}): Promise<LibraryProfile> {
  const database = options.database ?? (await openDatabase());
  const store = new LibraryStore(database);
  // One jar per profile: cookies outlive the runtime process, which is the point of keeping them
  // here rather than trusting a `MemoryCookieJar` on the other side of a loopback port.
  const jar = dbCookieJar(database);
  // The webview's user agent, remembered so a later call looks like the client that logged in
  // (matrix row WEB-10). Per device, not per source: it is one webview.
  let sessionUserAgent = await store.getPref<string>("webview.userAgent");
  // Built-ins are installed before the providers are built, because a provider's switch is its row:
  // the first launch of a fresh install must already know that archive.org is on.
  const builtins = await ensureBuiltinExtensions(store);
  // The official repository is seeded here, beside the built-ins and before anything reads the list,
  // for the same reason: the first launch of a fresh install must already know where its own
  // extensions come from.
  await ensurePinnedRepo(store);
  const switches = {
    archive: builtins.find((row) => row.extensionId === BUILTIN_ARCHIVE_ID)?.enabled !== false,
    htServer: htServerEnabled(),
  };
  // Where the APK rows live. Asked once, at boot: a proxy answering `/api/host/extensions` means
  // this page is being served by a PC that is an HT-Server, and then its registry is the list — the
  // same list a paired phone reads, so the two screens cannot disagree.
  const hostRegistry = options.localFirst ? null : await openHostRegistry(store);
  /**
   * The consent gate, read from this device's own store.
   *
   * A grant is stored as a preference because it is a decision the user made and would expect to
   * survive a relaunch — and because a backup that carries it is a backup of the same person's
   * answers. `revoke` is what uninstalling a source calls.
   */
  const consent = {
    async isGranted(sourceId: string, domain: string): Promise<boolean> {
      return isGranted((await store.getPref<ConsentGrant[]>(CONSENT_PREF)) ?? [], sourceId, domain);
    },
    async grant(sourceId: string, domain: string): Promise<void> {
      const grants = (await store.getPref<ConsentGrant[]>(CONSENT_PREF)) ?? [];
      await store.setPref(CONSENT_PREF, grantConsent(grants, sourceId, domain, Date.now()));
    },
    async revoke(sourceId: string): Promise<void> {
      const grants = (await store.getPref<ConsentGrant[]>(CONSENT_PREF)) ?? [];
      const kept = revokeConsent(grants, sourceId);
      if (kept.length !== grants.length) await store.setPref(CONSENT_PREF, kept);
    },
  }

  const config: RegistryConfig = {
    store,
    localFirst: options.localFirst ?? false,
    // `null` is the local-only build; only an absent option means "the default runtime".
    mihonBase: options.mihonBase === undefined ? apiUrl("/api/mihon") : options.mihonBase,
    dalvikBase: options.dalvikBase === undefined ? apiUrl("/api/dalvik") : options.dalvikBase,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.aidokuSpawn === undefined ? {} : { aidokuSpawn: options.aidokuSpawn }),
    archiveEnabled: () => switches.archive,
    // The session: the jar this device keeps, and the UA the webview logged in with. Read on every
    // call, because the runtime's own jar is memory-only and has no read route (matrix row HTTP-07).
    cookies: jar,
    cookieConsent: consent.isGranted,
    userAgent: () => sessionUserAgent,
    ...(hostRegistry === null ? {} : { extensionList: () => hostRegistry.list() }),
  };
  const registry = await createProviders(config);

  let dalvik = registry.dalvik;
  const providers = registry.providers;

  /** The built-ins are this device's — the archive switch and the HT-Server pairing — so they never
   * come from a host registry, which holds APKs only. */
  async function listExtensions(): Promise<InstalledExtension[]> {
    if (hostRegistry === null) return (await store.listExtensions()).map(row => row.extensionId === BUILTIN_SUWAYOMI_ID ? { ...row, enabled: suwayomiEnabled() } : row);
    // A portable package or a Suwatte runner is this device's own code, never the PC's, so it
    // belongs on this side of the split even when the APK rows come from a host registry.
    const own = (await store.listExtensions()).filter(
      (row) => row.builtin === true || row.portable !== undefined || row.runner !== undefined || row.aidoku !== undefined,
    );
    return [...own.map(row => row.extensionId === BUILTIN_SUWAYOMI_ID ? { ...row, enabled: suwayomiEnabled() } : row), ...(await hostRegistry.list())];
  }

  const profile: LibraryProfile = {
    kind: "device",
    slug: LOCAL_PROFILE_SLUG,
    label: options.label ?? "HardlyTracking",
    store,
    providers,
    dalvik,
    htServer: registry.htServer,
    extensionWhere: hostRegistry === null ? "device" : "host",
    listExtensions,
    async refreshSuwayomi(): Promise<string | null> {
      const at = providers.findIndex(provider => provider.kind === "mihon");
      if (at >= 0) providers.splice(at, 1);
      const next = configuredMihonProvider(config);
      if (next !== null) providers.push(next);
      return null;
    },
    async refreshKomga(): Promise<string | null> {
      // One provider per enabled server: removing only the first would leave a stale second behind
      // when a card saves, so every Komga provider goes and the list is rebuilt from storage.
      for (let at = providers.length - 1; at >= 0; at--) {
        if (providers[at].kind === "komga") providers.splice(at, 1);
      }
      // An installed portable Komga package *is* the Komga provider now: the native one would list
      // every server a second time. It is restarted rather than probed, because its servers and
      // login arrive on `load` — saving an address has to take effect now, not after a relaunch.
      const installed = await store.listExtensions();
      if (portableCoversKind(installed, "komga")) {
        const notes: string[] = [];
        for (const row of installed) {
          if (row.portable?.kind !== "komga" || row.enabled === false) continue;
          const live = registry.portable.get(row.packageId);
          if (live !== undefined) {
            const at = providers.indexOf(live.provider);
            if (at >= 0) providers.splice(at, 1);
            live.runtime.close?.();
            registry.portable.delete(row.packageId);
          }
          try {
            const started = await startPortable({ id: row.packageId, kind: "komga" }, row.portable.source, portableConfig("komga"));
            const provider = createPortableProvider({
              kind: "komga",
              packageId: row.packageId,
              ownsProgress: false,
              runtime: started.runtime,
            });
            providers.push(provider);
            registry.portable.set(row.packageId, { provider, runtime: started.runtime });
            const libraries = started.sources.filter((source) => !source.id.endsWith(":all"));
            if (libraries.length === 0) {
              notes.push(`${row.name ?? row.packageId}: signed in, but no libraries are visible to that user`);
            }
          } catch (error) {
            notes.push(`${row.name ?? row.packageId}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        return notes.length === 0 ? null : notes.join("\n");
      }
      const warnings: string[] = [];
      for (const server of activeKomgaServers()) {
        const provider = createKomgaProvider({
          baseUrl: server.baseUrl,
          username: server.username,
          password: server.password,
          serverId: server.id,
          label: server.label,
          ...(server.libraryId === undefined ? {} : { libraryId: server.libraryId }),
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        });
        // Kept even when the probe fails: an unreachable server is a note, not a missing provider.
        // The next `sources()` — Browse's own reload — tries again instead of needing a relaunch.
        providers.push(provider);
        try {
          const sources = await provider.sources();
          const libraries = sources.filter((source) => !isKomgaAggregateSource(server.id, source.id));
          if (libraries.length === 0) warnings.push(`Komga ${server.label}: signed in, but no libraries are visible to that user`);
        } catch (error) {
          warnings.push(`Komga ${server.label} (${server.baseUrl}): ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return warnings.length === 0 ? null : warnings.join("\n");
    },
    async refreshWebdav(): Promise<string | null> {
      const at = providers.findIndex((provider) => provider.kind === "webdav");
      if (at >= 0) providers.splice(at, 1);
      const saved = webdavSettings();
      if (saved === null || !webdavEnabled()) return null;
      const provider = createWebdavProvider({
        ...saved,
        store,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });
      try {
        // The probe is the listing itself: a saved address that answers with files is working, and
        // one that answers 401 says so where the user typed it.
        const first = await provider.search("webdav:src:folder", "", 1);
        providers.push(provider);
        return first.items.length === 0 ? `${saved.url}: signed in, but that folder has no comics in it` : null;
      } catch (error) {
        return `${saved.url}: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
    async attachDalvik(baseUrl: string): Promise<string | null> {
      // Asked more than once on purpose. The host was started by this app moments ago, and the probe
      // carries a 4 s clock: while the main thread is still opening the library — a first launch with
      // a large one holds it for seconds — the answer is ready but the clock wins, plugin-http
      // cancels the request, and a healthy host was reported as missing ("Request cancelled", or
      // "undefined" when the bridge rejected with a bare string). Two more attempts after the shell
      // has painted tell a busy host from an absent one; a port with nothing on it refuses the
      // connection in milliseconds, so this costs a dead host nothing but two quick calls.
      let next = await openDalvik(config, baseUrl, listExtensions);
      for (const wait of [2_000, 5_000]) {
        if (next.dalvik !== null) break;
        await new Promise((resolve) => setTimeout(resolve, wait));
        next = await openDalvik(config, baseUrl, listExtensions);
      }
      const at = providers.findIndex((provider) => provider.kind === "dalvik");
      if (at >= 0) providers.splice(at, 1);
      if (next.provider !== null) providers.push(next.provider);
      // The closure's `dalvik` is what `installApk` and the sources read, so both have to move.
      dalvik = next.dalvik;
      profile.dalvik = next.dalvik;
      if (next.warning !== null) registry.warnings.push(next.warning);
      return next.warning;
    },
    async refreshHtServer(): Promise<string | null> {
      const next = await openHtServer(config);
      const at = providers.findIndex((provider) => provider.kind === "htserver");
      if (at >= 0) providers.splice(at, 1);
      if (next.provider !== null) providers.push(next.provider);
      this.htServer = next.host;
      return next.warning;
    },
    warnings: registry.warnings,
    async installApk(apk: Uint8Array, packageId: string, meta: InstallMeta = {}): Promise<InstalledExtension> {
      // Served by a PC that is an HT-Server: the registry is the host's, and the APK's bytes travel
      // once and stay there. This machine then owns them, which is what lets it hand them back to its
      // own runtime after a restart.
      if (hostRegistry !== null) {
        const row = await hostRegistry.install(apk, packageId, meta);
        if (dalvik !== null) {
          const at = dalvik.extensions.findIndex((extension) => extension.extensionId === row.extensionId);
          if (at >= 0) dalvik.extensions[at] = row;
          else dalvik.extensions.push(row);
        }
        return row;
      }
      if (dalvik === null) {
        throw new Error("no extension host answered /capabilities, so there is nothing to install onto");
      }
      const installed = await dalvik.client.install(apk);
      const row: InstalledExtension = {
        extensionId: installed.extensionId,
        packageId,
        ...(meta.name === undefined ? {} : { name: meta.name }),
        ...(meta.iconUrl === undefined ? {} : { iconUrl: meta.iconUrl }),
        sources: installed.sources,
        enabled: meta.enabled ?? true,
        ...(meta.repoUrl === undefined ? {} : { repoUrl: meta.repoUrl }),
        ...(meta.versionName === undefined ? {} : { versionName: meta.versionName }),
        ...(meta.versionCode === undefined ? {} : { versionCode: meta.versionCode }),
        // Kept on the row, not in memory: the runtime holds APKs only in memory, so this device is
        // what lets an extension survive a restart of the runtime the user never sees.
        apk: apk.buffer.slice(apk.byteOffset, apk.byteOffset + apk.byteLength) as ArrayBuffer,
      };
      await store.putExtension(row);
      // The provider reads this same array, so the new sources are live on the next call —
      // and the same APK twice replaces its own row instead of duplicating 61 sources.
      const at = dalvik.extensions.findIndex((extension) => extension.extensionId === row.extensionId);
      if (at >= 0) dalvik.extensions[at] = row;
      else dalvik.extensions.push(row);
      return row;
    },
    async installPortable(input): Promise<InstalledExtension> {
      // Start first: a package that throws on load or answers no sources must not overwrite a working
      // install with a row that can never produce one.
      const started = await startPortable(input.manifest, input.source, portableConfig(input.manifest.kind));
      const row = await portableRow(
        {
          manifest: input.manifest,
          source: input.source,
          ...(input.repoUrl === undefined ? {} : { repoUrl: input.repoUrl }),
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        },
        started.sources,
      );
      await store.putExtension(row);
      // The old provider (this was an update) is swapped, not shadowed: two providers of one kind
      // would answer the same id, and `providerFor` keeps whichever came first.
      const previous = registry.portable.get(input.manifest.id);
      if (previous !== undefined) {
        const at = providers.indexOf(previous.provider);
        if (at >= 0) providers.splice(at, 1);
        previous.runtime.close?.();
        registry.portable.delete(input.manifest.id);
      }
      if (row.enabled === false) {
        started.runtime.close?.();
        return row;
      }
      const provider = createPortableProvider({
        kind: input.manifest.kind,
        packageId: input.manifest.id,
        ownsProgress: input.manifest.kind !== "komga" && input.manifest.kind !== "mihon",
        runtime: started.runtime,
      });
      providers.push(provider);
      registry.portable.set(input.manifest.id, { provider, runtime: started.runtime });
      return row;
    },
    async installRunner(input): Promise<InstalledExtension> {
      const format = input.format ?? "suwatte";
      // Boot first, as with a portable package: a bundle that will not start must not replace a
      // working install with a row that can never answer.
      const opened = await openRunnerWorker({ packageId: input.packageId, source: input.source, format });
      // A Suwatte bundle declares its own `languages`; a Paperback one cannot (its `langCode` is a
      // flag emoji), so the repository's code is used when the bundle has none.
      const runtime = runtimeWithLang(opened.runtime, input.lang ?? input.metadata.languages?.[0]);
      const provider = createRunnerProvider(format, input.packageId, runtime);
      let sources: Source[];
      try {
        sources = await provider.sources();
      } catch (error) {
        opened.close();
        throw error;
      }
      // The bundle is the truth about itself: its own name and site are what the card and the source
      // row should say, and the index's entry only supplies the version the repository published.
      const metadata = {
        id: runtime.id,
        name: runtime.name,
        version: input.metadata.version,
        ...(runtime.website === undefined ? {} : { website: runtime.website }),
        ...(runtime.lang === undefined ? {} : { languages: [runtime.lang] }),
        ...(runtime.nsfw === true ? { rating: 2 } : {}),
      };
      const row: InstalledExtension = {
        extensionId: `${format}:${input.packageId}`,
        packageId: input.packageId,
        name: input.name ?? metadata.name,
        sources: sources.map((source) => {
          const { native } = splitId(source.id);
          const entry: { id: string; name: string; lang?: string } = { id: native, name: source.name };
          if (source.lang !== undefined) entry.lang = source.lang;
          return entry;
        }),
        enabled: true,
        versionName: input.versionName ?? String(input.metadata.version),
        runner: { format, source: input.source, metadata },
      };
      if (typeof input.versionCode === "number") row.versionCode = input.versionCode;
      if (input.iconUrl !== undefined) row.iconUrl = input.iconUrl;
      if (input.repoUrl !== undefined) row.repoUrl = input.repoUrl;
      await store.putExtension(row);

      // Swap, never shadow: two providers of one kind would answer the same ids, and `providerFor`
      // keeps whichever came first.
      const previous = registry.portable.get(input.packageId);
      if (previous !== undefined) {
        const at = providers.indexOf(previous.provider);
        if (at >= 0) providers.splice(at, 1);
        previous.runtime.close?.();
        registry.portable.delete(input.packageId);
      }
      providers.push(provider);
      registry.portable.set(input.packageId, { provider, runtime: runnerRuntime(opened) });
      return row;
    },
    async installAidoku(input): Promise<InstalledExtension> {
      // A packaged app has no local API server behind `/api/aidoku`; refuse before unpacking or
      // persisting a row whose searches could never fetch anything.
      requireAidokuTransport();
      // Validate and unpack before touching any runtime or row: a bad archive must not cost the
      // working install.
      const pkg = validateAidokuPackage(input.aix);
      const runtime = await openAidokuWorker({
        packageId: pkg.info.id,
        wasm: pkg.wasm,
        info: pkg.info,
        config: aidokuWorkerConfig(),
        ...(options.aidokuSpawn === undefined ? {} : { spawn: options.aidokuSpawn }),
      });
      const provider = createAidokuProvider({ packageId: pkg.info.id, info: pkg.info, runtime });
      let sources: Source[];
      try {
        // Boot first: a package that cannot answer `sources()` must not replace a working install.
        sources = await provider.sources();
      } catch (error) {
        runtime.close();
        throw error;
      }
      const row = aidokuRow(
        {
          info: pkg.info,
          wasm: pkg.wasm,
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.iconUrl === undefined ? {} : { iconUrl: input.iconUrl }),
          ...(input.repoUrl === undefined ? {} : { repoUrl: input.repoUrl }),
          ...(input.versionName === undefined ? {} : { versionName: input.versionName }),
          ...(input.versionCode === undefined ? {} : { versionCode: input.versionCode }),
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        },
        sources,
      );
      try {
        await store.putExtension(row);
      } catch (error) {
        runtime.close();
        throw error;
      }
      // Swap, never shadow: two providers for one package would answer the same ids.
      const previous = registry.aidoku.get(pkg.info.id);
      if (previous !== undefined) {
        const at = providers.indexOf(previous.provider);
        if (at >= 0) providers.splice(at, 1);
        previous.runtime.close();
        registry.aidoku.delete(pkg.info.id);
      }
      if (row.enabled === false) {
        runtime.close();
        return row;
      }
      providers.push(provider);
      registry.aidoku.set(pkg.info.id, { provider, runtime });
      return row;
    },
    async setExtensionEnabled(extensionId: string, enabled: boolean): Promise<void> {
      // A portable package has no host to tell and no APK to keep: its provider is a worker this
      // profile owns, so the switch either starts one or stops one.
      const portableRow = (await store.listExtensions()).find((row) => row.extensionId === extensionId && row.portable !== undefined);
      if (portableRow?.portable !== undefined) {
        await store.putExtension({ ...portableRow, enabled });
        const live = registry.portable.get(portableRow.packageId);
        if (!enabled) {
          if (live !== undefined) {
            const at = providers.indexOf(live.provider);
            if (at >= 0) providers.splice(at, 1);
            live.runtime.close?.();
            registry.portable.delete(portableRow.packageId);
          }
          return;
        }
        if (live !== undefined) return;
        const started = await startPortable(
          { id: portableRow.packageId, kind: portableRow.portable.kind },
          portableRow.portable.source,
          portableConfig(portableRow.portable.kind),
        );
        const provider = createPortableProvider({
          kind: portableRow.portable.kind,
          packageId: portableRow.packageId,
          ownsProgress: portableRow.portable.kind !== "komga" && portableRow.portable.kind !== "mihon",
          runtime: started.runtime,
        });
        providers.push(provider);
        registry.portable.set(portableRow.packageId, { provider, runtime: started.runtime });
        return;
      }
      // A Suwatte runner is a row and a worker of ours too, the same as a portable package: its text
      // stays on the row, so the switch either starts a worker or stops one, with no repository in it.
      const runnerRow = (await store.listExtensions()).find(
        (row) => row.extensionId === extensionId && row.runner !== undefined,
      );
      if (runnerRow?.runner !== undefined) {
        await store.putExtension({ ...runnerRow, enabled });
        const live = registry.portable.get(runnerRow.packageId);
        if (!enabled) {
          if (live !== undefined) {
            const at = providers.indexOf(live.provider);
            if (at >= 0) providers.splice(at, 1);
            live.runtime.close?.();
            registry.portable.delete(runnerRow.packageId);
          }
          return;
        }
        if (live !== undefined) return;
        const format = runnerRow.runner.format ?? "suwatte";
        const opened = await openRunnerWorker({ packageId: runnerRow.packageId, source: runnerRow.runner.source, format });
        const runtime = runtimeWithLang(opened.runtime, runnerRow.runner.metadata.languages?.[0]);
        const provider = createRunnerProvider(format, runnerRow.packageId, runtime);
        providers.push(provider);
        registry.portable.set(runnerRow.packageId, { provider, runtime: runnerRuntime(opened) });
        return;
      }
      // An Aidoku source is the same shape of worker-owned row: its wasm stays on the row, so the
      // switch either starts a fresh runtime or stops the live one.
      const aidokuLeaving = (await store.listExtensions()).find(
        (row) => row.extensionId === extensionId && row.aidoku !== undefined,
      );
      if (aidokuLeaving?.aidoku !== undefined) {
        if (enabled) requireAidokuTransport();
        await store.putExtension({ ...aidokuLeaving, enabled });
        const live = registry.aidoku.get(aidokuLeaving.packageId);
        if (!enabled) {
          if (live !== undefined) {
            const at = providers.indexOf(live.provider);
            if (at >= 0) providers.splice(at, 1);
            live.runtime.close();
            registry.aidoku.delete(aidokuLeaving.packageId);
          }
          return;
        }
        if (live !== undefined) return;
        const runtime = await aidokuRuntimeFromRow(aidokuLeaving, options.aidokuSpawn);
        if (runtime === null) return;
        const provider = createAidokuProvider({
          packageId: aidokuLeaving.packageId,
          info: aidokuLeaving.aidoku.info,
          runtime,
        });
        providers.push(provider);
        registry.aidoku.set(aidokuLeaving.packageId, { provider, runtime });
        return;
      }
      // A built-in has no host to tell: its provider reads this flag on the next call.
      if (isBuiltin(extensionId)) {
        const row = await store.getExtension(extensionId);
        if (row !== undefined) await store.putExtension({ ...row, enabled });
        if (extensionId === BUILTIN_ARCHIVE_ID) switches.archive = enabled;
        if (extensionId === BUILTIN_SUWAYOMI_ID) {
          setSuwayomiEnabled(enabled);
          await this.refreshSuwayomi();
        }
        // The HT-Server's switch is the pairing decision: the address and token stay, its sources
        // stop being offered. Nothing else on this device changes.
        if (extensionId === BUILTIN_HT_SERVER_ID) {
          switches.htServer = enabled;
          setHtServerEnabled(enabled);
          // Its provider was built (or not) from that switch, so the list follows it now instead of
          // at the next launch.
          const at = providers.findIndex((provider) => provider.kind === "htserver");
          if (at >= 0) providers.splice(at, 1);
          if (enabled) {
            const next = await openHtServer(config);
            if (next.provider !== null) providers.push(next.provider);
            this.htServer = next.host;
          } else {
            this.htServer = null;
          }
        }
        return;
      }
      if (!enabled) {
        const row = dalvik?.extensions.find((entry) => entry.extensionId === extensionId)
          ?? (hostRegistry === null ? await store.getExtension(extensionId) : (await hostRegistry.list()).find((entry) => entry.extensionId === extensionId));
        for (const source of row?.sources ?? []) await consent.revoke(source.id);
      }
      if (hostRegistry !== null) {
        await hostRegistry.setEnabled(extensionId, enabled);
        const row = (await hostRegistry.list()).find((extension) => extension.extensionId === extensionId);
        if (row !== undefined && dalvik !== null) {
          const at = dalvik.extensions.findIndex((extension) => extension.extensionId === extensionId);
          if (at >= 0) dalvik.extensions[at] = row;
        }
        return;
      }
      const row = await store.getExtension(extensionId);
      if (row === undefined) return;
      const next: InstalledExtension = { ...row, enabled };
      await store.putExtension(next);
      if (dalvik === null) return;
      const at = dalvik.extensions.findIndex((extension) => extension.extensionId === extensionId);
      if (at >= 0) dalvik.extensions[at] = next;
    },
    async uninstallExtension(extensionId: string): Promise<void> {
      // There is nothing to uninstall: the code is in the app. Refusing keeps a stray call from
      // deleting a row that would be re-seeded on the next launch and look like a bug.
      if (isBuiltin(extensionId)) throw new Error(`${extensionId} is built in; disable it instead`);
      // A portable package or a Suwatte runner is a row and a worker of ours: forgetting it is
      // deleting the code, which is exactly what "uninstall" means for a source that never had an APK.
      const portableLeaving = await store.getExtension(extensionId);
      if (
        portableLeaving?.portable !== undefined ||
        portableLeaving?.runner !== undefined ||
        portableLeaving?.aidoku !== undefined
      ) {
        if (portableLeaving.aidoku !== undefined) {
          const live = registry.aidoku.get(portableLeaving.packageId);
          if (live !== undefined) {
            const at = providers.indexOf(live.provider);
            if (at >= 0) providers.splice(at, 1);
            live.runtime.close();
            registry.aidoku.delete(portableLeaving.packageId);
          }
        } else {
          const live = registry.portable.get(portableLeaving.packageId);
          if (live !== undefined) {
            const at = providers.indexOf(live.provider);
            if (at >= 0) providers.splice(at, 1);
            live.runtime.close?.();
            registry.portable.delete(portableLeaving.packageId);
          }
        }
        for (const source of portableLeaving.sources) await consent.revoke(source.id);
        await store.removeExtension(extensionId);
        return;
      }
      // Its sources' permissions go with it: a reinstall is a new question, and a grant for a source
      // that no longer exists is a permission nobody can see or take back.
      const leaving = (dalvik?.extensions.find((row) => row.extensionId === extensionId)?.sources ?? (await store.getExtension(extensionId))?.sources ?? []).map((source) => source.id);
      for (const id of leaving) await consent.revoke(id);
      if (hostRegistry !== null) {
        await hostRegistry.remove(extensionId);
        // The old row may still sit in this device's database from before the registry existed. It is
        // not the list any more, but leaving it there would resurrect the extension on a build with no
        // proxy behind it.
        await store.removeExtension(extensionId);
        if (dalvik !== null) {
          const at = dalvik.extensions.findIndex((extension) => extension.extensionId === extensionId);
          if (at >= 0) dalvik.extensions.splice(at, 1);
        }
        return;
      }
      await store.removeExtension(extensionId);
      if (dalvik === null) return;
      const at = dalvik.extensions.findIndex((extension) => extension.extensionId === extensionId);
      if (at >= 0) dalvik.extensions.splice(at, 1);
    },
    cookies: jar,
    consent,
    async login(sourceId: string, loginOptions: { loginUrl?: string | null } = {}): Promise<LoginResult> {
      if (dalvik === null) {
        throw new Error("no extension host answered /capabilities, so there is no runtime to sign in to");
      }
      const bare = sourceId.replace(/^dalvik:/, "").replace(/^src:/, "");
      if (detectPlatform() === "capacitor" && dalvik.capabilities.sourceSessions !== 1) {
        return { status: "unsupported", sourceId: bare, reason: "Sign-in requires an updated extension runtime with separate source sessions." };
      }
      // The site comes from the installed extension's own source list — the same value the
      // provider hands the runtime as `source-base-url`, so both ends scope the cookies to one host.
      const found = dalvik.extensions
        .flatMap((extension) => extension.sources)
        .find((source) => source.id === bare);
      const baseUrl = found?.baseUrl;
      if (baseUrl === undefined || hostOf(baseUrl) === null) {
        throw new Error(`source ${bare} has no site address, so there is no page to log in on`);
      }
      const result = await loginSource(
        {
          sourceId: bare,
          baseUrl,
          ...(found?.name === undefined ? {} : { title: found.name }),
          ...(loginOptions.loginUrl === undefined ? {} : { loginUrl: loginOptions.loginUrl }),
        },
        {
          client: dalvik.client,
          extensions: dalvik.extensions,
          jar,
          consent,
        },
      );
      // The UA only comes back from a successful login, and it is a device fact, so it is kept even
      // though the cookies are the source's: the next login page will present the same client.
      if (result.status === "ok" && result.userAgent !== undefined) {
        sessionUserAgent = result.userAgent;
        await store.setPref("webview.userAgent", result.userAgent);
      }
      return result;
    },
  };
  return profile;
}

/**
 * Authority, stated once.
 *
 * `ownsProgress: false` (Mihon, Komga) means the server is the writer and our row is
 * a mirror; `true` (local) means we are. Every progress write in the app goes through
 * this function, so "who owns this row" is never re-decided at a call site.
 */
export function progressWriter(provider: SourceProvider): "server" | "device" {
  return provider.ownsProgress ? "device" : "server";
}
