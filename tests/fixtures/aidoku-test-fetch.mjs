/**
 * Test-only fetch adapter for the Aidoku proxy tests.
 *
 * `serveAidoku` keeps the privateHost guard strict and has no guard-disabling switch.
 * The adapter maps one public-looking test origin onto the local upstream HTTP server
 * so tests can exercise real responses through the production code path. It can be
 * imported for an in-process `fetchImpl` seam or loaded with `node --import` to wrap
 * the spawned production server's global fetch.
 */
export function publicFetch(testOrigin, upstream, realFetch = globalThis.fetch) {
  const origins = Array.isArray(testOrigin) ? testOrigin : [testOrigin];
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(url);
    if (!origins.includes(parsed.origin)) return realFetch(input, init);
    const response = await realFetch(upstream + parsed.pathname + parsed.search, init);
    const landed = new URL(response.url);
    return {
      status: response.status,
      headers: response.headers,
      body: response.body,
      url: parsed.origin + landed.pathname + landed.search,
    };
  };
}

if (process.env.AIDOKU_TEST_UPSTREAM && process.env.AIDOKU_TEST_ORIGIN) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = publicFetch(process.env.AIDOKU_TEST_ORIGIN, process.env.AIDOKU_TEST_UPSTREAM, realFetch);
}
