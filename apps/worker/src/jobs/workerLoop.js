import http from 'node:http';
import https from 'node:https';
import { validateDestinationUrl } from '../../../api/src/security/destinationPolicy.js';
import { buildReplayHeaders } from '../../../api/src/security/headers.js';
import { redactPayload } from '../../../api/src/security/redaction.js';

function readBoundedStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    stream.on('data', (chunk) => {
      if (settled) return;
      if (total + chunk.length > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
        }
        settled = true;
        stream.destroy();
        resolve({ buffer: Buffer.concat(chunks), truncated: true });
        return;
      }
      chunks.push(chunk);
      total += chunk.length;
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({ buffer: Buffer.concat(chunks), truncated: false });
    });

    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sendReplayHttpRequest({
  targetUrl,
  resolvedAddress,
  family,
  method,
  headers,
  bodyBuffer,
  connectTimeoutMs,
  replayTimeoutMs,
  maxResponseBytes,
}) {
  return new Promise((resolve) => {
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const startMs = Date.now();
    let timedOut = false;

    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: targetUrl.pathname + targetUrl.search,
        method,
        headers: {
          ...headers,
          host: targetUrl.host,
        },
        lookup: (_hostname, _opts, cb) => {
          cb(null, resolvedAddress, family);
        },
      },
      async (res) => {
        try {
          const { buffer, truncated } = await readBoundedStream(res, maxResponseBytes);
          resolve({
            outcome: 'response',
            status: res.statusCode || 502,
            headers: res.headers,
            bodyBuffer: buffer,
            truncated,
            durationMs: Date.now() - startMs,
          });
        } catch {
          resolve({
            outcome: 'upstream_error',
            status: null,
            headers: {},
            bodyBuffer: Buffer.alloc(0),
            truncated: false,
            durationMs: Date.now() - startMs,
            errorCode: 'RESPONSE_READ_ERROR',
          });
        }
      }
    );

    const connectTimer = setTimeout(() => {
      timedOut = true;
      req.destroy(Object.assign(new Error('Replay connect timeout'), { code: 'ETIMEDOUT' }));
    }, connectTimeoutMs);

    req.on('socket', (socket) => {
      socket.on('connect', () => clearTimeout(connectTimer));
    });

    req.setTimeout(replayTimeoutMs, () => {
      timedOut = true;
      req.destroy(Object.assign(new Error('Replay response timeout'), { code: 'ETIMEDOUT' }));
    });

    req.on('error', (err) => {
      clearTimeout(connectTimer);
      if (timedOut || err.code === 'ETIMEDOUT') {
        resolve({
          outcome: 'timeout',
          status: null,
          headers: {},
          bodyBuffer: Buffer.alloc(0),
          truncated: false,
          durationMs: Date.now() - startMs,
          errorCode: 'REPLAY_TIMEOUT',
        });
      } else {
        resolve({
          outcome: 'upstream_error',
          status: null,
          headers: {},
          bodyBuffer: Buffer.alloc(0),
          truncated: false,
          durationMs: Date.now() - startMs,
          errorCode: err.code || 'REPLAY_UPSTREAM_ERROR',
        });
      }
    });

    if (bodyBuffer && bodyBuffer.length > 0 && method !== 'GET' && method !== 'HEAD') {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

/**
 * Claims one queued job OR one stale leased running job using FOR UPDATE SKIP LOCKED.
 */
export async function claimNextJob(pool, leaseSeconds) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const selectRes = await client.query(
      `SELECT * FROM replay_jobs
       WHERE state = 'queued'
          OR (state = 'running' AND lease_until IS NOT NULL AND lease_until < now())
       ORDER BY created_at ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1`
    );

    if (selectRes.rowCount === 0) {
      await client.query('COMMIT');
      return null;
    }

    const job = selectRes.rows[0];
    const updateRes = await client.query(
      `UPDATE replay_jobs
       SET state = 'running',
           attempt = LEAST(attempt + 1, 1),
           lease_until = now() + ($2 || ' seconds')::interval,
           started_at = COALESCE(started_at, now())
       WHERE id = $1
       RETURNING *`,
      [job.id, String(leaseSeconds)]
    );

    await client.query('COMMIT');
    return updateRes.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function processJob(pool, config, logger, job) {
  const capRes = await pool.query('SELECT * FROM captures WHERE id = $1', [job.capture_id]);
  const envRes = await pool.query('SELECT * FROM environments WHERE id = $1', [job.environment_id]);

  if (capRes.rowCount === 0 || envRes.rowCount === 0) {
    await finalizeJob(pool, job.id, 'failed', 'MISSING_CAPTURE_OR_ENV', null);
    return;
  }

  const capture = capRes.rows[0];
  const environment = envRes.rows[0];
  const targetUrlStr = environment.base_url.replace(/\/+$/, '') + capture.normalized_path_query;

  const policy = await validateDestinationUrl(targetUrlStr, {
    allowLocalTargets: config.ALLOW_LOCAL_TARGETS,
  });

  if (!policy.ok) {
    await finalizeJob(pool, job.id, 'failed', policy.code, {
      status: null,
      safeHeaders: {},
      body: null,
      bodySha256: null,
      bodyBytes: 0,
      bodyState: 'unavailable',
      durationMs: 0,
      outcome: 'policy_rejected',
    });
    return;
  }

  const replayHeaders = buildReplayHeaders(capture.safe_request_headers);
  const res = await sendReplayHttpRequest({
    targetUrl: policy.url,
    resolvedAddress: policy.resolvedAddress,
    family: policy.family,
    method: capture.method,
    headers: replayHeaders,
    bodyBuffer: capture.request_body,
    connectTimeoutMs: config.CONNECT_TIMEOUT_MS,
    replayTimeoutMs: config.REPLAY_TIMEOUT_MS,
    maxResponseBytes: config.MAX_BODY_BYTES,
  });

  let finalState = 'succeeded';
  let errorCode = null;
  let resultPayload;

  if (res.outcome === 'timeout') {
    finalState = 'timed_out';
    errorCode = res.errorCode;
    resultPayload = {
      status: null,
      safeHeaders: {},
      body: null,
      bodySha256: null,
      bodyBytes: 0,
      bodyState: 'unavailable',
      durationMs: res.durationMs,
      outcome: 'timeout',
    };
  } else if (res.outcome === 'upstream_error') {
    finalState = 'failed';
    errorCode = res.errorCode;
    resultPayload = {
      status: null,
      safeHeaders: {},
      body: null,
      bodySha256: null,
      bodyBytes: 0,
      bodyState: 'unavailable',
      durationMs: res.durationMs,
      outcome: 'upstream_error',
    };
  } else {
    const sanitized = redactPayload({
      headers: res.headers,
      bodyBuffer: res.bodyBuffer,
      contentType: res.headers['content-type'],
      truncated: res.truncated,
      rules: [],
    });
    resultPayload = {
      status: res.status,
      safeHeaders: sanitized.safeHeaders,
      body: sanitized.body,
      bodySha256: sanitized.bodySha256,
      bodyBytes: sanitized.bodyBytes,
      bodyState: sanitized.bodyState,
      durationMs: res.durationMs,
      outcome: 'response',
    };
  }

  await finalizeJob(pool, job.id, finalState, errorCode, resultPayload);
  logger.info('replay_job_finished', {
    replayJobId: job.id,
    captureId: job.capture_id,
    state: finalState,
    durationMs: resultPayload.durationMs,
  });
}

async function finalizeJob(pool, jobId, state, errorCode, resultPayload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (resultPayload) {
      await client.query(
        `INSERT INTO replay_results (
          replay_job_id, status, safe_headers, body, body_sha256, body_bytes, body_state, duration_ms, outcome
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (replay_job_id) DO NOTHING`,
        [
          jobId,
          resultPayload.status,
          JSON.stringify(resultPayload.safeHeaders),
          resultPayload.body,
          resultPayload.bodySha256,
          resultPayload.bodyBytes,
          resultPayload.bodyState,
          resultPayload.durationMs,
          resultPayload.outcome,
        ]
      );
    }

    await client.query(
      `UPDATE replay_jobs
       SET state = $2,
           lease_until = NULL,
           finished_at = now(),
           error_code = $3
       WHERE id = $1`,
      [jobId, state, errorCode]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function runWorkerOnce(pool, config, logger) {
  const job = await claimNextJob(pool, config.WORKER_LEASE_SECONDS);
  if (!job) return false;
  await processJob(pool, config, logger, job);
  return true;
}

export function startWorker({ config, pool, logger }) {
  let stopped = false;
  let activeCount = 0;

  async function poll() {
    if (stopped) return;
    while (!stopped && activeCount < config.WORKER_CONCURRENCY) {
      let job;
      try {
        job = await claimNextJob(pool, config.WORKER_LEASE_SECONDS);
      } catch (err) {
        logger.error('worker_claim_failed', { errCode: err.code || 'DB_ERROR' });
        break;
      }
      if (!job) break;

      activeCount += 1;
      processJob(pool, config, logger, job)
        .catch((err) => {
          logger.error('worker_process_failed', {
            replayJobId: job.id,
            errCode: err.code || 'PROCESS_ERROR',
          });
        })
        .finally(() => {
          activeCount -= 1;
        });
    }
  }

  const timer = setInterval(poll, config.WORKER_POLL_INTERVAL_MS);
  poll();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      while (activeCount > 0) {
        await new Promise((r) => setTimeout(r, 50));
      }
    },
  };
}
