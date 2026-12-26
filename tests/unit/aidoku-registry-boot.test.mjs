/**
 * Aidoku rows restored through the real registry boot.
 *
 * The install path keeps the wasm and metadata on the extension row, so a later launch has no
 * repository and no download to repeat. `createProviders` reads those rows and builds the providers
 * the Library talks to: enabled rows become live providers with one worker each, disabled rows are
 * skipped, and a row that fails to load is a warning rather than a failed boot.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { memoryDatabase } from "../../src/lib/db/open.ts";
import { LibraryStore } from "../../src/lib/db/store.ts";
import { createProviders, providerFor } from "../../src/api/registry.ts";
import { AIDOKU_PROTOCOL } from "../../src/lib/extensions/worker/aidoku-protocol.ts";
import { AIDOKU_TRANSPORT_UNAVAILABLE } from "../../src/lib/extensions/worker/aidoku-runtime.ts";
import {
  aidokuRow,
  validateAidokuPackage,
} from "../../src/lib/extensions/aidoku-install.ts";

const aix = new Uint8Array(
  readFileSync(fileURLToPath(new URL("../fixtures/aidoku/ar.aasq-v3.aix", import.meta.url))),
);
const pkg = validateAidokuPackage(aix);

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
              error: {
                code: "threw",
                message: load === "failed" ? "the wasm failed to load" : load.slice("failed:".length),
              },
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

function rowFor(packageId, { infoName = pkg.info.name, rowName, enabled = true } = {}) {
  const info = { ...pkg.info, id: packageId, name: infoName };
  const source = {
    id: `aidoku:${packageId}`,
    provider: "aidoku",
    name: infoName,
    lang: info.languages[0],
    baseUrl: info.url,
    nsfw: info.contentRating >= 2,
  };
  const input = { info, wasm: pkg.wasm };
  if (rowName !== undefined) input.name = rowName;
  if (!enabled) input.enabled = false;
  return aidokuRow(input, [source]);
}

async function withLocalServer(run) {
  const previousLocation = globalThis.location;
  globalThis.location = { protocol: "http:", origin: "http://device.test", href: "http://device.test/" };
  try {
    return await run();
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
}

async function boot(rows, aidokuSpawn) {
  const store = new LibraryStore(memoryDatabase());
  for (const row of rows) await store.putExtension(row);
  return {
    store,
    set: await createProviders({
      store,
      localFirst: true,
      mihonBase: null,
      dalvikBase: null,
      aidokuSpawn,
    }),
  };
}

test("registry boot restores enabled Aidoku rows and skips disabled ones", async () => {
  await withLocalServer(async () => {
    const factory = workerFactory();
    const { set } = await boot(
      [
        rowFor("ar.aasq", { infoName: "3asq", rowName: "3asq (row)" }),
        rowFor("disabled.source", { infoName: "Disabled Source", enabled: false }),
      ],
      factory.spawn,
    );

    assert.equal(factory.workers.length, 1, "a disabled row must not spawn a worker");
    assert.equal(set.aidoku.size, 1);
    assert.equal(set.aidoku.has("ar.aasq"), true);
    assert.equal(set.aidoku.has("disabled.source"), false);

    const live = set.aidoku.get("ar.aasq");
    assert.ok(live !== undefined);
    assert.equal(live.provider.kind, "aidoku");
    assert.equal(live.runtime.packageId, "ar.aasq");
    assert.equal(providerFor(set.providers, "aidoku:ar.aasq"), live.provider);
    assert.deepEqual(await live.provider.sources(), [
      {
        id: "aidoku:ar.aasq",
        provider: "aidoku",
        name: "3asq",
        lang: "ar",
        baseUrl: "https://3asq.online",
        nsfw: false,
      },
    ]);
    assert.deepEqual(set.warnings, []);
    assert.equal(factory.workers[0].terminated, false);
  });
});

test("an Aidoku row that fails to load is a warning, never a failed boot", async () => {
  await withLocalServer(async () => {
    const failing = rowFor("broken.source", { infoName: "Broken Source", rowName: "Broken Source" });
    const unnamed = rowFor("unnamed.source", { infoName: "Unnamed Source" });
    delete unnamed.name;

    const factory = workerFactory(() => "failed:wasm trap at start");
    const { set } = await boot([failing, unnamed], factory.spawn);

    assert.equal(factory.workers.length, 2);
    assert.equal(factory.workers.every((worker) => worker.terminated), true);
    assert.equal(set.aidoku.size, 0);
    assert.equal(set.providers.some((provider) => provider.kind === "aidoku"), false);
    assert.deepEqual(set.warnings, [
      "Broken Source: wasm trap at start",
      "unnamed.source: wasm trap at start",
    ]);
    assert.equal(
      set.providers.some((provider) => provider.kind === "archive"),
      true,
      "the rest of the boot still builds its other providers",
    );
  });
});

test("an Aidoku row on a packaged build with no local server warns without spawning a worker", async () => {
  const previousLocation = globalThis.location;
  globalThis.location = {
    protocol: "capacitor:",
    origin: "capacitor://localhost",
    href: "capacitor://localhost/",
  };
  try {
    const factory = workerFactory();
    const { set } = await boot([rowFor("ar.aasq", { infoName: "3asq" })], factory.spawn);

    assert.equal(factory.workers.length, 0, "no worker is created without an Aidoku proxy");
    assert.equal(set.aidoku.size, 0);
    assert.equal(set.providers.some((provider) => provider.kind === "aidoku"), false);
    assert.deepEqual(set.warnings, [`3asq: ${AIDOKU_TRANSPORT_UNAVAILABLE}`]);
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});
