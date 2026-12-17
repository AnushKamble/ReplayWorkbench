import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startFixtureServer } from '@replayworkbench/test-fixtures';
import { loadConfig } from '../src/config/env.js';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { buildApp } from '../src/app.js';
import { loadWorkerConfig } from '../../worker/src/config/env.js';
import { claimNextJob, runWorkerOnce } from '../../worker/src/jobs/workerLoop.js';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/replayworkbench';

describe('ReplayWorkbench PostgreSQL Integration & Security Suite', () => {
  let pool;
  let app;
  let apiBaseUrl;
  let fixtureV1;
  let fixtureV2;
  let config;
  let workerConfig;
  const logLines = [];

  beforeAll(async () => {
    pool = createPool(DATABASE_URL);
    await runMigrations(pool);

    fixtureV1 = await startFixtureServer({ mode: 'v1' });
    fixtureV2 = await startFixtureServer({ mode: 'v2' });

    config = loadConfig({
      NODE_ENV: 'test',
      API_HOST: '127.0.0.1',
      API_PORT: '0',
      DATABASE_URL,
      ALLOW_LOCAL_TARGETS: 'true',
      MAX_BODY_BYTES: '65536',
      HARD_MAX_BODY_BYTES: '131072',
      UPSTREAM_TIMEOUT_MS: '500',
      REPLAY_TIMEOUT_MS: '500',
    });

    workerConfig = loadWorkerConfig({
      NODE_ENV: 'test',
      DATABASE_URL,
      ALLOW_LOCAL_TARGETS: 'true',
      MAX_BODY_BYTES: '65536',
      REPLAY_TIMEOUT_MS: '500',
      WORKER_LEASE_SECONDS: '5',
    });

    const testLogger = {
      info: (event, fields) => logLines.push(JSON.stringify({ level: 'info', event, ...fields })),
      warn: (event, fields) => logLines.push(JSON.stringify({ level: 'warn', event, ...fields })),
      error: (event, fields) => logLines.push(JSON.stringify({ level: 'error', event, ...fields })),
    };

    app = await buildApp({ config, pool, logger: testLogger });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const addr = app.server.address();
    apiBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await app?.close();
    await fixtureV1?.close();
    await fixtureV2?.close();
    await pool?.end();
  });

  beforeEach(async () => {
    logLines.length = 0;
    await pool.query('TRUNCATE TABLE projects CASCADE');
  });

  it('AC-01: creates, updates, and rejects invalid project input without mutation', async () => {
    const createRes = await fetch(`${apiBaseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Orders', upstreamBaseUrl: fixtureV1.baseUrl }),
    });
    expect(createRes.status).toBe(201);
    const { project } = await createRes.json();
    expect(project.name).toBe('Orders');

    const badPatch = await fetch(`${apiBaseUrl}/api/v1/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ upstreamBaseUrl: 'http://169.254.169.254/latest' }),
    });
    expect(badPatch.status).toBe(422);

    const getRes = await fetch(`${apiBaseUrl}/api/v1/projects/${project.id}`);
    const fetched = await getRes.json();
    expect(fetched.project.upstreamBaseUrl).toBe(fixtureV1.baseUrl);
  });

  it('AC-02 & AC-03: captures through proxy, redacts sentinels from DB & logs, discards malformed JSON', async () => {
    const pRes = await fetch(`${apiBaseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'RedactionTest', upstreamBaseUrl: fixtureV1.baseUrl }),
    });
    const { project } = await pRes.json();

    const rRes = await fetch(`${apiBaseUrl}/api/v1/projects/${project.id}/redaction-rules`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rules: [
          { kind: 'header', selector: 'x-api-key', replacement: '[REDACTED]', enabled: true },
          { kind: 'json_path', selector: '$.credentials.secret', replacement: '[REDACTED]', enabled: true },
        ],
      }),
    });
    expect(rRes.status).toBe(200);

    const proxyRes = await fetch(`${apiBaseUrl}/capture/${project.id}/api/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer SENTINEL_AUTH_VALUE',
        cookie: 'sid=SENTINEL_COOKIE_VALUE',
        'x-api-key': 'SENTINEL_HEADER_SECRET',
      },
      body: JSON.stringify({
        order: 'item-1',
        credentials: { secret: 'SENTINEL_JSON_SECRET' },
      }),
    });
    expect(proxyRes.status).toBe(500);
    const captureId = proxyRes.headers.get('x-replayworkbench-capture-id');
    expect(captureId).toBeTruthy();
    expect(proxyRes.headers.get('set-cookie')).toBeNull();

    // Verify raw PostgreSQL bytes and logs contain zero sentinels
    const dbRow = await pool.query(
      `SELECT safe_request_headers::text, safe_response_headers::text,
              convert_from(request_body, 'utf8') AS req_text,
              convert_from(response_body, 'utf8') AS res_text
       FROM captures WHERE id = $1`,
      [captureId]
    );
    const joinedDb = JSON.stringify(dbRow.rows[0]);
    expect(joinedDb).not.toContain('SENTINEL_AUTH_VALUE');
    expect(joinedDb).not.toContain('SENTINEL_COOKIE_VALUE');
    expect(joinedDb).not.toContain('SENTINEL_HEADER_SECRET');
    expect(joinedDb).not.toContain('SENTINEL_JSON_SECRET');
    expect(joinedDb).toContain('[REDACTED]');

    const joinedLogs = logLines.join('\n');
    expect(joinedLogs).not.toContain('SENTINEL_');

    // Malformed JSON body must be discarded (fail-closed)
    const badJsonRes = await fetch(`${apiBaseUrl}/capture/${project.id}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"secret": "SENTINEL_MALFORMED"',
    });
    const badCapId = badJsonRes.headers.get('x-replayworkbench-capture-id');
    const badRow = await pool.query(
      'SELECT request_body, request_body_state FROM captures WHERE id = $1',
      [badCapId]
    );
    expect(badRow.rows[0].request_body_state).toBe('unparseable_discarded');
    expect(badRow.rows[0].request_body).toBeNull();
  });

  it('AC-04: enforces body caps and distinguishes timeout vs upstream error', async () => {
    const pRes = await fetch(`${apiBaseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'LimitsTest', upstreamBaseUrl: fixtureV1.baseUrl }),
    });
    const { project } = await pRes.json();

    // Oversize request rejected with 413
    const bigBody = 'x'.repeat(70000);
    const bigReqRes = await fetch(`${apiBaseUrl}/capture/${project.id}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: bigBody,
    });
    expect(bigReqRes.status).toBe(413);

    // Oversize response truncated
    const bigRespRes = await fetch(`${apiBaseUrl}/capture/${project.id}/oversize?bytes=90000`);
    const truncId = bigRespRes.headers.get('x-replayworkbench-capture-id');
    const truncRow = await pool.query('SELECT response_body_state FROM captures WHERE id = $1', [
      truncId,
    ]);
    expect(truncRow.rows[0].response_body_state).toBe('truncated');

    // Timeout recorded as outcome='timeout' and 504
    const timeoutRes = await fetch(`${apiBaseUrl}/capture/${project.id}/slow?ms=1500`);
    expect(timeoutRes.status).toBe(504);
    const toId = timeoutRes.headers.get('x-replayworkbench-capture-id');
    const toRow = await pool.query('SELECT outcome FROM captures WHERE id = $1', [toId]);
    expect(toRow.rows[0].outcome).toBe('timeout');
  });

  it('AC-05: filters and stable cursor pagination without duplicates during concurrent inserts', async () => {
    const pRes = await fetch(`${apiBaseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'CursorTest', upstreamBaseUrl: fixtureV1.baseUrl }),
    });
    const { project } = await pRes.json();

    for (let i = 0; i < 5; i += 1) {
      await fetch(`${apiBaseUrl}/capture/${project.id}/echo?i=${i}`);
    }

    const page1Res = await fetch(`${apiBaseUrl}/api/v1/projects/${project.id}/captures?limit=2`);
    const page1 = await page1Res.json();
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();

    // Insert a newer row before fetching page 2
    await fetch(`${apiBaseUrl}/capture/${project.id}/echo?i=99`);

    const page2Res = await fetch(
      `${apiBaseUrl}/api/v1/projects/${project.id}/captures?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`
    );
    const page2 = await page2Res.json();
    expect(page2.items).toHaveLength(2);

    const ids1 = new Set(page1.items.map((x) => x.id));
    for (const item of page2.items) {
      expect(ids1.has(item.id)).toBe(false);
    }
  });

  it('AC-06, AC-07, AC-09, AC-11: idempotent replay, worker execution, comparison, assertions, lease recovery, and cascade delete', async () => {
    const pRes = await fetch(`${apiBaseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ReplayTest', upstreamBaseUrl: fixtureV1.baseUrl }),
    });
    const { project } = await pRes.json();

    const envRes = await fetch(`${apiBaseUrl}/api/v1/projects/${project.id}/environments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'v2', baseUrl: fixtureV2.baseUrl, isDefault: false }),
    });
    const { environment: envV2 } = await envRes.json();

    // Capture failing v1 response
    const capRes = await fetch(`${apiBaseUrl}/capture/${project.id}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer SECRET_TOKEN' },
      body: JSON.stringify({ item: 'book' }),
    });
    const captureId = capRes.headers.get('x-replayworkbench-capture-id');

    // Add assertions
    await fetch(`${apiBaseUrl}/api/v1/captures/${captureId}/assertions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'status_equals', expected: 200 }),
    });
    await fetch(`${apiBaseUrl}/api/v1/captures/${captureId}/assertions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'json_path_equals', selector: '$.totalCents', expected: 2450 }),
    });

    // Concurrent duplicate idempotency requests -> same job
    const key = crypto.randomUUID();
    const [r1, r2] = await Promise.all([
      fetch(`${apiBaseUrl}/api/v1/captures/${captureId}/replays`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify({ environmentId: envV2.id }),
      }),
      fetch(`${apiBaseUrl}/api/v1/captures/${captureId}/replays`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify({ environmentId: envV2.id }),
      }),
    ]);
    const j1 = await r1.json();
    const j2 = await r2.json();
    expect(j1.replay.id).toBe(j2.replay.id);

    // Same key with different target -> 409
    const conflictRes = await fetch(`${apiBaseUrl}/api/v1/captures/${captureId}/replays`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({}),
    });
    expect(conflictRes.status).toBe(409);

    // Simulate worker crash after claim, then stale lease recovery
    const claimed = await claimNextJob(pool, 1);
    expect(claimed.state).toBe('running');
    await pool.query("UPDATE replay_jobs SET lease_until = now() - interval '5 seconds' WHERE id = $1", [
      claimed.id,
    ]);

    const ran = await runWorkerOnce(pool, workerConfig, {
      info: () => {},
      warn: () => {},
      error: () => {},
    });
    expect(ran).toBe(true);

    const detailRes = await fetch(`${apiBaseUrl}/api/v1/replays/${j1.replay.id}`);
    const detail = await detailRes.json();
    expect(detail.replay.state).toBe('succeeded');
    expect(detail.result.status).toBe(200);
    expect(detail.comparison.status).toEqual({ before: 500, after: 200, changed: true });
    expect(detail.assertions.every((a) => a.passed)).toBe(true);

    // Delete capture cascades
    const delRes = await fetch(`${apiBaseUrl}/api/v1/captures/${captureId}`, { method: 'DELETE' });
    expect(delRes.status).toBe(204);
    const jobsLeft = await pool.query('SELECT count(*)::int AS cnt FROM replay_jobs');
    expect(jobsLeft.rows[0].cnt).toBe(0);
  });

  it('enforces OWNER_API_TOKEN on /api/v1/* and /capture/* when configured', async () => {
    const token = 'test-owner-token-at-least-32-chars-long!';
    const authConfig = loadConfig({
      NODE_ENV: 'test',
      API_HOST: '127.0.0.1',
      API_PORT: '0',
      DATABASE_URL,
      OWNER_API_TOKEN: token,
      ALLOW_LOCAL_TARGETS: 'true',
    });
    const silent = { info: () => {}, warn: () => {}, error: () => {} };
    const authApp = await buildApp({ config: authConfig, pool, logger: silent });
    await authApp.listen({ host: '127.0.0.1', port: 0 });
    const authUrl = `http://127.0.0.1:${authApp.server.address().port}`;

    try {
      const modeRes = await fetch(`${authUrl}/auth/mode`);
      expect(await modeRes.json()).toEqual({ authRequired: true });

      const unauthProjects = await fetch(`${authUrl}/api/v1/projects`);
      expect(unauthProjects.status).toBe(401);

      const authCreate = await fetch(`${authUrl}/api/v1/projects`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: 'AuthProj', upstreamBaseUrl: fixtureV1.baseUrl }),
      });
      expect(authCreate.status).toBe(201);
      const { project } = await authCreate.json();

      const unauthCapture = await fetch(`${authUrl}/capture/${project.id}/echo`);
      expect(unauthCapture.status).toBe(401);

      const authCapture = await fetch(`${authUrl}/capture/${project.id}/echo`, {
        headers: { 'x-capture-token': token },
      });
      expect(authCapture.status).toBe(200);
    } finally {
      await authApp.close();
    }
  });
});
