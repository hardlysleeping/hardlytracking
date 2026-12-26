/**
 * Which providers this build talks to.
 *
 * One list, built once, and a lookup by id prefix. A provider is only registered
 * when it is configured: an unconfigured Komga must not appear in the UI as an
 * empty shelf, because "no series" and "no server" are different answers.
 *
 * Two hosts are probed rather than assumed, because both are separate processes on another port
 * (or another machine): a M-Extension-Server answers `/capabilities`, and so does a paired HT-Server.
 * A host that answers gets a provider built from the APKs installed there; a host that does not is a
 * warning line, not a silent empty shelf.
 *
 * The two are **different kinds** (`dalvik`, `htserver`) on purpose. Both speak the same `/dalvik`
 * protocol and their extension ids are SHA-256s that are byte-identical on both machines, so one
 * shared kind would make `providerFor` hand a phone's id to the PC and every call land on the wrong
 * host.
 */
import { apiUrl, htServerBase, hostToken, remoteHost } from "../lib/host";
import { komgaEnabled, komgaServers as savedKomgaServers, type KomgaServer } from "../lib/komga";
import { browserMihonTransport, createMihonProvider } from "./mihon";
import { createSuwayomiProvider } from "./suwayomi";
import { suwayomiEnabled, suwayomiSettings } from "../lib/suwayomi";
import { createLocalProvider } from "./local";
import { createArchiveProvider } from "./archive";
import {
  DalvikClient,
  createDalvikProvider,
  type DalvikCapabilities,
  type DalvikReadState,
  type InstalledExtension,
} from "./dalvik";
import { listHtServerExtensions } from "./htserver";
import { createKomgaProvider, isKomgaAggregateSource } from "./komga";
import { createWebdavProvider } from "./webdav";
import type { Transport } from "./transport";
import { webdavEnabled, webdavSettings } from "../lib/webdav";
import { splitId, type SourceProvider } from "./source";
import type { LibraryStore } from "../lib/db/store";
import { detectPlatform } from "../lib/webview/index";
import type { CookieJar } from "../lib/webview/store";
import { wirePreferences } from "../lib/extensions/prefs";
import { createPortableProvider, type PortableRuntime } from "../lib/extensions/portable-provider";
import { createRunnerProvider, runtimeWithLang } from "../lib/hosts/runners/provider";
import { openRunnerWorker } from "../lib/hosts/runners/runner-worker";
import { portableConfig, portableCoversKind } from "../lib/extensions/portable-config";
import { openPortableWorker, type WorkerLike } from "../lib/extensions/worker/portable-worker";
import { createAidokuProvider } from "../lib/hosts/wasm/aidoku-provider";
import { aidokuRuntimeFromRow } from "../lib/extensions/aidoku-install";
import type { AidokuRuntime } from "../lib/extensions/worker/aidoku-runtime";

export interface RegistryConfig {
  store: LibraryStore;
  /** Build local providers without remote handshakes; attach hosts after the saved library opens. */
  localFirst?: boolean;
  /** Legacy/default Mihon runtime; `null` disables the fallback, not an explicitly saved Suwayomi. */
  mihonBase?: string | null;
  /**
   * Where the dalvik host is reachable: an absolute loopback URL in the packaged app,
   * the app's own `/api/dalvik` proxy in the browser. `null` disables it.
   */
  dalvikBase?: string | null;
  /** Probe override, so a test can hand the registry a stub host. */
  fetchImpl?: typeof fetch;
  /**
   * Worker spawn override for saved Suwatte runners, so a test can boot one without a browser
   * `Worker`; the browser path and the test path then run the same loader.
   */
  spawnRunner?: () => WorkerLike;
  /**
   * Whether the built-in archive.org extension is on. `undefined` means yes, so a test that does not
   * care about the switch still gets the provider.
   */
  archiveEnabled?: () => boolean;
  /**
   * Where this device keeps source cookies, so a logged-in source stays logged in across a runtime
   * restart (the runtime's own jar is memory-only). Absent means no session is carried.
   */
  cookies?: CookieJar;
  /** No grant means no access to the device jar, even on a shared domain. */
  cookieConsent?: (sourceId: string, host: string) => Promise<boolean>;
  /**
   * The user's own Komga servers, when configured; absent means "read the saved list".
   *
   * `null` is no server; `undefined` is the saved setting. One provider is built per enabled entry,
   * each with its own server id, so two logins on one box stay two sources.
   */
  komgaServers?: KomgaServer[] | null;
  /** The single-server shape, kept for callers that predate the list. */
  komga?: { baseUrl: string; username: string; password: string } | null;
  /** The user's own WebDAV folder; absent means "read the saved setting". */
  webdav?: { url: string; username: string; password: string } | null;
  /** Its switch, read live like Komga's. */
  webdavEnabled?: () => boolean;
  /** Its switch, read live so turning it off takes effect without a restart. */
  komgaEnabled?: () => boolean;
  /** The UA the webview logged in with, read per call (matrix row WEB-10). */
  userAgent?: () => string | undefined;
  /** Loopback port of the app's webview bridge, when this build hosts one. */
  webviewPort?: () => number | undefined;
  /**
   * Where this build's APK extensions are listed.
   *
   * Default: this device's database. A build that is itself an HT-Server passes the host registry
   * instead, so the PC's own Extensions screen and a paired phone read one list — two lists drift
   * the moment either side installs something.
   */
  extensionList?: () => Promise<InstalledExtension[]>;
  /**
   * How a portable package's worker is spawned.
   *
   * Default: a real `Worker`. Overridable so the boot path can be tested off-device — the rest of
   * the wiring is the same either way, and the alternative is a boot nobody can test.
   */
  portableSpawn?: () => WorkerLike;
  /**
   * How an Aidoku source's worker is spawned.
   *
   * Default: a real `Worker`. Overridable so restore/enable can be tested off-device while the
   * rest of the wiring stays the same.
   */
  aidokuSpawn?: () => WorkerLike;
}

/** A live host: the client to install through, and the list it reads. */
export interface DalvikHost {
  baseUrl: string;
  client: DalvikClient;
  capabilities: DalvikCapabilities;
  /** The same array the provider reads — installing an APK pushes into it. */
  extensions: InstalledExtension[];
}

/**
 * How long a host may take to answer a probe.
 *
 * `/capabilities` is the handshake that turns an address into a provider. A runtime that has bound its
 * port but wedged — a JVM stopped mid-start — accepts the connection and then says nothing, and a
 * request with no deadline waits for the session. That is how the *library* became hostage to the
 * *extension host*: the provider set was built before a single title was read.
 */
export const NET_PROBE_DEADLINE_MS = 8_000;

/** `work`, or a rejection naming `what` once `ms` pass. The timer never outlives the race. */
export async function withinDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer in ${Math.round(ms / 1000)} s`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface ProviderSet {
  providers: SourceProvider[];
  /**
   * Portable extensions that are live this session, keyed by package id.
   *
   * The runtime is here because the provider cannot close itself: disabling or uninstalling a
   * package has to terminate the worker it was running in, or a disabled source keeps a thread and
   * an installed-then-updated package keeps the old code alive beside the new one.
   */
  portable: Map<string, { provider: SourceProvider; runtime: PortableRuntime }>;
  /**
   * Aidoku sources that are live this session, keyed by package id.
   *
   * Each has its own dedicated worker, so disabling, uninstalling or updating one closes that
   * runtime instead of leaving old wasm running beside the new package.
   */
  aidoku: Map<string, { provider: SourceProvider; runtime: AidokuRuntime }>;
  /** `null` when no host answered `/capabilities`. */
  dalvik: DalvikHost | null;
  /** The paired HT-Server, when one answered. Its own kind, its own ids. */
  htServer: DalvikHost | null;
  /** Configured hosts that did not answer. Shown, never swallowed. */
  warnings: string[];
}

/** This device's read marks, as the dalvik provider needs them. */
function readStateFor(store: LibraryStore): DalvikReadState {
  return {
    read: async (chapterIds) => {
      const marks = await Promise.all(chapterIds.map(async (id) => ((await store.isRead(id)) ? id : null)));
      return new Set(marks.filter((id): id is string => id !== null));
    },
    mark: (chapterId, read) => store.setRead(chapterId, read),
  };
}

/**
 * A source's saved settings, read on every call.
 *
 * The runtime's own preference store is memory-only, so this device is the store: a restart would
 * otherwise forget the address that makes a self-hosted source reachable at all. It is per device on
 * purpose — the phone's settings for a host source are the phone's, and the PC's own provider sends
 * the PC's.
 */
function preferencesFor(store: LibraryStore): (sourceId: string) => Promise<Array<Record<string, unknown>> | undefined> {
  return async (sourceId) => {
    const saved = await store.getSourcePrefs(sourceId);
    return saved === undefined ? undefined : wirePreferences(saved);
  };
}

export interface HtServerResult {
  host: DalvikHost | null;
  provider: SourceProvider | null;
  warning: string | null;
}

/**
 * The paired HT-Server, as a provider — or `null` when there is no pairing.
 *
 * The list comes from the PC's own routes (`/api/host/extensions`), not from a `/dalvik` call: the
 * protocol has no way to say what is installed. Those rows carry no APK bytes, so `apkResend` is off
 * — a phone must never hand its own APK to the PC.
 */
export async function openHtServer(config: RegistryConfig): Promise<HtServerResult> {
  const base = htServerBase();
  if (base === "") return { host: null, provider: null, warning: null };

  const client = new DalvikClient({
    baseUrl: base,
    // The PC's runtime mints `http://127.0.0.1:8792/image/…`, and 127.0.0.1 on the phone is the
    // phone. Every one of those addresses belongs to the PC's proxy here.
    rewriteRuntimeAssets: true,
    token: hostToken,
    ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
  });
  try {
    const capabilities = await client.capabilities();
    const extensions = await listHtServerExtensions(remoteHost());
    const provider = createDalvikProvider({
      client,
      extensions,
      kind: "htserver",
      apkResend: false,
      // The PC has no read-state API either, so the marks are this device's — the same store the
      // local provider writes to.
      readState: readStateFor(config.store),
      preferences: preferencesFor(config.store),
    });
    return { host: { baseUrl: base, client, capabilities, extensions }, provider, warning: null };
  } catch (error) {
    return {
      host: null,
      provider: null,
      warning: `HT-Server ${remoteHost()}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Build without a network gate: explicit hosted settings override only the legacy Mihon fallback. */
export function configuredMihonProvider(config: RegistryConfig): SourceProvider | null {
  if (!suwayomiEnabled()) return null;
  const saved = suwayomiSettings();
  if (saved !== null) return createSuwayomiProvider({
    ...saved, ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
  });
  const base = config.mihonBase === undefined ? apiUrl("/api/mihon") : config.mihonBase;
  return base === null ? null : createMihonProvider(browserMihonTransport(base, config.fetchImpl));
}

export async function createProviders(config: RegistryConfig): Promise<ProviderSet> {
  const providers: SourceProvider[] = [];
  const warnings: string[] = [];
  const extensionList = config.extensionList ?? (() => config.store.listExtensions());
  // Read once: the portable loop and the displacement rule must agree on what is installed.
  const installedRows = await config.store.listExtensions();
  const portable = new Map<string, { provider: SourceProvider; runtime: PortableRuntime }>();
  const aidoku = new Map<string, { provider: SourceProvider; runtime: AidokuRuntime }>();

  const mihon = configuredMihonProvider(config);
  if (mihon !== null) providers.push(mihon);

  providers.push(createLocalProvider(config.store));

  // archive.org needs no host, no token and no configuration: it is a public catalogue, so it is
  // always built and never appears as an empty shelf. Its switch is the built-in extension's own
  // row, read live, so turning it off in Extensions takes effect without a restart.
  providers.push(
    createArchiveProvider({
      ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
      ...(config.archiveEnabled === undefined ? {} : { enabled: config.archiveEnabled }),
      // Present so a downloaded volume is kept: the second read of a 40 MB scan must not be a
      // second download, and a library that survives a reload should not forget a book it fetched.
      ...(config.store === undefined ? {} : { store: config.store }),
    }),
  );

  /**
   * Komga: one provider per enabled server.
   *
   * Two entries may share an address; what separates them is the id their ids carry, not the URL.
   * A server that is enabled but unreachable is a *warning* naming its label, not a silent empty
   * shelf: the difference between "nothing here" and "your server is off" is the whole point.
   */
  const komgaList: KomgaServer[] | null =
    config.komgaServers !== undefined
      ? config.komgaServers
      : config.komga === undefined
        ? savedKomgaServers()
        : config.komga === null
          ? []
          : [{ id: "default", label: "Komga", enabled: true, ...config.komga }];
  const komgaOn =
    config.komgaServers !== undefined
      ? true
      : config.komgaEnabled === undefined
        ? komgaEnabled()
        : config.komgaEnabled();
  if (komgaOn && !portableCoversKind(installedRows, "komga")) {
    for (const server of komgaList ?? []) {
      if (!server.enabled || server.baseUrl === "" || server.username === "" || server.password === "") continue;
      const provider = createKomgaProvider({
        baseUrl: server.baseUrl,
        username: server.username,
        password: server.password,
        serverId: server.id,
        label: server.label,
        ...(server.libraryId === undefined ? {} : { libraryId: server.libraryId }),
        ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
      });
      if (config.localFirst) {
        providers.push(provider);
        continue;
      }
      // Registered before it is asked anything: a server that is asleep at launch must still be a
      // row someone can retry, not a provider that never existed. `sources()` is asked again on the
      // next source load, so a boot-time blip heals without a relaunch.
      providers.push(provider);
      try {
        // Explicit connection checks remain available outside local-first startup.
        const sources = await provider.sources();
        // `sources()` always answers the aggregate card, so "no libraries" is its absence, not an
        // empty array. A signed-in login that sees no libraries must still say so.
        const libraries = sources.filter((source) => !isKomgaAggregateSource(server.id, source.id));
        if (libraries.length === 0) warnings.push(`Komga ${server.label}: signed in, but no libraries are visible to that user`);
      } catch (error) {
        warnings.push(`Komga ${server.label} (${server.baseUrl}): ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /**
   * A WebDAV folder, when one is configured.
   *
   * The probe is a real `PROPFIND`, because "configured" and "reachable" are different answers and
   * the user needs to know which one they have. Nothing is downloaded at boot: listing a folder is
   * one request, and a book is fetched the first time it is opened.
   */
  const webdav = config.webdav === undefined ? webdavSettings() : config.webdav;
  if (webdav !== null && (config.webdavEnabled === undefined ? webdavEnabled() : config.webdavEnabled())) {
    const provider = createWebdavProvider({
      ...webdav,
      store: config.store,
      ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
    });
    providers.push(provider);
  }

  /**
   * Portable extensions. No network, no handshake: the code is on the row, so this is the same kind
   * of work as reading a saved setting.
   *
   * A package that fails to start is a warning naming it and nothing else — one broken extension must
   * not cost the user the other sources on the same boot.
   */
  for (const row of installedRows) {
    if (row.portable === undefined) continue;
    if (row.enabled === false) continue;
    try {
      const runtime = await openPortableWorker({
        packageId: row.packageId,
        source: row.portable.source,
        config: portableConfig(row.portable.kind),
        ...(config.fetchImpl === undefined ? {} : { request: config.fetchImpl as unknown as Transport }),
        ...(config.portableSpawn === undefined ? {} : { spawn: config.portableSpawn }),
      });
      const provider = createPortableProvider({
        kind: row.portable.kind,
        packageId: row.packageId,
        // A server-owned source keeps its own progress; a catalogue has none to keep.
        ownsProgress: row.portable.kind !== "komga" && row.portable.kind !== "mihon",
        runtime,
      });
      providers.push(provider);
      portable.set(row.packageId, { provider, runtime });
    } catch (error) {
      warnings.push(`${row.name ?? row.packageId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * JavaScript runners (Suwatte `.stt`, Paperback `index.js`). The bundle is on the row, so this is
   * reading saved text rather than a handshake, and one that fails to start is a warning naming it —
   * never a boot that fails.
   */
  for (const row of installedRows) {
    if (row.runner === undefined) continue;
    if (row.enabled === false) continue;
    const format = row.runner.format ?? "suwatte";
    try {
      const opened = await openRunnerWorker({
        packageId: row.packageId,
        source: row.runner.source,
        format,
        ...(config.spawnRunner === undefined ? {} : { spawn: config.spawnRunner }),
      });
      const runtime = runtimeWithLang(opened.runtime, row.runner.metadata.languages?.[0]);
      const provider = createRunnerProvider(format, row.packageId, runtime);
      providers.push(provider);
      portable.set(row.packageId, {
        provider,
        runtime: {
          supports: () => false,
          call: () => Promise.reject(new Error("this extension is a JavaScript runner; it answers the runner channel")),
          close: () => opened.close(),
        },
      });
    } catch (error) {
      warnings.push(`${row.name ?? row.packageId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Aidoku sources. Like runners, the wasm is on the row: booting one needs no repository and no
   * download. Each starts in its own worker, and a source that fails to load is a warning naming
   * it, never a boot that fails.
   */
  for (const row of installedRows) {
    if (row.aidoku === undefined) continue;
    if (row.enabled === false) continue;
    let runtime: AidokuRuntime | null = null;
    try {
      runtime = await aidokuRuntimeFromRow(row, config.aidokuSpawn);
      if (runtime === null) continue;
      const provider = createAidokuProvider({ packageId: row.packageId, info: row.aidoku.info, runtime });
      providers.push(provider);
      aidoku.set(row.packageId, { provider, runtime });
    } catch (error) {
      runtime?.close();
      warnings.push(`${row.name ?? row.packageId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let dalvik: DalvikHost | null = null;
  const dalvikBase = config.dalvikBase === undefined ? apiUrl("/api/dalvik") : config.dalvikBase;
  if (dalvikBase !== null && !config.localFirst) {
    const attached = await openDalvik(config, dalvikBase, extensionList);
    if (attached.provider !== null) providers.push(attached.provider);
    if (attached.warning !== null) warnings.push(attached.warning);
    dalvik = attached.dalvik;
  }

  const htServer = config.localFirst
    ? { host: null, provider: null, warning: null }
    : await openHtServer(config);
  if (htServer.provider !== null) providers.push(htServer.provider);
  if (htServer.warning !== null) warnings.push(htServer.warning);

  return { providers, portable, aidoku, dalvik, htServer: htServer.host, warnings };
}

/**
 * Turn an address into the extension host, with a deadline on the handshake.
 *
 * Exported because the same step runs twice: at open, when a proxy answers immediately, and later in
 * the background, when an on-device runtime has finished starting. The library never waits on it.
 */
export async function openDalvik(
  config: RegistryConfig,
  baseUrl: string,
  extensionList: () => Promise<InstalledExtension[]> = () => config.store.listExtensions(),
  /** Overridable so a test can prove the deadline without waiting eight seconds. */
  deadlineMs = NET_PROBE_DEADLINE_MS,
): Promise<{ dalvik: DalvikHost | null; provider: SourceProvider | null; warning: string | null }> {
  const client = new DalvikClient({
    baseUrl,
    // Runtime-owned proxy URLs belong to the host we actually reached, even if its
    // advertised hostname/port differs (localhost versus the native bridge's 127.0.0.1).
    rewriteRuntimeAssets: true,
    ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
  });
  try {
    const capabilities = await withinDeadline(client.capabilities(), deadlineMs, `the extension host at ${baseUrl}`);
    // Read once so the sources of an APK installed last launch are there before the first paint; the
    // array stays live afterwards. Built-ins are excluded: they have no APK and no runtime handle, so
    // feeding one to the host would ask it to run a package it never saw.
    const extensions = (await extensionList()).filter((row) => row.builtin !== true);
    const provider = createDalvikProvider({
      client,
      extensions,
      // The session travels on every call: cookies from this device's jar, the UA the webview used,
      // and — when this build hosts one — the port of the app's own webview bridge.
      ...(config.cookieConsent === undefined || (detectPlatform() === "capacitor" && capabilities.sourceSessions !== 1)
        ? {} : { cookieConsent: config.cookieConsent }),
      ...(config.cookies === undefined ? {} : { cookies: config.cookies }),
      ...(config.userAgent === undefined ? {} : { userAgent: config.userAgent }),
      ...(config.webviewPort === undefined ? {} : { webviewPort: config.webviewPort }),
      preferences: preferencesFor(config.store),
      readState: readStateFor(config.store),
    });
    return { dalvik: { baseUrl, client, capabilities, extensions }, provider, warning: null };
  } catch (error) {
    return {
      dalvik: null,
      provider: null,
      warning: `dalvik: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function providerFor(providers: SourceProvider[], id: string): SourceProvider {
  const { provider } = splitId(id);
  const sameKind = providers.filter((p) => p.kind === provider);
  // Several providers can share a kind (one Komga per server); the owner of the id wins. Falling
  // back to the first keeps every single-instance kind working, `owns` or no `owns`.
  const found = sameKind.find((p) => p.owns === undefined || p.owns(id)) ?? sameKind[0];
  if (found === undefined) throw new Error(`no ${provider} provider is configured`);
  return found;
}
