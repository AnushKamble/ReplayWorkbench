import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { startFixtureServer } from '../../packages/test-fixtures/src/server.js';
import { loadConfig } from '../../apps/api/src/config/env.js';
import { createPool } from '../../apps/api/src/db/pool.js';
import { runMigrations } from '../../apps/api/src/db/migrate.js';
import { buildApp } from '../../apps/api/src/app.js';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(3));
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: Number((sorted[sorted.length - 1] || 0).toFixed(3)),
  };
}

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/replayworkbench';

const pool = createPool(DATABASE_URL);
await runMigrations(pool);
await pool.query('TRUNCATE TABLE projects CASCADE');

const fixtureV1 = await startFixtureServer({ mode: 'v1' });
const config = loadConfig({
  NODE_ENV: 'test',
  API_HOST: '127.0.0.1',
  API_PORT: '0',
  DATABASE_URL,
  ALLOW_LOCAL_TARGETS: 'true',
});

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };
const app = await buildApp({ config, pool, logger: silentLogger });
await app.listen({ host: '127.0.0.1', port: 0 });
const apiBaseUrl = `http://127.0.0.1:${app.server.address().port}`;

const pRes = await fetch(`${apiBaseUrl}/api/v1/projects`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'BenchProject', upstreamBaseUrl: fixtureV1.baseUrl }),
});
const { project } = await pRes.json();

// 1. Capture overhead: 500 sequential 1 KiB JSON requests direct vs proxy (3 runs, 20 warmup)
const payload1KiB = JSON.stringify({ pad: 'x'.repeat(980) });
const overheadRuns = [];
for (let run = 1; run <= 3; run += 1) {
  for (let w = 0; w < 20; w += 1) {
    await fetch(`${fixtureV1.baseUrl}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload1KiB,
    });
    await fetch(`${apiBaseUrl}/capture/${project.id}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload1KiB,
    });
  }

  const directSamples = [];
  const proxySamples = [];
  for (let i = 0; i < 500; i += 1) {
    const t0 = performance.now();
    await fetch(`${fixtureV1.baseUrl}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload1KiB,
    });
    directSamples.push(performance.now() - t0);

    const t1 = performance.now();
    await fetch(`${apiBaseUrl}/capture/${project.id}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload1KiB,
    });
    proxySamples.push(performance.now() - t1);
  }

  const directStats = summarize(directSamples);
  const proxyStats = summarize(proxySamples);
  overheadRuns.push({
    run,
    direct: directStats,
    proxy: proxyStats,
    addedP50Ms: Number((proxyStats.p50Ms - directStats.p50Ms).toFixed(3)),
    addedP95Ms: Number((proxyStats.p95Ms - directStats.p95Ms).toFixed(3)),
  });
}

// 2. Capture list latency at 10,000 rows
const existingCount = (await pool.query('SELECT count(*)::int AS cnt FROM captures')).rows[0].cnt;
const toSeed = Math.max(0, 10000 - existingCount);
if (toSeed > 0) {
  await pool.query(
    `INSERT INTO captures (
      project_id, method, normalized_path_query, safe_request_headers,
      request_body_bytes, request_body_state, response_status, safe_response_headers,
      response_body_bytes, response_body_state, duration_ms, outcome
    )
    SELECT $1, 'GET', '/echo?seed=' || g, '{}'::jsonb, 0, 'empty', 200, '{}'::jsonb, 0, 'empty', 5, 'response'
    FROM generate_series(1, $2) AS g`,
    [project.id, toSeed]
  );
}
await pool.query('ANALYZE captures');

const listSamples = [];
let cursor = null;
for (let i = 0; i < 100; i += 1) {
  const qs = new URLSearchParams({ limit: '50', status: '200' });
  if (cursor) qs.set('cursor', cursor);
  const t0 = performance.now();
  const r = await fetch(`${apiBaseUrl}/api/v1/projects/${project.id}/captures?${qs.toString()}`);
  const j = await r.json();
  listSamples.push(performance.now() - t0);
  cursor = j.nextCursor;
}

const explainRes = await pool.query(
  `EXPLAIN (ANALYZE, FORMAT JSON)
   SELECT id, project_id, method, normalized_path_query, response_status, duration_ms, outcome,
          request_body_bytes, request_body_state, response_body_bytes, response_body_state, created_at
   FROM captures
   WHERE project_id = $1 AND response_status = 200
   ORDER BY created_at DESC, id DESC
   LIMIT 51`,
  [project.id]
);

const report = {
  timestamp: new Date().toISOString(),
  environment: {
    os: `${os.platform()} ${os.release()}`,
    cpu: os.cpus()[0]?.model || 'unknown',
    cores: os.cpus().length,
    totalMemGiB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
    nodeVersion: process.version,
  },
  benchmarks: {
    captureOverhead: {
      workload: '500 sequential 1 KiB JSON requests x 3 runs (20 warmup)',
      runs: overheadRuns,
      medianAddedP95Ms: overheadRuns.map((r) => r.addedP95Ms).sort((a, b) => a - b)[1],
    },
    captureList10k: {
      workload: '100 sequential filtered cursor queries over 10,000 rows',
      latency: summarize(listSamples),
      explainPlanNodeType: explainRes.rows[0]['QUERY PLAN'][0].Plan['Node Type'],
      executionTimeMs: explainRes.rows[0]['QUERY PLAN'][0]['Execution Time'],
    },
  },
};

const outDir = path.resolve('benchmarks/results');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString('hex')}.json`);
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ outFile, report }, null, 2));

await app.close();
await fixtureV1.close();
await pool.end();
