#!/usr/bin/env node
/**
 * Suwatte runner spike — run a real `.stt` through the app's own host and print the measurement.
 *
 *   node --experimental-strip-types --import ./tests/unit/register-ts.mjs \
 *        scripts/suwatte-runner-spike.mjs path/to/source.stt [query]
 *
 * TypeScript is run directly (strip-types) with the repo's resolver hook, because this imports the
 * host (`src/lib/hosts/runners/suwatte/host.ts`) — the same code the worker runs, not a copy of it.
 *
 * The fetch is Node's own, so this goes to the source's site directly. In the app the same call is
 * routed through `/api/repo`, which is what keeps cookies and origins in one place.
 */
import { readFileSync } from "node:fs";
import { loadRunner } from "../src/lib/hosts/runners/suwatte/host.ts";

const [sttPath, query = "naruto"] = process.argv.slice(2);
if (sttPath === undefined) {
  console.error("usage: node --experimental-strip-types --import ./tests/unit/register-ts.mjs scripts/suwatte-runner-spike.mjs <source.stt> [query]");
  process.exit(2);
}

const requests = [];
const runnerFetch = async (request) => {
  const started = process.hrtime.bigint();
  const response = await fetch(request.url, {
    method: request.method ?? "GET",
    headers: request.headers ?? {},
    ...(request.body === undefined ? {} : { body: request.body }),
    redirect: "follow",
  });
  const body = await response.text();
  requests.push({
    url: request.url,
    status: response.status,
    bytes: body.length,
    ms: Number(process.hrtime.bigint() - started) / 1e6,
  });
  return { status: response.status, headers: Object.fromEntries(response.headers), body };
};

const source = readFileSync(sttPath, "utf8");
const loadedAt = process.hrtime.bigint();
const runner = await loadRunner(source, { fetch: runnerFetch });
const loadMs = Number(process.hrtime.bigint() - loadedAt) / 1e6;

console.log(`bundle      ${source.length} B, host load ${loadMs.toFixed(1)} ms`);
console.log(`metadata    ${runner.metadata.id} "${runner.metadata.name}" v${runner.metadata.version}`);
console.log(`methods     ${runner.methods.length}: ${runner.methods.join(", ")}`);

const home = await runner.source.getHomePage();
console.log(`home        ${home.feeds.map((feed) => `${feed.id}=${feed.title}`).join(", ")}`);

const searchAt = process.hrtime.bigint();
const result = await runner.source.getSearchResults({ query }, 1);
const searchMs = Number(process.hrtime.bigint() - searchAt) / 1e6;
console.log(`search      "${query}" → ${result.items.length} items, isLastPage=${result.isLastPage}, ${searchMs.toFixed(0)} ms`);
for (const item of result.items.slice(0, 6)) {
  console.log(`            ${item.title}  [${item.id}]  ${item.coverImage ?? ""}`);
}
console.log(`requests    ${requests.length}`);
for (const request of requests) {
  console.log(`            ${request.status} ${request.bytes} B ${request.ms.toFixed(0)} ms ${request.url}`);
}
