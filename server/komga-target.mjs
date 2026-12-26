/**
 * Where a `/api/komga/…` request should go.
 *
 * The browser build cannot talk to Komga: Komga sends no `Access-Control-Allow-Origin`, so a page
 * served from anywhere else is refused before credentials are even considered. The packaged builds
 * do not have the problem (Capacitor's HTTP and the desktop shell bypass CORS), which is why the
 * route exists only for the page and why the page is the only client that asks for it.
 *
 * The address travels in the path — `/api/komga/<base64url of the origin>/api/v1/…` — rather than in
 * a header, because covers and page images are fetched as URLs and a `<img>` cannot send a header.
 *
 * The rule that keeps this from being an open proxy: **only a server on the user's own network.**
 * This route's entire purpose is "the Komga you run", and a public Komga does not need it — the
 * packaged app talks to those directly.
 */

import { isIP } from "node:net";

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i;

/** The IPv4 address embedded in an IPv4-mapped IPv6 host, or null for anything else. */
export function mappedIPv4(host) {
  if (isIP(host) !== 6) return null;
  let plain = host.split("%")[0].toLowerCase();
  // A dotted tail is legal in a raw hostname (`::ffff:127.0.0.1`); turn it into two hex groups.
  const cut = plain.lastIndexOf(":");
  const tail = plain.slice(cut + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".").map(Number);
    if (octets.length !== 4 || octets.some(o => !Number.isInteger(o) || o < 0 || o > 255)) return null;
    plain = `${plain.slice(0, cut + 1)}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  let parts;
  if (plain.includes("::")) {
    const [head, after] = plain.split("::");
    const left = head ? head.split(":") : [];
    const right = after ? after.split(":") : [];
    const missing = 8 - left.length - right.length;
    if (missing < 0) return null;
    parts = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    parts = plain.split(":");
  }
  if (parts.length !== 8) return null;
  const groups = parts.map(part => parseInt(part, 16));
  if (groups.some(n => !Number.isFinite(n) || n < 0 || n > 0xffff)) return null;
  if (groups.slice(0, 5).some(n => n !== 0) || groups[5] !== 0xffff) return null;
  return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
}

/** `::` in any spelling (`::`, `::0`, `0:0:0:0:0:0:0:0`), optionally zoned. */
function unspecifiedIPv6(host) {
  const plain = host.split("%")[0];
  return isIP(plain) === 6 && /^[0:]+$/.test(plain);
}

/** Loopback, RFC1918, link-local, CGNAT (tailnet) — and `.local`, which is mDNS on your own LAN. */
export function privateHost(hostname) {
  const host = String(hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "::1" || host === "0.0.0.0" || unspecifiedIPv6(host)) return true;
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")) return true;
  if (/^(fc|fd|fe80)/i.test(host)) return true;
  const mapped = mappedIPv4(host);
  if (mapped !== null) return privateHost(mapped);
  return PRIVATE_HOST.test(host);
}

/**
 * `/api/komga/<encoded base>/<path>?<search>` -> the URL to fetch, or a refusal.
 *
 * Returns `{ status, error }` rather than throwing: every failure here is a client mistake or a
 * refused address, and the route turns both into plain text.
 */
export function komgaTarget(pathname, search = "") {
  const rest = String(pathname).replace(/^\/api\/komga\/?/, "");
  const slash = rest.indexOf("/");
  const encoded = slash === -1 ? rest : rest.slice(0, slash);
  const tail = slash === -1 ? "/" : rest.slice(slash);
  if (encoded === "") return { status: 400, error: "missing Komga address" };

  let base;
  try {
    base = Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return { status: 400, error: "unreadable Komga address" };
  }

  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    return { status: 400, error: "bad Komga address" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { status: 400, error: "only http(s)" };
  }
  if (!privateHost(parsed.hostname)) {
    return { status: 403, error: "only a Komga on your own network is proxied — the installed apps talk to the others directly" };
  }
  // The path is appended to the base, never resolved against it: `new URL(tail, parsed)` would let
  // `//evil.example/x` replace the host, which is the whole request going somewhere else. The base's
  // own path *is* kept — a Komga behind a reverse proxy at `https://host/komga` is ordinary, and
  // dropping the path sent every request to the host root, which answers 404.
  const basePath = parsed.pathname.replace(/\/+$/, "");
  return { url: `${parsed.origin}${basePath}${tail}${search}` };
}

/** The inverse, for the client and for tests: an absolute Komga URL -> the path this route serves. */
export function komgaProxyPath(baseUrl, path = "/") {
  const encoded = Buffer.from(String(baseUrl), "utf8").toString("base64url");
  return `/api/komga/${encoded}${path.startsWith("/") ? path : `/${path}`}`;
}
