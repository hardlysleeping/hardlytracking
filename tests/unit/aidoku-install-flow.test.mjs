/**
 * End-to-end Aidoku proof with no live network.
 *
 * The real validated `.aix` is stored as an extension row, restored through `createProviders`, and
 * searched through the resulting `aidoku` provider. The worker stand-in is wired directly to the
 * real `createAidokuCore`: linkedom parses the captured `?s=naruto` HTML, and the request stub
 * returns those exact fixture bytes. The remaining checks pin the install route and the screen's
 * handling of an Aidoku row, because `library.svelte.ts` is a Svelte-runes module that the Node
 * suite reads as source (the same style the portable and content-level tests use).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

import { memoryDatabase } from "../../src/lib/db/open.ts";
import { LibraryStore } from "../../src/lib/db/store.ts";
import { openLibraryProfile } from "../../src/api/profile.ts";
import { createProviders, providerFor } from "../../src/api/registry.ts";
import { createAidokuCore } from "../../src/lib/extensions/worker/aidoku-core.ts";
import {
  aidokuRow,
  downloadAidokuPackage,
  validateAidokuPackage,
} from "../../src/lib/extensions/aidoku-install.ts";
import { installRoute } from "../../src/lib/extensions/neutral.ts";

const fixture = (name) => fileURLToPath(new URL(`../fixtures/aidoku/${name}`, import.meta.url));
const aix = new Uint8Array(readFileSync(fixture("ar.aasq-v3.aix")));
const searchHtml = readFileSync(fixture("aasq-search.html"), "utf8");
const workerFixture = JSON.parse(readFileSync(fixture("worker-result.json"), "utf8")).worker;
const encoder = new TextEncoder();

async function withLocalServer(run) {
  const previousLocation = globalThis.location;
  const previousStorage = globalThis.localStorage;
  globalThis.location = { protocol: "http:", origin: "http://device.test", href: "http://device.test/" };
  globalThis.localStorage = {
    getItem: () => null,
    setItem() {},
    removeItem() {},
  };
  try {
    return await run();
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
}

function base64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The same stand-in the worker tests use: a message port over the real core. */
function spawnCore() {
  let handle = () => undefined;
  const requests = [];
  const core = createAidokuCore({
    post: (message) => queueMicrotask(() => handle({ data: message })),
    io: {
      parseHtml: (html) => parseHTML(html).document,
      request: (req, config) => {
        requests.push({ req, config });
        return {
          status: 200,
          url: "https://3asq.online/?s=naruto&post_type=wp-manga",
          body: encoder.encode(searchHtml),
        };
      },
    },
  });
  return {
    requests,
    worker: {
      postMessage: (message) => queueMicrotask(() => core.handle(message)),
      addEventListener: (_type, listener) => {
        handle = listener;
      },
      terminate: () => {
        handle = () => undefined;
      },
    },
  };
}

function sourceRow(pkg) {
  const kind = "aidoku";
  return aidokuRow(
    {
      info: pkg.info,
      wasm: pkg.wasm,
      name: "3asq (repo)",
      iconUrl: "https://repo.test/icon.png",
      repoUrl: "https://repo.test/index.min.json",
      versionName: "3.1",
      versionCode: 31,
    },
    [
      {
        id: `${kind}:${pkg.info.id}`,
        provider: kind,
        name: pkg.info.name,
        lang: pkg.info.languages[0],
        baseUrl: pkg.info.url,
        nsfw: pkg.info.contentRating >= 2,
      },
    ],
  );
}

test("an Aidoku row restores through the registry and searches the real wasm against fixture HTML", async () => {
  const core = spawnCore();
  await withLocalServer(async () => {
    const pkg = validateAidokuPackage(aix);
    const row = sourceRow(pkg);

    const store = new LibraryStore(memoryDatabase());
    await store.putExtension(row);

    const set = await createProviders({
      store,
      localFirst: true,
      mihonBase: null,
      dalvikBase: null,
      aidokuSpawn: () => core.worker,
    });

    assert.equal(set.aidoku.size, 1);
    assert.deepEqual(set.warnings, []);
    const provider = providerFor(set.providers, "aidoku:ar.aasq");
    assert.ok(provider);
    assert.equal(provider.kind, "aidoku");

    assert.deepEqual(await provider.sources(), [
      {
        id: "aidoku:ar.aasq",
        provider: "aidoku",
        name: "3asq",
        lang: "ar",
        baseUrl: "https://3asq.online",
        nsfw: false,
      },
    ]);

    const page = await provider.search("aidoku:ar.aasq", "naruto", 1);
    assert.equal(page.hasNext, false);
    assert.equal(page.items.length, 3);

    const expected = workerFixture.decoded.entries;
    assert.deepEqual(
      page.items.map((series) => ({ id: series.id, provider: series.provider, title: series.title })),
      expected.map((entry) => ({
        id: `aidoku:ar.aasq:${entry.key}`,
        provider: "aidoku",
        title: entry.title,
      })),
    );
    assert.deepEqual(
      page.items.map((series) => series.cover),
      expected.map((entry) => `/api/img?url=${encodeURIComponent(entry.cover)}`),
    );
    assert.equal(page.items[0].title, "Naruto – Digital Colored");
    assert.equal(page.items[2].id, "aidoku:ar.aasq:/manga/naruto/");
  });

  assert.equal(core.requests.length, 1, "no live network: the stand-in received the one search request");
  assert.equal(core.requests[0].req.url, "https://3asq.online/?s=naruto&post_type=wp-manga");
  assert.equal(core.requests[0].req.method, "GET");
  assert.equal(core.requests[0].config.proxyBase, "/api/aidoku");
});

test("downloadAidokuPackage and profile.installAidoku wire a repository entry into a stored row", async () => {
  const seen = [];
  const downloaded = await downloadAidokuPackage(
    { name: "3asq", apkUrl: "https://repo.test/ar.aasq-v3.aix" },
    async (url) => {
      seen.push(url);
      return new Response(aix, {
        status: 200,
        headers: { "content-length": String(aix.byteLength) },
      });
    },
  );
  assert.equal(downloaded.byteLength, 116_464);
  assert.deepEqual(seen, ["https://repo.test/ar.aasq-v3.aix"]);

  const core = spawnCore();
  await withLocalServer(async () => {
    const profile = await openLibraryProfile({
      database: memoryDatabase(),
      localFirst: true,
      mihonBase: null,
      dalvikBase: null,
      aidokuSpawn: () => core.worker,
    });
    const row = await profile.installAidoku({
      aix: downloaded,
      name: "3asq (repo)",
      iconUrl: "https://repo.test/icon.png",
      repoUrl: "https://repo.test/index.min.json",
      versionName: "3.1",
      versionCode: 31,
    });

    assert.equal(row.extensionId, "aidoku:ar.aasq");
    assert.equal(row.name, "3asq (repo)");
    assert.equal(row.iconUrl, "https://repo.test/icon.png");
    assert.equal(row.repoUrl, "https://repo.test/index.min.json");
    assert.equal(row.versionName, "3.1");
    assert.equal(row.versionCode, 31);
    assert.deepEqual(row.sources, [{ id: "ar.aasq", name: "3asq", lang: "ar" }]);
    assert.equal((await profile.store.getExtension("aidoku:ar.aasq"))?.aidoku?.wasm.byteLength, 247_120);
    const provider = profile.providers.find((candidate) => candidate.kind === "aidoku");
    assert.ok(provider);
    assert.deepEqual(await provider.sources(), [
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
});

test("the install branch routes Aidoku before the Dalvik host and APK download", async () => {
  const library = readFileSync(new URL("../../src/state/library.svelte.ts", import.meta.url), "utf8");
  const start = library.indexOf("async installEntry(");
  assert.ok(start >= 0);
  const guard = library.indexOf(
    "levelRefusal(settings.contentLevel, levelOfWarning(entry.contentWarning), settings.adultDeclared)",
    start,
  );
  const branch = library.indexOf(
    'if (entry.ecosystem === "aidoku") return this.installAidokuEntry(entry, repoUrl);',
    start,
  );
  const host = library.indexOf("await this.ensureExtensionHost()", start);
  const apk = library.indexOf("await downloadApk(entry)", start);
  assert.ok(guard >= 0, "content refusal runs first");
  assert.ok(branch > guard, "the Aidoku branch sits after the refusal guard");
  assert.ok(branch < host, "Aidoku installs without starting the Dalvik host");
  assert.ok(branch < apk, "Aidoku installs without downloading an APK");
  assert.equal(installRoute({ ecosystem: "aidoku" }).host, "aidoku-wasm");

  const installAidoku = library.indexOf("async installAidokuEntry(");
  assert.ok(installAidoku >= 0);
  const end = library.indexOf("\n  }", installAidoku);
  const body = library.slice(installAidoku, end);
  assert.match(body, /if \(this\.profile === null\) throw new Error\(this\.notOpenMessage\)/);
  assert.match(body, /const profile = this\.profile;/);
  const transport = body.indexOf("requireAidokuTransport();");
  const download = body.indexOf("const aix = await downloadAidokuPackage(entry);");
  assert.ok(transport >= 0, "the packaged-build transport check is present");
  assert.ok(transport < download, "the transport check runs before downloading the package");
  assert.match(body, /const aix = await downloadAidokuPackage\(entry\);/);
  assert.match(body, /if \(this\.profile !== profile\) throw new Error\("The library changed before the extension could be installed\."\)/);
  assert.match(body, /profile\.installAidoku\(\{/);
  assert.match(body, /aix,/);
  assert.match(body, /name: entry\.name,/);
  assert.match(body, /entry\.iconUrl === undefined \? \{\} : \{ iconUrl: entry\.iconUrl \}/);
  assert.match(body, /repoUrl === "" \? \{\} : \{ repoUrl \}/);
  assert.match(body, /versionName: entry\.version,/);
  assert.match(body, /versionCode: entry\.versionCode,/);
  assert.match(body, /this\.extensions = await profile\.listExtensions\(\);/);
  assert.match(body, /await this\.loadSources\(\);/);
  assert.match(body, /return installed;/);

  const view = readFileSync(new URL("../../src/views/Extensions.svelte", import.meta.url), "utf8");
  assert.match(view, /\{@const route = installRoute\(entry\)\}/);
  assert.match(
    view,
    /\{#if library\.htServer !== null && route\.host !== "aidoku-wasm"\}/,
    "an Aidoku .aix is never sent through the PC APK install path",
  );
});
