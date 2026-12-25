/**
 * Character portrait download: the fallback ladder and the validation.
 *
 * Rules under test:
 * - a portrait is tried direct first, then through the app's own `/api/img` route with the
 *   image host's own origin as Referer, then the next candidate URL,
 * - a runtime with no local server never asks the proxy,
 * - bytes are validated by their magic numbers, not their declared content type: an HTML
 *   placeholder served as `image/png` is refused, an SVG is refused, an oversized image is refused,
 * - only http(s) public URLs are candidates, deduped and capped at four,
 * - nothing that came down is `null`, never an empty success.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ICON_MIME,
  fetchCharacterIcon,
  iconCandidates,
  iconProxyPath,
  isIconBlob,
  sanitizeIconUrl,
  sniffImageType,
} from "../../src/lib/characters/iconFetch.ts";
import { MAX_ICON_BYTES } from "../../src/lib/characters/model.ts";

const bytesOf = (...values) => new Uint8Array(values);
const textBytes = (text) => new TextEncoder().encode(text);

const PNG = bytesOf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0);
const JPEG = bytesOf(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0);
const GIF = textBytes("GIF89a\0\0\0\0");
const WEBP = textBytes("RIFF\0\0\0\0WEBP");
const AVIF = bytesOf(0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66);
const ICO = bytesOf(0, 0, 1, 0, 1, 0);

const blobOf = (bytes, type = "image/png") => new Blob([bytes], { type });

test("the picture format is read from the bytes: six raster/icon signatures, and nothing else", () => {
  assert.equal(sniffImageType(PNG), "png");
  assert.equal(sniffImageType(JPEG), "jpeg");
  assert.equal(sniffImageType(GIF), "gif");
  assert.equal(sniffImageType(WEBP), "webp");
  assert.equal(sniffImageType(AVIF), "avif");
  assert.equal(sniffImageType(ICO), "ico");

  assert.equal(sniffImageType(textBytes("<html><body>hotlink blocked</body></html>")), null);
  assert.equal(sniffImageType(textBytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null, "an SVG can carry script");
  assert.equal(sniffImageType(bytesOf()), null);
  assert.equal(sniffImageType(bytesOf(0x89, 0x50)), null, "a truncated signature is not a PNG");
  assert.equal(sniffImageType(textBytes("<!DOCTYPE html>")), null);
});

test("a usable portrait is non-empty, within the icon cap and really an image — the declared type proves nothing", async () => {
  assert.equal(await isIconBlob(blobOf(PNG)), "png");
  assert.equal(await isIconBlob(blobOf(JPEG, "image/jpeg")), "jpeg");
  assert.equal(await isIconBlob(blobOf(textBytes(""))), null, "empty is not an icon");
  assert.equal(
    await isIconBlob(blobOf(textBytes("<html>this is a hotlink placeholder</html>"), "image/png")),
    null,
    "200 image/png that is full of HTML is refused",
  );
  assert.equal(
    await isIconBlob(blobOf(textBytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), "image/svg+xml")),
    null,
    "an SVG is refused",
  );
  const big = new Uint8Array(MAX_ICON_BYTES + 1);
  big.set(PNG);
  assert.equal(await isIconBlob(blobOf(big)), null, "over the cap is refused");
  const atCap = new Uint8Array(MAX_ICON_BYTES);
  atCap.set(PNG);
  assert.equal(await isIconBlob(blobOf(atCap)), "png", "at the cap is fine");
});

test("only public http(s) portrait URLs are candidates: deduped, fragment dropped, capped at four", () => {
  assert.equal(sanitizeIconUrl("https://example.org/a.png#frag"), "https://example.org/a.png");
  assert.equal(sanitizeIconUrl("  http://example.org/a.jpg  "), "http://example.org/a.jpg");
  assert.equal(sanitizeIconUrl(""), null);
  assert.equal(sanitizeIconUrl(null), null);
  assert.equal(sanitizeIconUrl("/relative.png"), null);
  assert.equal(sanitizeIconUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeIconUrl("data:image/png;base64,AAAA"), null);
  assert.equal(sanitizeIconUrl("ftp://example.org/a.png"), null);
  assert.equal(sanitizeIconUrl("http://localhost/a.png"), null);
  assert.equal(sanitizeIconUrl("http://127.0.0.1:8470/a.png"), null);
  assert.equal(sanitizeIconUrl("http://10.0.0.5/a.png"), null);
  assert.equal(sanitizeIconUrl("http://192.168.1.20/a.png"), null);

  const list = iconCandidates([
    "https://example.org/a.png",
    "https://example.org/a.png#again",
    "javascript:alert(1)",
    "https://example.org/b.jpg",
    "https://example.org/c.gif",
    "https://example.org/d.webp",
    "https://example.org/e.avif",
  ]);
  assert.deepEqual(list, [
    "https://example.org/a.png",
    "https://example.org/b.jpg",
    "https://example.org/c.gif",
    "https://example.org/d.webp",
  ]);
});

test("a portrait that comes down direct is retyped to its sniffed MIME and carries its source", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return new Response(new Blob([PNG], { type: "application/octet-stream" }), { status: 200 });
  };
  const icon = await fetchCharacterIcon(["https://example.org/spider.png"], { direct: fetcher });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://example.org/spider.png");
  assert.equal(icon.via, "direct");
  assert.equal(icon.type, "png");
  assert.equal(icon.mime, "image/png");
  assert.equal(icon.sourceUrl, "https://example.org/spider.png");
  assert.equal(icon.blob.type, "image/png");
  assert.equal(icon.blob.size, PNG.length);
  assert.deepEqual(new Uint8Array(await icon.blob.arrayBuffer()), PNG);
});

test("a direct refusal (CORS, Tauri origin, network) falls through to the app's own /api/img route", async () => {
  const proxyCalls = [];
  const fetcher = async () => {
    throw new TypeError("Failed to fetch");
  };
  const proxy = async (url, init) => {
    proxyCalls.push({ url, init });
    return new Response(blobOf(JPEG, "image/jpeg"), { status: 200 });
  };
  const icon = await fetchCharacterIcon(["https://example.org/spider.jpg"], { direct: fetcher, proxy });
  assert.equal(proxyCalls.length, 1);
  assert.equal(proxyCalls[0].url, "https://example.org/spider.jpg");
  assert.equal(icon.via, "proxy");
  assert.equal(icon.type, "jpeg");
  assert.equal(icon.mime, ICON_MIME.jpeg);
  assert.equal(icon.sourceUrl, "https://example.org/spider.jpg");

  // The default proxy path: same-origin /api/img, the image host's own origin as Referer,
  // headers base64url-encoded the way the app's `imageSrc` sends them.
  const path = iconProxyPath("https://example.org/spider.jpg");
  assert.match(path, /^\/api\/img\?url=https%3A%2F%2Fexample\.org%2Fspider\.jpg&h=/);
  const headerParam = path.split("&h=")[1];
  assert.equal(
    atob(headerParam.replace(/-/g, "+").replace(/_/g, "/")),
    JSON.stringify({ Accept: "image/*", Referer: "https://example.org/" }),
  );
});

test("a hotlink placeholder answered 200 image/png is refused and the ladder reaches the proxy or the next URL", async () => {
  const tried = [];
  const direct = async (url) => {
    tried.push(url);
    if (url.endsWith(".png")) {
      return new Response(textBytes("<html>hotlinking not permitted</html>"), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }
    return new Response(blobOf(GIF), { status: 200 });
  };
  const proxy = async () => null;
  const icon = await fetchCharacterIcon(["https://example.org/placeholder.png", "https://example.org/real.gif"], { direct, proxy });
  assert.deepEqual(tried, ["https://example.org/placeholder.png", "https://example.org/real.gif"]);
  assert.equal(icon.sourceUrl, "https://example.org/real.gif");
  assert.equal(icon.type, "gif");
});

test("a proxy 403 or placeholder falls through to the next candidate, and each refusal costs the next step only", async () => {
  const log = [];
  const direct = async (url) => {
    log.push(`direct ${url}`);
    throw new TypeError("Failed to fetch");
  };
  const proxy = async (url) => {
    log.push(`proxy ${url}`);
    if (url.endsWith("one.png")) return new Response("forbidden", { status: 403 });
    if (url.endsWith("two.png")) return new Response(textBytes("<html>nope</html>"), { status: 200 });
    return new Response(blobOf(PNG), { status: 200 });
  };
  const icon = await fetchCharacterIcon(
    ["https://example.org/one.png", "https://example.org/two.png", "https://example.org/three.png"],
    { direct, proxy },
  );
  assert.deepEqual(log, [
    "direct https://example.org/one.png",
    "proxy https://example.org/one.png",
    "direct https://example.org/two.png",
    "proxy https://example.org/two.png",
    "direct https://example.org/three.png",
    "proxy https://example.org/three.png",
  ]);
  assert.equal(icon.sourceUrl, "https://example.org/three.png");
  assert.equal(icon.via, "proxy");
});

test("no candidate yielding a real picture is null — the caller keeps no icon and the initials fallback stands in", async () => {
  const direct = async () => new Response("missing", { status: 404 });
  const proxy = async () => null;
  assert.equal(await fetchCharacterIcon(["https://example.org/a.png", "https://example.org/b.png"], { direct, proxy }), null);
  assert.equal(await fetchCharacterIcon([], { direct, proxy }), null);
  assert.equal(
    await fetchCharacterIcon(["javascript:alert(1)", "http://127.0.0.1/a.png"], { direct, proxy }),
    null,
    "no request is made for a URL that is not a public http(s) link",
  );
});

test("in a runtime with no local server the proxy is skipped, not asked", async () => {
  const calls = [];
  const direct = async (url) => {
    calls.push(url);
    throw new TypeError("Failed to fetch");
  };
  // No fetchers.proxy is given: the default proxy is used, and in Node there is no
  // location/protocol so `hasLocalServer()` is false and it returns null without a request.
  const icon = await fetchCharacterIcon(["https://example.org/a.png"], { direct });
  assert.equal(icon, null);
  assert.deepEqual(calls, ["https://example.org/a.png"]);
});

test("a cancelled signal stops the ladder before any further request", async () => {
  const controller = new AbortController();
  const calls = [];
  const direct = async (url, init) => {
    calls.push(url);
    assert.equal(init.signal, controller.signal);
    controller.abort();
    throw new TypeError("Failed to fetch");
  };
  const proxy = async () => {
    calls.push("proxy");
    return new Response(blobOf(PNG), { status: 200 });
  };
  const icon = await fetchCharacterIcon(["https://example.org/a.png", "https://example.org/b.png"], { direct, proxy }, controller.signal);
  assert.equal(icon, null);
  assert.deepEqual(calls, ["https://example.org/a.png"]);

  const already = new AbortController();
  already.abort();
  let asked = 0;
  const icon2 = await fetchCharacterIcon(["https://example.org/a.png"], { direct: async () => { asked += 1; return new Response(blobOf(PNG), { status: 200 }); } }, already.signal);
  assert.equal(icon2, null);
  assert.equal(asked, 0);
});
