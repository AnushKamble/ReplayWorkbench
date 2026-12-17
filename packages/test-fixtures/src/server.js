import http from 'node:http';
import { URL } from 'node:url';

/**
 * Creates a deterministic local synthetic fixture HTTP server.
 * Mode 'v1' simulates a defective API (e.g. 500 on /orders, bug in /users).
 * Mode 'v2' simulates a fixed API (200 with corrected JSON).
 */
export function createFixtureServer({ mode = 'v1' } = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks);
    let parsedBody = null;
    if (rawBody.length > 0) {
      try {
        parsedBody = JSON.parse(rawBody.toString('utf8'));
      } catch {
        parsedBody = rawBody.toString('utf8');
      }
    }

    if (pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, fixture: mode, synthetic: true }));
      return;
    }

    if (pathname === '/echo') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-fixture-version': mode,
      });
      res.end(
        JSON.stringify({
          method: req.method,
          path: url.pathname + url.search,
          headers: req.headers,
          body: parsedBody,
          fixtureVersion: mode,
          synthetic: true,
        })
      );
      return;
    }

    if (pathname === '/api/orders') {
      if (mode === 'v1') {
        res.writeHead(500, {
          'content-type': 'application/json',
          'x-fixture-version': 'v1',
          'set-cookie': 'session=secret-fixture-cookie; HttpOnly',
        });
        res.end(
          JSON.stringify({
            error: 'tax_calculation_failed',
            code: 'E_TAX_NULL',
            totalCents: null,
            currency: 'USD',
            fixtureVersion: 'v1',
            synthetic: true,
          })
        );
        return;
      }

      res.writeHead(200, {
        'content-type': 'application/json',
        'x-fixture-version': 'v2',
      });
      res.end(
        JSON.stringify({
          orderId: 'ord-synthetic-101',
          status: 'confirmed',
          totalCents: 2450,
          currency: 'USD',
          fixtureVersion: 'v2',
          synthetic: true,
        })
      );
      return;
    }

    if (pathname === '/slow') {
      const delayMs = Number(url.searchParams.get('ms') || '3000');
      await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, 30000)));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, delayedMs: delayMs, synthetic: true }));
      return;
    }

    if (pathname === '/error') {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'simulated_upstream_502', synthetic: true }));
      return;
    }

    if (pathname === '/binary') {
      const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(buf);
      return;
    }

    if (pathname === '/oversize') {
      const size = Number(url.searchParams.get('bytes') || String(350 * 1024));
      const payload = Buffer.alloc(Math.min(size, 2 * 1024 * 1024), 'A');
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(payload);
      return;
    }

    if (pathname === '/html-xss') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><body><script>window.__xss=1</script><h1>Hello</h1></body></html>');
      return;
    }

    if (pathname === '/redirect-escape') {
      const target = url.searchParams.get('to') || 'http://169.254.169.254/latest/meta-data/';
      res.writeHead(302, { location: target });
      res.end();
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found', path: pathname, synthetic: true }));
  });

  return server;
}

export async function startFixtureServer({ host = '127.0.0.1', port = 0, mode = 'v1' } = {}) {
  const server = createFixtureServer({ mode });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const addr = server.address();
  return {
    server,
    port: addr.port,
    baseUrl: `http://${host}:${addr.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
