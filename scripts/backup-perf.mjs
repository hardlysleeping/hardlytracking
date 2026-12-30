// Run after npm run build with node --experimental-strip-types --import ./tests/unit/register-ts.mjs scripts/backup-perf.mjs.
// A disposable Chromium profile exercises the real worker, IndexedDB and reader.
// The Android bridge below simulates the folder grant and file contents only.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { writeTachibk } from "../src/lib/backup/mihon.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const titles = 2000;
const latest = `Series ${titles - 1}`;
const backup = await writeTachibk({
  sources: [{ name: "Sample", sourceId: "123" }], categories: [], stores: [], gzipped: true,
  mangas: Array.from({ length: titles }, (_, i) => {
    const chapters = Array.from({ length: 16 }, (_, j) => ({
      url: `/ch/${i}/${j}`, name: `Chapter ${j}`, read: j < 15, bookmark: false,
      lastPageRead: j === 15 ? 1 : 0, dateFetch: 1, dateUpload: 0, chapterNumber: j, sourceOrder: j,
    }));
    return {
      url: `/m/${i}`, source: "123", title: `Series ${i}`, status: 0, dateAdded: 1,
      favorite: true, genre: [], categories: [], tracking: [], chapters,
      history: chapters.map(({ url }, j) => ({ url, lastRead: 1700000000000 + i * 100 + j, readDuration: 0 })),
    };
  }),
});
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  try {
    if (!/^\/(assets\/[\w.-]+)?$/.test(path)) throw new Error();
    const bytes = await readFile("dist" + (path === "/" ? "/index.html" : path));
    res.setHeader("Content-Type", path.endsWith(".js") ? "application/javascript" : path.endsWith(".css") ? "text/css" : "text/html");
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage({ viewport: { width: 800, height: 1100 } });
  const failures = [];
  page.on("pageerror", error => failures.push(error.message));
  const nav = path => page.evaluate(path => location.hash = path, path);
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.locator("button.skip").click();
  await page.evaluate(({ data, latest }) => {
    const folder = { name: "Komikku", path: "content://sample/root" };
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 600;
    const png = canvas.toDataURL().split(",")[1];
    let saved = null;
    const bridge = {
      pick: async () => ({ folder: saved = folder }), saved: async () => ({ folder: saved }),
      latestBackup: async () => ({ path: "backup", name: "sample.tachibk" }),
      file: async ({ path }) => ({ base64: path === "backup" ? data : png }),
      scan: async () => ({ folder, series: [{
        title: latest, source: "Sample (EN)", path: "title",
        chapters: [{ name: "Chapter 15", path: "chapter", kind: "folder", pageCount: 2 }],
      }] }),
      chapter: async ({ path }) => {
        if (path !== "chapter") throw new Error("Wrong chapter");
        return { pages: [{ name: "1.png", path: "page1" }, { name: "2.png", path: "page2" }] };
      },
    };
    window.Capacitor = { getPlatform: () => "android", isNativePlatform: () => true, Plugins: { DownloadsFolder: bridge } };
  }, { data: Buffer.from(backup).toString("base64"), latest });
  await nav("/backup");
  const start = Date.now();
  await page.getByText("Choose Mihon or Komikku folder", { exact: true }).click();
  await page.getByText("Restore & link downloads", { exact: true }).click();
  await nav("/settings");
  await page.locator(".backup-status").getByText("Restore complete").waitFor({ timeout: 120000 });
  console.log("Folder restore and linking", Date.now() - start, "ms");
  await page.locator(".backup-status button").first().click();
  await page.getByText(/1 chapter linked from Komikku/).waitFor();
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.evaluate(() => {
    for (const key of ["get", "getAll", "openCursor", "getAllKeys", "count"]) {
      for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype]) {
        const old = proto[key];
        proto[key] = function (...args) { window.readCount++; return old.apply(this, args); };
      }
    }
  });
  for (let i = 0; i < 3; i++) {
    await nav("/settings");
    await page.locator("nav.doors").waitFor();
    await page.evaluate(() => window.readCount = 0);
    const t = Date.now();
    await nav("/history");
    await page.locator(".entry").first().waitFor();
    const reads = await page.evaluate(() => window.readCount);
    console.log("History", i, Date.now() - t, "ms", reads, "database requests");
    assert.equal(await page.locator(".entry").count(), 200);
    assert.match(await page.locator(".entry").first().innerText(), /Series 1999[\s\S]*Chapter 15[\s\S]*page 2/);
    if (i) assert.equal(reads, 0);
  }
  await page.context().setOffline(true);
  await page.locator(".entry .hit").first().click();
  if (await page.locator(".detail").count()) await page.getByText("Continue reading", { exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-page="1"] img')?.naturalWidth === 320, null, { timeout: 10000 });
  assert.deepEqual(failures, []);
  console.log("Linked chapter resumed offline on page 2");
} finally {
  await browser.close();
  server.close();
}
