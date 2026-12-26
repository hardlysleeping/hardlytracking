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
function proxyServer(upstreamBase, options = {}) {
  const fetchImpl = publicFetch(TEST_ORIGIN, upstreamBase);
  return createServer((req, res) => serveAidoku(req, res, { fetchImpl, ...options }));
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

test('POST forwards body and allow-listed headers, dropping everything else', async () => {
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
    assert.equal(seen.headers.referer, 'https://example.com/');
    assert.equal(seen.headers.origin, 'https://example.com');
    assert.equal(seen.headers['accept-language'], 'en-US');
    assert.equal(seen.headers.cookie, 'session=abc');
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
        AIDOKU_TEST_ORIGIN: TEST_ORIGIN,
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

    const target = TEST_ORIGIN + '/prod?x=1';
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
