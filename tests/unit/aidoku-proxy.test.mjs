import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AIDOKU_REQUEST_MAX_BYTES,
  AIDOKU_RESPONSE_MAX_BYTES,
  AIDOKU_DEADLINE_MS,
  aidokuTarget,
  serveAidoku,
} from '../../server/aidoku-proxy.mjs';
import { publicFetch } from '../fixtures/aidoku-test-fetch.mjs';

// The guard stays strict (no loopback/private targets). Tests pass a public-looking origin
// and the test-only fetch adapter maps it to the local upstream server, so every request
// still goes through the real HTTP server and the real production code path.
const TEST_ORIGIN = 'https://example.test';
const TEST_IP_ORIGIN = 'http://93.184.216.34';
const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];
const envelope = value => Buffer.from(JSON.stringify(value)).toString('base64');
const route = upstreamUrl => '/api/aidoku?url=' + encodeURIComponent(upstreamUrl);

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}
async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
function proxyServer(upstreamBase, options = {}, origins = TEST_ORIGIN) {
  const fetchImpl = publicFetch(origins, upstreamBase);
  return createServer((req, res) => serveAidoku(req, res, { fetchImpl, lookup: PUBLIC_LOOKUP, ...options }));
}

test('aidokuTarget validates scheme, host and method', () => {
  assert.equal(AIDOKU_REQUEST_MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(AIDOKU_RESPONSE_MAX_BYTES, 32 * 1024 * 1024);
  assert.equal(AIDOKU_DEADLINE_MS, 30_000);

  assert.deepEqual(aidokuTarget('https://example.com/search?q=naruto'), {
    url: 'https://example.com/search?q=naruto',
    method: 'GET',
  });
  assert.deepEqual(aidokuTarget('http://example.com/api', 'POST'), {
    url: 'http://example.com/api',
    method: 'POST',
  });
  assert.deepEqual(aidokuTarget('https://example.test/search?q=naruto'), {
    url: 'https://example.test/search?q=naruto',
    method: 'GET',
  });

  for (const bad of [null, '', 'not a url', '/relative/path', 'ftp://example.com/file', 'javascript:alert(1)']) {
    assert.equal(aidokuTarget(bad).status, 400, String(bad));
  }
  for (const host of [
    'http://127.0.0.1/x',
    'http://localhost/x',
    'http://192.168.1.5/',
    'http://10.0.0.2/',
    'http://172.16.0.1/',
    'http://[::1]/',
    'http://[::]/x',
    'http://[0:0:0:0:0:0:0:0]/x',
    'http://reader.local/',
    'http://169.254.169.254/',
    'http://[::ffff:7f00:1]:1234/x',
    'http://[::ffff:127.0.0.1]/x',
    'http://[::ffff:10.0.0.1]/',
    'http://[::ffff:c0a8:101]/',
  ]) {
    assert.equal(aidokuTarget(host).status, 403, host);
  }
  assert.equal(aidokuTarget('https://example.com/', 'PUT').status, 405);
  assert.equal(aidokuTarget('https://example.com/', 'DELETE').status, 405);
});

test('GET forwards the target and returns status, body, content type and final URL', async () => {
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push({ url: req.url, method: req.method, headers: req.headers });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body>search results</body></html>');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const target = TEST_ORIGIN + '/search?q=naruto&page=1';
    const response = await fetch(origin + route(target), {
      headers: { accept: 'text/html', 'user-agent': 'AidokuTest/1.0' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('content-length'), String('<html><body>search results</body></html>'.length));
    assert.equal(decodeURIComponent(response.headers.get('x-aidoku-final-url')), target);
    assert.equal(await response.text(), '<html><body>search results</body></html>');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/search?q=naruto&page=1');
    assert.equal(seen[0].method, 'GET');
    assert.equal(seen[0].headers['user-agent'], 'AidokuTest/1.0');
    assert.equal(seen[0].headers.accept, 'text/html');
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('missing user agent upstream gets a default upstream UA', async () => {
  let seenUa = null;
  const upstream = createServer((req, res) => {
    seenUa = req.headers['user-agent'];
    res.setHeader('content-type', 'text/plain');
    res.end('ok');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    // fetch always sends its own user-agent, so pass an empty value which the proxy treats
    // as missing (empty header values are not forwarded).
    const response = await fetch(origin + route(TEST_ORIGIN + '/ua'), { headers: { 'user-agent': '' } });
    assert.equal(response.status, 200);
    assert.ok(seenUa && seenUa !== 'node', `default UA was ${seenUa}`);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('POST forwards the body without exposing app cookies, origin or referrer to the source', async () => {
  let seen = null;
  const upstream = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen = { method: req.method, headers: req.headers, body };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route(TEST_ORIGIN + '/api'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        referer: 'https://example.com/',
        origin: 'https://example.com',
        'accept-language': 'en-US',
        cookie: 'session=abc',
        authorization: 'Bearer secret',
        'x-hardlytracking-token': 'app-token',
        'x-custom': 'dropped',
      },
      body: '{"query":"naruto"}',
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '{"ok":true}');
    assert.equal(seen.method, 'POST');
    assert.equal(seen.body, '{"query":"naruto"}');
    assert.equal(seen.headers['content-type'], 'application/json');
    assert.equal(seen.headers.accept, 'application/json');
    assert.equal(seen.headers.referer, undefined);
    assert.equal(seen.headers.origin, undefined);
    assert.equal(seen.headers['accept-language'], 'en-US');
    assert.equal(seen.headers.cookie, undefined);
    assert.equal(seen.headers.authorization, undefined);
    assert.equal(seen.headers['x-hardlytracking-token'], undefined);
    assert.equal(seen.headers['x-custom'], undefined);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('bad targets, bad methods and private hosts are refused with the documented statuses', async () => {
  const proxy = createServer(serveAidoku);
  const origin = await listen(proxy);
  try {
    assert.equal((await fetch(origin + '/api/aidoku')).status, 400);
    assert.equal((await fetch(origin + '/api/aidoku?url=not-a-url')).status, 400);
    assert.equal((await fetch(origin + route('ftp://example.com/x'))).status, 400);
    assert.equal((await fetch(origin + route('http://127.0.0.1:1/x'))).status, 403);
    assert.equal((await fetch(origin + route('http://localhost/x'))).status, 403);
    assert.equal((await fetch(origin + route('http://192.168.1.5/'))).status, 403);
    assert.equal((await fetch(origin + route('http://[::ffff:7f00:1]:1/x'))).status, 403);
    assert.equal((await fetch(origin + route('http://[::ffff:127.0.0.1]/x'))).status, 403);
    assert.equal((await fetch(origin + route('http://[::]/x'))).status, 403);
    assert.equal((await fetch(origin + route('http://[0:0:0:0:0:0:0:0]/x'))).status, 403);
    assert.equal((await fetch(origin + route('https://example.com/'), { method: 'PUT', body: 'x' })).status, 405);
  } finally {
    await close(proxy);
  }
});

test('a slow upstream ends in 504 using an injected deadline', async () => {
  const upstream = createServer(() => {
    // Never answer; the socket stays open until the proxy aborts it.
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base, { deadlineMs: 150 });
  const origin = await listen(proxy);
  try {
    const started = Date.now();
    const response = await fetch(origin + route(TEST_ORIGIN + '/slow'));
    assert.equal(response.status, 504);
    assert.ok(Date.now() - started < 5000);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('an oversized response is refused with 413', async () => {
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(Buffer.alloc(AIDOKU_RESPONSE_MAX_BYTES + 1));
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route(TEST_ORIGIN + '/big'));
    assert.equal(response.status, 413);
    await response.arrayBuffer();
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('an oversized request body is refused with 413', async () => {
  let called = false;
  const upstream = createServer((req, res) => {
    called = true;
    res.end('too late');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route(TEST_ORIGIN + '/upload'), {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(AIDOKU_REQUEST_MAX_BYTES + 1),
    });
    assert.equal(response.status, 413);
    await response.text();
    assert.equal(called, false);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('redirects are followed and the final URL is reported', async () => {
  const upstream = createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { location: '/final?a=1' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('landed');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route(TEST_ORIGIN + '/start'));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'landed');
    assert.equal(decodeURIComponent(response.headers.get('x-aidoku-final-url')), TEST_ORIGIN + '/final?a=1');
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('a redirect to a private host is refused with 403 and the private target is never fetched', async () => {
  const hits = [];
  let port = '';
  const upstream = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/jump-loopback') {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/secret` });
      res.end();
      return;
    }
    if (req.url === '/jump-mapped') {
      res.writeHead(302, { location: `http://[::ffff:7f00:1]:${port}/secret-mapped` });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('should not be reached');
  });
  const base = await listen(upstream);
  port = new URL(base).port;
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const loopback = await fetch(origin + route(TEST_ORIGIN + '/jump-loopback'));
    assert.equal(loopback.status, 403);
    await loopback.text();
    const mapped = await fetch(origin + route(TEST_ORIGIN + '/jump-mapped'));
    assert.equal(mapped.status, 403);
    await mapped.text();
    assert.deepEqual(hits, ['/jump-loopback', '/jump-mapped']);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('redirects within the cap are followed and a longer chain is refused with 502', async () => {
  const hits = [];
  const upstream = createServer((req, res) => {
    hits.push(req.url);
    const shallow = /^\/hop\/(\d+)$/.exec(req.url);
    if (shallow) {
      const step = Number(shallow[1]);
      if (step < 5) {
        res.writeHead(302, { location: `/hop/${step + 1}` });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('five redirects');
      return;
    }
    const deep = /^\/deep\/(\d+)$/.exec(req.url);
    if (deep) {
      const step = Number(deep[1]);
      res.writeHead(302, { location: `/deep/${step + 1}` });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('deep end');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const withinCap = await fetch(origin + route(TEST_ORIGIN + '/hop/0'));
    assert.equal(withinCap.status, 200);
    assert.equal(await withinCap.text(), 'five redirects');
    assert.equal(decodeURIComponent(withinCap.headers.get('x-aidoku-final-url')), TEST_ORIGIN + '/hop/5');

    hits.length = 0;
    const tooLong = await fetch(origin + route(TEST_ORIGIN + '/deep/0'));
    assert.equal(tooLong.status, 502);
    await tooLong.text();
    // /deep/0..5 were fetched; /deep/6 was never requested because the sixth redirect was refused.
    assert.deepEqual(hits, ['/deep/0', '/deep/1', '/deep/2', '/deep/3', '/deep/4', '/deep/5']);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('hostnames resolving to private addresses are refused with 403 and never fetched', async () => {
  const hits = [];
  const upstream = createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('secret');
  });
  const base = await listen(upstream);
  const fetchImpl = publicFetch(TEST_ORIGIN, base);
  try {
    for (const address of ['127.0.0.1', '::ffff:10.0.0.1', '::', '0:0:0:0:0:0:0:0']) {
      const proxy = createServer((req, res) =>
        serveAidoku(req, res, { fetchImpl, lookup: async () => [{ address, family: address.includes('.') ? 4 : 6 }] }),
      );
      const origin = await listen(proxy);
      try {
        const response = await fetch(origin + route(TEST_ORIGIN + '/resolves-private'));
        assert.equal(response.status, 403, address);
        await response.text();
      } finally {
        await close(proxy);
      }
    }
    assert.deepEqual(hits, []);
  } finally {
    await close(upstream);
  }
});

test('the IPv6 unspecified literal is refused with 403 and never fetched', async () => {
  const hits = [];
  const upstream = createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('secret');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    for (const target of ['http://[::]/secret', 'http://[0:0:0:0:0:0:0:0]/secret']) {
      const response = await fetch(origin + route(target));
      assert.equal(response.status, 403, target);
      await response.text();
    }
    assert.deepEqual(hits, []);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('a redirect to a hostname resolving private is refused with 403 and never fetched', async () => {
  const hits = [];
  const upstream = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/jump-hostname') {
      res.writeHead(302, { location: 'https://private-hop.test/secret' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('should not be reached');
  });
  const base = await listen(upstream);
  const publicForLocal = publicFetch(TEST_ORIGIN, base);
  const requested = [];
  const fetchImpl = async (url, init) => {
    requested.push(String(url));
    if (!String(url).startsWith(TEST_ORIGIN)) throw new Error('private hop was fetched');
    return publicForLocal(url, init);
  };
  const lookup = async host =>
    host === 'private-hop.test'
      ? [{ address: '127.0.0.1', family: 4 }]
      : [{ address: '93.184.216.34', family: 4 }];
  const proxy = createServer((req, res) => serveAidoku(req, res, { fetchImpl, lookup }));
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route(TEST_ORIGIN + '/jump-hostname'));
    assert.equal(response.status, 403);
    await response.text();
    assert.deepEqual(hits, ['/jump-hostname']);
    assert.deepEqual(requested, [TEST_ORIGIN + '/jump-hostname']);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('a DNS lookup failure is reported as 502 without fetching', async () => {
  let fetched = false;
  const proxy = createServer((req, res) =>
    serveAidoku(req, res, {
      fetchImpl: async () => {
        fetched = true;
        throw new Error('should not fetch');
      },
      lookup: async () => {
        const error = new Error('getaddrinfo ENOTFOUND nxdomain.test');
        error.code = 'ENOTFOUND';
        throw error;
      },
    }),
  );
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route('https://nxdomain.test/x'));
    assert.equal(response.status, 502);
    await response.text();
    assert.equal(fetched, false);
  } finally {
    await close(proxy);
  }
});

test('public IP-literal targets skip DNS lookup', async () => {
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('literal ok');
  });
  const base = await listen(upstream);
  const proxy = createServer((req, res) =>
    serveAidoku(req, res, {
      fetchImpl: publicFetch(TEST_IP_ORIGIN, base),
      lookup: async () => {
        throw new Error('lookup should not run for an IP literal');
      },
    }),
  );
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route(TEST_IP_ORIGIN + '/literal'));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'literal ok');
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('cookies are kept on same-origin redirects and stripped across origins', async () => {
  const OTHER_ORIGIN = 'https://other.test';
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie });
    if (req.url === '/same-start') {
      res.writeHead(302, { location: '/same-final' });
      res.end();
      return;
    }
    if (req.url === '/cross-start') {
      res.writeHead(302, { location: OTHER_ORIGIN + '/cross-final' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base, {}, [TEST_ORIGIN, OTHER_ORIGIN]);
  const origin = await listen(proxy);
  try {
    const same = await fetch(origin + route(TEST_ORIGIN + '/same-start'), { headers: { 'x-aidoku-headers': envelope({ Cookie: 'session=abc' }) } });
    assert.equal(same.status, 200);
    await same.text();
    const cross = await fetch(origin + route(TEST_ORIGIN + '/cross-start'), { headers: { 'x-aidoku-headers': envelope({ Cookie: 'session=abc' }) } });
    assert.equal(cross.status, 200);
    assert.equal(await cross.text(), 'ok');
    assert.equal(decodeURIComponent(cross.headers.get('x-aidoku-final-url')), OTHER_ORIGIN + '/cross-final');
    const sameFinal = seen.find(row => row.url === '/same-final');
    const crossFinal = seen.find(row => row.url === '/cross-final');
    assert.equal(sameFinal.cookie, 'session=abc');
    assert.equal(crossFinal.cookie, undefined);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('a fetch error is reported as 502', async () => {
  // Reserve a port, close the listener, then ask the proxy to fetch it: connection refused.
  const reserve = createServer();
  const base = await listen(reserve);
  await close(reserve);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route(TEST_ORIGIN + '/unreachable'));
    assert.equal(response.status, 502);
    await response.text();
  } finally {
    await close(proxy);
  }
});

test('the source header envelope overrides browser headers and drops disallowed names', async () => {
  let seen = null;
  const upstream = createServer((req, res) => {
    seen = req.headers;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  const base = await listen(upstream);
  const proxy = proxyServer(base);
  const origin = await listen(proxy);
  try {
    const response = await fetch(origin + route(TEST_ORIGIN + '/headers'), {
      headers: {
        accept: 'browser-accept',
        'user-agent': 'BrowserUA/1',
        'accept-encoding': 'gzip, br',
        'x-aidoku-headers': envelope({
          Accept: 'source-accept',
          'User-Agent': 'SourceUA/2',
          Referer: 'https://example.test/from',
          Origin: TEST_ORIGIN,
          Cookie: 'session=source',
          Authorization: 'Bearer secret',
          'X-Custom': 'dropped',
          'Accept-Encoding': 'gzip',
        }),
      },
    });
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(seen.accept, 'source-accept');
    assert.equal(seen['user-agent'], 'SourceUA/2');
    assert.equal(seen.referer, 'https://example.test/from');
    assert.equal(seen.origin, TEST_ORIGIN);
    assert.equal(seen.cookie, 'session=source');
    assert.equal(seen.authorization, undefined);
    assert.equal(seen['x-custom'], undefined);
    assert.equal(seen['x-aidoku-headers'], undefined, 'the envelope itself never goes upstream');
    assert.equal(seen['accept-encoding'], 'identity');

    // Without a source UA, a browser UA still reaches upstream.
    await fetch(origin + route(TEST_ORIGIN + '/browser-ua'), {
      headers: { 'user-agent': 'BrowserUA/3' },
    });
    assert.equal(seen['user-agent'], 'BrowserUA/3');

    // A malformed envelope is refused before any upstream fetch.
    const before = seen;
    const bad = await fetch(origin + route(TEST_ORIGIN + '/bad-envelope'), {
      headers: { 'x-aidoku-headers': 'not base64 json' },
    });
    assert.equal(bad.status, 400);
    assert.equal(await bad.text(), JSON.stringify({ error: 'bad header envelope' }));
    assert.equal(seen, before);
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('a stalled DNS lookup for the initial target is aborted by the deadline into 504', async () => {
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('unreachable');
  });
  const base = await listen(upstream);
  const proxy = createServer((req, res) =>
    serveAidoku(req, res, {
      fetchImpl: publicFetch(TEST_ORIGIN, base),
      lookup: () => new Promise(() => {}),
      deadlineMs: 120,
    }),
  );
  const origin = await listen(proxy);
  try {
    const started = Date.now();
    const response = await fetch(origin + route(TEST_ORIGIN + '/stalled'));
    assert.equal(response.status, 504);
    assert.equal(await response.text(), JSON.stringify({ error: 'upstream timed out' }));
    assert.ok(Date.now() - started < 2000, 'the lookup race ends with the proxy deadline');
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('a stalled DNS lookup on a redirect hop is aborted by the deadline into 504', async () => {
  const OTHER_ORIGIN = 'https://other.test';
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(302, { location: OTHER_ORIGIN + '/hop' });
    res.end();
  });
  const base = await listen(upstream);
  const lookup = host =>
    host === 'example.test'
      ? Promise.resolve([{ address: '93.184.216.34', family: 4 }])
      : new Promise(() => {});
  const proxy = createServer((req, res) =>
    serveAidoku(req, res, {
      fetchImpl: publicFetch([TEST_ORIGIN, OTHER_ORIGIN], base),
      lookup,
      deadlineMs: 120,
    }),
  );
  const origin = await listen(proxy);
  try {
    const started = Date.now();
    const response = await fetch(origin + route(TEST_ORIGIN + '/start'));
    assert.equal(response.status, 504);
    assert.equal(await response.text(), JSON.stringify({ error: 'upstream timed out' }));
    assert.ok(Date.now() - started < 2000, 'a slow redirect hop lookup ends with the proxy deadline');
    assert.deepEqual(seen, ['/start'], 'the stalled host was never fetched');
  } finally {
    await close(proxy);
    await close(upstream);
  }
});

test('production proxy serves /api/aidoku behind the token guard and exposes the final-url header', async () => {
  const reserved = createServer();
  const proxyBase = await listen(reserved);
  const proxyPort = new URL(proxyBase).port;
  await close(reserved);
  const state = await mkdtemp(join(tmpdir(), 'ht-aidoku-test-'));
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('production ok');
  });
  const upstreamBase = await listen(upstream);
  const upstreamPort = new URL(upstreamBase).port;
  const child = spawn(
    process.execPath,
    ['--import', new URL('../fixtures/aidoku-test-fetch.mjs', import.meta.url).href, 'server/proxy.mjs'],
    {
      cwd: new URL('../..', import.meta.url),
      env: {
        ...process.env,
        PORT: proxyPort,
        HOST: '127.0.0.1',
        HARDLYTRACKING_TOKEN: 'aidoku-test-token',
        HT_STATE_DIR: state,
        AIDOKU_TEST_ORIGIN: TEST_IP_ORIGIN,
        AIDOKU_TEST_UPSTREAM: upstreamBase,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        child.stdout.on('data', chunk => {
          if (String(chunk).includes('HardlyTracking on')) resolve();
        });
        child.once('error', reject);
        child.once('exit', code => reject(Error('proxy exited ' + code)));
      }),
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(Error('proxy startup timeout')), 5000);
        timer.unref();
      }),
    ]);

    const target = TEST_IP_ORIGIN + '/prod?x=1';
    const unauthorised = await fetch(proxyBase + route(target));
    assert.equal(unauthorised.status, 401);

    const authorised = await fetch(proxyBase + route(target) + '&token=aidoku-test-token');
    assert.equal(authorised.status, 200);
    assert.equal(await authorised.text(), 'production ok');
    assert.equal(decodeURIComponent(authorised.headers.get('x-aidoku-final-url')), target);
    assert.match(authorised.headers.get('access-control-expose-headers') ?? '', /x-aidoku-final-url/i);

    // The running production server still refuses both loopback spellings even with a token.
    const privateTarget = 'http://127.0.0.1:' + upstreamPort + '/x';
    assert.equal((await fetch(proxyBase + route(privateTarget) + '&token=aidoku-test-token')).status, 403);
    const mappedTarget = 'http://[::ffff:7f00:1]:' + upstreamPort + '/x';
    assert.equal((await fetch(proxyBase + route(mappedTarget) + '&token=aidoku-test-token')).status, 403);
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit');
    await close(upstream);
    await rm(state, { recursive: true, force: true });
  }
});
