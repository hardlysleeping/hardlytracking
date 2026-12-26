/**
 * Aidoku package install, persisted row, enable/disable and uninstall.
 *
 * The fixture is the real v3 `.aix` used by the package/worker tests: validation runs it through
 * `WebAssembly.Module`, install persists its wasm on the extension row, and the profile owns one
 * worker/provider per package the same way it does for portable packages and JavaScript runners.
 */
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";

import { memoryDatabase } from "../../src/lib/db/open.ts";
import { openLibraryProfile } from "../../src/api/profile.ts";
import { AIDOKU_PROTOCOL } from "../../src/lib/extensions/worker/aidoku-protocol.ts";
import { AIDOKU_TRANSPORT_UNAVAILABLE } from "../../src/lib/extensions/worker/aidoku-runtime.ts";
import {
  AIDOKU_PACKAGE_LIMIT_BYTES,
  aidokuExtensionId,
  aidokuPackageUrl,
  aidokuRow,
  aidokuRuntimeFromRow,
  downloadAidokuPackage,
  validateAidokuPackage,
} from "../../src/lib/extensions/aidoku-install.ts";

const aix = new Uint8Array(
  readFileSync(fileURLToPath(new URL("../fixtures/aidoku/ar.aasq-v3.aix", import.meta.url))),
);

const SOURCE_JSON = JSON.stringify({
  info: {
    id: "test.source",
    name: "Test",
    version: 1,
    url: "https://example.test",
    contentRating: 0,
    languages: ["en"],
    minAppVersion: "0.1.0",
  },
});

function packageWithWasm(wasm) {
  return zipSync({
    "Payload/source.json": strToU8(SOURCE_JSON),
    "Payload/main.wasm": wasm,
  });
}

/** A valid wasm module importing one unknown function (`env:boom()`), nothing else. */
const UNKNOWN_IMPORT_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x02, 0x0c, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x04, 0x62, 0x6f, 0x6f, 0x6d, 0x00, 0x00,
]);

/** A valid wasm module with no exports at all. */
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

function makeWorker(load = "ready") {
  let listener = () => undefined;
  const worker = {
    posted: [],
    terminated: false,
    addEventListener(type, fn) {
      assert.equal(type, "message");
      listener = fn;
    },
    postMessage(message) {
      worker.posted.push(message);
      if (message.type !== "load") return;
      queueMicrotask(() => {
        if (load === "failed" || load.startsWith("failed:")) {
          listener({
            data: {
              type: "failed",
              error: { code: "threw", message: load === "failed" ? "the wasm failed to load" : load.slice("failed:".length) },
            },
          });
          return;
        }
        listener({ data: { type: "ready", protocol: AIDOKU_PROTOCOL } });
      });
    },
    terminate() {
      worker.terminated = true;
    },
  };
  return worker;
}

function workerFactory(loadAt = () => "ready") {
  const workers = [];
  const spawn = () => {
    const worker = makeWorker(loadAt(workers.length));
    workers.push(worker);
    return worker;
  };
  return { workers, spawn };
}

const LOCAL_SERVER = { protocol: "http:", origin: "http://device.test", href: "http://device.test/" };
const PACKAGED_BUILD = {
  protocol: "capacitor:",
  origin: "capacitor://localhost",
  href: "capacitor://localhost/",
};

let savedLocation;
beforeEach(() => {
  savedLocation = globalThis.location;
  globalThis.location = LOCAL_SERVER;
});
afterEach(() => {
  if (savedLocation === undefined) delete globalThis.location;
  else globalThis.location = savedLocation;
});

async function openProfile(aidokuSpawn) {
  return openLibraryProfile({
    database: memoryDatabase(),
    localFirst: true,
    mihonBase: null,
    dalvikBase: null,
    ...(aidokuSpawn === undefined ? {} : { aidokuSpawn }),
  });
}

test("downloadAidokuPackage follows the repository URL, rejects bad status, and enforces the size cap", async () => {
  const previousLocation = globalThis.location;
  const previousStorage = globalThis.localStorage;
  delete globalThis.location;
  try {
    let seen;
    const bytes = await downloadAidokuPackage(
      { name: "3asq", apkUrl: "https://repo.test/ar.aasq.aix" },
      async (url, init) => {
        seen = { url, init };
        return new Response(aix, {
          status: 200,
          headers: { "content-length": String(aix.byteLength) },
        });
      },
    );
    assert.equal(seen.url, "https://repo.test/ar.aasq.aix");
    assert.equal(seen.init?.redirect, "follow");
    assert.equal(bytes.byteLength, aix.byteLength);
    assert.equal(Buffer.compare(Buffer.from(bytes), Buffer.from(aix)), 0);

    // No local server: a third-party repository must never receive the pairing token.
    globalThis.localStorage = {
      getItem: (key) => (key === "hardlytracking.token" ? "tok" : null),
      setItem() {},
      removeItem() {},
    };
    let directUrl;
    await downloadAidokuPackage(
      { name: "3asq", apkUrl: "https://repo.test/ar.aasq.aix" },
      async (url) => {
        directUrl = url;
        return new Response(aix, { status: 200 });
      },
    );
    assert.equal(directUrl, "https://repo.test/ar.aasq.aix");
    globalThis.location = LOCAL_SERVER;
    assert.equal(aidokuPackageUrl(directUrl), `/api/repo?url=${encodeURIComponent(directUrl)}&token=tok`);
    delete globalThis.location;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;

    await assert.rejects(
      () =>
        downloadAidokuPackage(
          { name: "3asq", apkUrl: "https://repo.test/missing.aix" },
          async () => new Response("nope", { status: 404 }),
        ),
      /could not download 3asq: the repository answered 404/,
    );

    // Content-Length is checked before the body is read.
    await assert.rejects(
      () =>
        downloadAidokuPackage(
          { name: "3asq", apkUrl: "https://repo.test/declared-big.aix" },
          async () =>
            new Response(new Uint8Array(0), {
              status: 200,
              headers: { "content-length": String(AIDOKU_PACKAGE_LIMIT_BYTES + 1) },
            }),
        ),
      /3asq's Aidoku package is 8388609 bytes, over the 8388608-byte limit/,
    );

    // The actual bytes are checked too, when no Content-Length was sent.
    const oversized = new Uint8Array(AIDOKU_PACKAGE_LIMIT_BYTES + 1);
    await assert.rejects(
      () =>
        downloadAidokuPackage(
          { name: "3asq", apkUrl: "https://repo.test/actual-big.aix" },
          async () => ({
            ok: true,
            status: 200,
            headers: { get: () => null },
            arrayBuffer: async () => oversized.buffer,
          }),
        ),
      /3asq's Aidoku package is 8388609 bytes, over the 8388608-byte limit/,
    );

    // A build with a local server routes through the same-origin repository proxy.
    globalThis.location = { protocol: "https:", origin: "https://app.test" };
    assert.equal(
      aidokuPackageUrl("https://repo.test/ar.aasq.aix"),
      `/api/repo?url=${encodeURIComponent("https://repo.test/ar.aasq.aix")}`,
    );
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});

test("validateAidokuPackage accepts the real v3 package and names every refusal", () => {
  const pkg = validateAidokuPackage(aix);
  assert.equal(pkg.info.id, "ar.aasq");
  assert.equal(pkg.wasm.byteLength, 247_120);

  assert.throws(
    () => validateAidokuPackage(new Uint8Array([1, 2, 3])),
    (error) => /not an Aidoku package: the archive could not be read as a zip/.test(error.message),
  );
  assert.throws(
    () => validateAidokuPackage(zipSync({ "Payload/source.json": strToU8(SOURCE_JSON) })),
    (error) => /not an Aidoku package: missing Payload\/main\.wasm/.test(error.message),
  );
  assert.throws(
    () => validateAidokuPackage(packageWithWasm(new Uint8Array([0x00, 0x61, 0x73, 0x6d]))),
    (error) => /not an Aidoku package: .*not valid WebAssembly/.test(error.message),
  );
  assert.throws(
    () => validateAidokuPackage(packageWithWasm(UNKNOWN_IMPORT_WASM)),
    (error) => /not an Aidoku package: .*env:boom/.test(error.message),
  );
  assert.throws(
    () => validateAidokuPackage(packageWithWasm(EMPTY_WASM)),
    (error) => {
      assert.match(error.message, /not an Aidoku package: .*missing required exports/);
      assert.match(error.message, /start/);
      assert.match(error.message, /get_search_manga_list/);
      assert.match(error.message, /memory/);
      return true;
    },
  );
});

test("Aidoku install, enable and runtime boot are refused when the build has no local proxy", async () => {
  const factory = workerFactory();
  const profile = await openProfile(factory.spawn);
  const installed = await profile.installAidoku({ aix, name: "Disabled", enabled: false });
  assert.equal(installed.enabled, false);
  assert.equal(factory.workers.length, 1);
  assert.equal(factory.workers[0].terminated, true);
  assert.equal(profile.providers.filter((provider) => provider.kind === "aidoku").length, 0);

  globalThis.location = PACKAGED_BUILD;
  const refused = (error) => {
    assert.equal(error.message, AIDOKU_TRANSPORT_UNAVAILABLE);
    return true;
  };
  await assert.rejects(() => profile.installAidoku({ aix, name: "Packaged" }), refused);
  await assert.rejects(
    () => profile.setExtensionEnabled(installed.extensionId, true),
    refused,
  );
  await assert.rejects(() => aidokuRuntimeFromRow(installed, factory.spawn), refused);
  assert.equal(factory.workers.length, 1, "a refused call must not spawn a worker");
  assert.equal((await profile.store.getExtension(installed.extensionId))?.enabled, false);
  assert.equal(profile.providers.filter((provider) => provider.kind === "aidoku").length, 0);
});

test("aidokuRow maps bare source ids and aidokuRuntimeFromRow boots only an Aidoku row", async () => {
  const pkg = validateAidokuPackage(aix);
  const row = aidokuRow(
    {
      info: pkg.info,
      wasm: pkg.wasm,
      name: "3asq (repo)",
      iconUrl: "https://repo.test/icon.png",
      repoUrl: "https://repo.test/index.json",
      versionName: "3.1",
      versionCode: 31,
    },
    [
      {
        id: "aidoku:ar.aasq",
        provider: "aidoku",
        name: "3asq",
        lang: "ar",
        baseUrl: "https://3asq.online",
        nsfw: false,
      },
    ],
  );

  assert.equal(aidokuExtensionId("ar.aasq"), "aidoku:ar.aasq");
  assert.equal(row.extensionId, "aidoku:ar.aasq");
  assert.equal(row.packageId, "ar.aasq");
  assert.equal(row.name, "3asq (repo)");
  assert.deepEqual(row.sources, [{ id: "ar.aasq", name: "3asq", lang: "ar" }]);
  assert.equal(row.enabled, true);
  assert.equal(row.versionName, "3.1");
  assert.equal(row.versionCode, 31);
  assert.equal(row.iconUrl, "https://repo.test/icon.png");
  assert.equal(row.repoUrl, "https://repo.test/index.json");
  assert.ok(row.aidoku !== undefined);
  assert.ok(row.aidoku.wasm instanceof ArrayBuffer);
  assert.equal(row.aidoku.wasm.byteLength, 247_120);
  assert.deepEqual(row.aidoku.info, pkg.info);

  assert.equal(
    await aidokuRuntimeFromRow({ extensionId: "aidoku:x", packageId: "x", sources: [], enabled: true }),
    null,
  );

  const factory = workerFactory();
  const runtime = await aidokuRuntimeFromRow(row, factory.spawn);
  assert.ok(runtime !== null);
  assert.equal(runtime.packageId, "ar.aasq");
  assert.equal(factory.workers.length, 1);
  const load = factory.workers[0].posted[0];
  assert.equal(load.type, "load");
  assert.equal(load.packageId, "ar.aasq");
  assert.equal(load.wasmBase64.length > 0, true);
  assert.equal(
    Buffer.compare(Buffer.from(load.wasmBase64, "base64"), Buffer.from(pkg.wasm)),
    0,
  );
  assert.deepEqual(load.info, pkg.info);
  assert.deepEqual(load.config, { proxyBase: "/api/aidoku" });
  runtime.close();
  assert.equal(factory.workers[0].terminated, true);
});

test("installAidoku persists the row, registers a provider, and disable/uninstall stop its worker", async () => {
  const factory = workerFactory();
  const profile = await openProfile(factory.spawn);
  const row = await profile.installAidoku({
    aix,
    name: "3asq (repo)",
    iconUrl: "https://repo.test/icon.png",
    repoUrl: "https://repo.test/index.json",
    versionName: "3.1",
    versionCode: 31,
  });

  assert.equal(row.extensionId, "aidoku:ar.aasq");
  assert.equal(row.packageId, "ar.aasq");
  assert.equal(row.name, "3asq (repo)");
  assert.deepEqual(row.sources, [{ id: "ar.aasq", name: "3asq", lang: "ar" }]);
  assert.equal(row.enabled, true);
  assert.equal(row.versionName, "3.1");
  assert.equal(row.versionCode, 31);
  assert.equal(row.iconUrl, "https://repo.test/icon.png");
  assert.equal(row.repoUrl, "https://repo.test/index.json");
  assert.ok(row.aidoku !== undefined);
  assert.ok(row.aidoku.wasm instanceof ArrayBuffer);
  assert.equal(row.aidoku.wasm.byteLength, 247_120);
  assert.equal(row.aidoku.info.id, "ar.aasq");

  const stored = await profile.store.getExtension(row.extensionId);
  assert.equal(stored?.extensionId, row.extensionId);
  assert.equal(stored?.aidoku?.wasm.byteLength, 247_120);
  assert.equal(stored?.name, "3asq (repo)");

  assert.equal(factory.workers.length, 1);
  assert.equal(factory.workers[0].terminated, false);
  const aidokuProviders = () => profile.providers.filter((provider) => provider.kind === "aidoku");
  assert.equal(aidokuProviders().length, 1);
  assert.deepEqual(await aidokuProviders()[0].sources(), [
    {
      id: "aidoku:ar.aasq",
      provider: "aidoku",
      name: "3asq",
      lang: "ar",
      baseUrl: "https://3asq.online",
      nsfw: false,
    },
  ]);
  assert.equal(
    (await profile.listExtensions()).some((entry) => entry.extensionId === row.extensionId),
    true,
  );

  // Disabling closes the worker and takes the provider out of the live set; the row stays.
  await profile.setExtensionEnabled(row.extensionId, false);
  assert.equal((await profile.store.getExtension(row.extensionId))?.enabled, false);
  assert.equal(aidokuProviders().length, 0);
  assert.equal(factory.workers[0].terminated, true);

  // Enabling again starts a fresh worker and provider.
  await profile.setExtensionEnabled(row.extensionId, true);
  assert.equal((await profile.store.getExtension(row.extensionId))?.enabled, true);
  assert.equal(factory.workers.length, 2);
  assert.equal(factory.workers[1].terminated, false);
  assert.equal(aidokuProviders().length, 1);

  await profile.consent.grant("ar.aasq", "3asq.online");
  assert.equal(await profile.consent.isGranted("ar.aasq", "3asq.online"), true);

  await profile.uninstallExtension(row.extensionId);
  assert.equal(await profile.store.getExtension(row.extensionId), undefined);
  assert.equal(aidokuProviders().length, 0);
  assert.equal(factory.workers[1].terminated, true);
  assert.equal(await profile.consent.isGranted("ar.aasq", "3asq.online"), false);
});

test("a failed Aidoku update leaves the installed row and provider untouched, and a good update swaps them", async () => {
  const factory = workerFactory((index) => (index === 1 ? "failed:broken update" : "ready"));
  const profile = await openProfile(factory.spawn);
  await profile.installAidoku({ aix, name: "First" });
  const aidokuProviders = () => profile.providers.filter((provider) => provider.kind === "aidoku");
  assert.equal(aidokuProviders().length, 1);
  const firstProvider = aidokuProviders()[0];

  await assert.rejects(
    () => profile.installAidoku({ aix, name: "Broken Update" }),
    /broken update/,
  );
  assert.equal(factory.workers.length, 2);
  assert.equal(factory.workers[1].terminated, true, "the failed new worker is closed");
  assert.equal(factory.workers[0].terminated, false, "the previous worker keeps running");
  assert.equal((await profile.store.getExtension("aidoku:ar.aasq"))?.name, "First");
  assert.equal(aidokuProviders().length, 1);
  assert.equal(aidokuProviders()[0], firstProvider, "the previous provider is untouched");

  await assert.rejects(
    () => profile.installAidoku({ aix: new Uint8Array([1, 2, 3]), name: "Bad" }),
    /not an Aidoku package/,
  );
  assert.equal(factory.workers.length, 2, "a validation failure spawns no worker");
  assert.equal((await profile.store.getExtension("aidoku:ar.aasq"))?.name, "First");
  assert.equal(aidokuProviders()[0], firstProvider);

  const updated = await profile.installAidoku({
    aix,
    name: "Updated",
    versionName: "3.2",
    versionCode: 32,
  });
  assert.equal(updated.name, "Updated");
  assert.equal(factory.workers.length, 3);
  assert.equal(factory.workers[0].terminated, true, "the previous worker is closed on swap");
  assert.equal(factory.workers[2].terminated, false);
  assert.equal(aidokuProviders().length, 1);
  assert.notEqual(aidokuProviders()[0], firstProvider, "the new provider replaces the old one");
  assert.equal((await profile.store.getExtension("aidoku:ar.aasq"))?.name, "Updated");
  assert.equal((await profile.store.getExtension("aidoku:ar.aasq"))?.versionCode, 32);
  assert.deepEqual(await aidokuProviders()[0].sources(), [
    {
      id: "aidoku:ar.aasq",
      provider: "aidoku",
      name: "3asq",
      lang: "ar",
      baseUrl: "https://3asq.online",
      nsfw: false,
    },
  ]);
});

test("installing Aidoku disabled keeps the row, closes its runtime, and removes the previous provider", async () => {
  const factory = workerFactory();
  const profile = await openProfile(factory.spawn);
  await profile.installAidoku({ aix, name: "First" });
  assert.equal(profile.providers.filter((provider) => provider.kind === "aidoku").length, 1);

  const disabled = await profile.installAidoku({ aix, name: "Second", enabled: false });
  assert.equal(disabled.enabled, false);
  const stored = await profile.store.getExtension("aidoku:ar.aasq");
  assert.equal(stored?.enabled, false);
  assert.equal(stored?.name, "Second");
  assert.equal(factory.workers.length, 2);
  assert.equal(factory.workers[0].terminated, true, "the previous worker is closed");
  assert.equal(factory.workers[1].terminated, true, "the new runtime is closed when disabled");
  assert.equal(profile.providers.filter((provider) => provider.kind === "aidoku").length, 0);

  await profile.uninstallExtension(disabled.extensionId);
  assert.equal(await profile.store.getExtension(disabled.extensionId), undefined);
});

test("listExtensions keeps an Aidoku row on a host-backed profile", async () => {
  const previousLocation = globalThis.location;
  const previousFetch = globalThis.fetch;
  const hostRow = {
    extensionId: "apk:on-pc",
    packageId: "pc.pkg",
    name: "On the PC",
    sources: [{ id: "1", name: "PC Source" }],
    enabled: true,
  };
  globalThis.location = { protocol: "http:", origin: "http://device.test", href: "http://device.test/" };
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/host\/extensions$/);
    return new Response(JSON.stringify({ extensions: [hostRow] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const profile = await openLibraryProfile({
      database: memoryDatabase(),
      localFirst: false,
      mihonBase: null,
      dalvikBase: null,
    });
    assert.equal(profile.extensionWhere, "host");

    const pkg = validateAidokuPackage(aix);
    const row = aidokuRow(
      { info: pkg.info, wasm: pkg.wasm },
      [
        {
          id: "aidoku:ar.aasq",
          provider: "aidoku",
          name: "3asq",
          lang: "ar",
          baseUrl: pkg.info.url,
          nsfw: false,
        },
      ],
    );
    await profile.store.putExtension(row);

    const listed = await profile.listExtensions();
    assert.equal(
      listed.some((entry) => entry.extensionId === "aidoku:ar.aasq"),
      true,
      "an Aidoku row is device-owned even when APK rows come from the host",
    );
    assert.equal(listed.some((entry) => entry.extensionId === "apk:on-pc"), true);
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    globalThis.fetch = previousFetch;
  }
});

test("failed Aidoku enable leaves the row disabled and allows a clean retry", async () => {
  const factory = workerFactory((index) => index === 1 ? "failed:boot failed" : "ready");
  const profile = await openProfile(factory.spawn);
  const { extensionId } = await profile.installAidoku({ aix, enabled: false });
  await assert.rejects(profile.setExtensionEnabled(extensionId, true), /boot failed/);
  assert.equal((await profile.store.getExtension(extensionId)).enabled, false);
  assert.equal(factory.workers[1].terminated, true);
  assert.equal(profile.providers.some((p) => p.kind === "aidoku"), false);
  await profile.setExtensionEnabled(extensionId, true);
  assert.equal((await profile.store.getExtension(extensionId)).enabled, true);
  assert.equal(profile.providers.filter((p) => p.kind === "aidoku").length, 1);
  await profile.setExtensionEnabled(extensionId, false);
});

test("a failed enable write closes the new worker without registering it", async (t) => {
  const factory = workerFactory();
  const profile = await openProfile(factory.spawn);
  const { extensionId } = await profile.installAidoku({ aix, enabled: false });
  t.mock.method(profile.store, "putExtension", async () => { throw new Error("disk full"); });
  await assert.rejects(profile.setExtensionEnabled(extensionId, true), /disk full/);
  assert.equal((await profile.store.getExtension(extensionId)).enabled, false);
  assert.ok(factory.workers.every((worker) => worker.terminated));
  assert.equal(profile.providers.some((p) => p.kind === "aidoku"), false);
});

test("overlapping toggles and uninstall leave no duplicate or orphaned workers", async () => {
  const factory = workerFactory();
  const profile = await openProfile(factory.spawn);
  const { extensionId } = await profile.installAidoku({ aix, enabled: false });
  const toggle = (enabled) => profile.setExtensionEnabled(extensionId, enabled);
  await Promise.all([toggle(true), toggle(true)]);
  assert.equal(factory.workers.filter((worker) => !worker.terminated).length, 1);
  assert.equal(profile.providers.filter((p) => p.kind === "aidoku").length, 1);
  await Promise.all([toggle(false), toggle(true), profile.uninstallExtension(extensionId)]);
  assert.equal(await profile.store.getExtension(extensionId), undefined);
  assert.ok(factory.workers.every((worker) => worker.terminated));
  assert.equal(profile.providers.some((p) => p.kind === "aidoku"), false);
});
