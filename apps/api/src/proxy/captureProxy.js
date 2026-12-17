import http from 'node:http';
import https from 'node:https';
import { ALLOWED_CAPTURE_METHODS, HOP_BY_HOP_HEADERS, PROTECTED_HEADERS, uuidSchema } from '@replayworkbench/contracts';
import { AppError } from '../app.js';
import { validateDestinationUrl } from '../security/destinationPolicy.js';
import { buildProxyForwardHeaders } from '../security/headers.js';
import { redactPayload } from '../security/redaction.js';

const ALLOWED_METHODS_SET = new Set(ALLOWED_CAPTURE_METHODS);
const HOP_BY_HOP_SET = new Set(HOP_BY_HOP_HEADERS);
const PROTECTED_SET = new Set(PROTECTED_HEADERS);

function normalizeProxyPath(wildcardPath, rawUrl) {
  if (!wildcardPath && wildcardPath !== '') {
    return '/';
  }
  const qIndex = rawUrl.indexOf('?');
  const rawQuery = qIndex >= 0 ? rawUrl.slice(qIndex) : '';
  const cleanPath = '/' + String(wildcardPath).replace(/^\/+/, '');
  if (cleanPath.includes('#') || rawQuery.includes('#')) {
    throw new AppError(400, 'INVALID_PATH', 'URL fragments are not allowed');
  }
  if (/^https?:\/\//i.test(cleanPath)) {
    throw new AppError(400, 'INVALID_PATH', 'Absolute-form URLs are not allowed');
  }
  return cleanPath + rawQuery;
}

function readBoundedStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let truncated = false;
    let settled = false;

    stream.on('data', (chunk) => {
      if (settled) return;
      if (total + chunk.length > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        settled = true;
        stream.destroy();
        resolve({ buffer: Buffer.concat(chunks), truncated: true, totalBytes: total });
        return;
      }
      chunks.push(chunk);
      total += chunk.length;
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({ buffer: Buffer.concat(chunks), truncated, totalBytes: total });
    });

    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sendBoundedUpstreamRequest({
  targetUrl,
  resolvedAddress,
  family,
  method,
  headers,
  bodyBuffer,
  connectTimeoutMs,
  upstreamTimeoutMs,
  maxResponseBytes,
}) {
  return new Promise((resolve, reject) => {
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
        } catch (err) {
          reject(err);
        }
      }
    );

    const connectTimer = setTimeout(() => {
      timedOut = true;
      req.destroy(Object.assign(new Error('Upstream connect timeout'), { code: 'ETIMEDOUT' }));
    }, connectTimeoutMs);

    req.on('socket', (socket) => {
      socket.on('connect', () => clearTimeout(connectTimer));
    });

    req.setTimeout(upstreamTimeoutMs, () => {
      timedOut = true;
      req.destroy(Object.assign(new Error('Upstream response timeout'), { code: 'ETIMEDOUT' }));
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
        });
      } else {
        resolve({
          outcome: 'upstream_error',
          status: null,
          headers: {},
          bodyBuffer: Buffer.alloc(0),
          truncated: false,
          durationMs: Date.now() - startMs,
          errorCode: err.code || 'UPSTREAM_ERROR',
        });
      }
    });

    if (bodyBuffer && bodyBuffer.length > 0 && method !== 'GET' && method !== 'HEAD') {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

export async function registerCaptureProxyRoutes(app, { config, pool, logger }) {
  await app.register(async function captureProxyScope(scoped) {
    scoped.removeAllContentTypeParsers();
    // Accept raw Buffer for all content-types on /capture/* up to MAX_BODY_BYTES
    scoped.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => {
      done(null, body);
    });

  async function handleProxy(request, reply) {
    const parsedId = uuidSchema.safeParse(request.params.projectId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_PROJECT_ID', 'Invalid projectId');
    }
    const projectId = parsedId.data;

    if (!ALLOWED_METHODS_SET.has(request.method)) {
      throw new AppError(405, 'METHOD_NOT_ALLOWED', `Method ${request.method} is not supported`);
    }

    if (request.headers.upgrade) {
      throw new AppError(400, 'UPGRADE_NOT_SUPPORTED', 'Protocol upgrade is not supported');
    }

    const reqBodyBuffer = Buffer.isBuffer(request.body)
      ? request.body
      : request.body
        ? Buffer.from(typeof request.body === 'string' ? request.body : JSON.stringify(request.body))
        : Buffer.alloc(0);

    if (reqBodyBuffer.length > config.MAX_BODY_BYTES) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds configured capture cap');
    }

    const normalizedPathQuery = normalizeProxyPath(request.params['*'], request.raw.url || '/');

    const projRes = await pool.query('SELECT id, upstream_base_url FROM projects WHERE id = $1', [
      projectId,
    ]);
    if (projRes.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
    }
    const project = projRes.rows[0];

    const rulesRes = await pool.query(
      'SELECT kind, selector, replacement, enabled FROM redaction_rules WHERE project_id = $1 AND enabled = true',
      [projectId]
    );
    const rules = rulesRes.rows;

    const targetUrl = new URL(
      project.upstream_base_url.replace(/\/+$/, '') + normalizedPathQuery
    );
    const policy = await validateDestinationUrl(targetUrl.toString(), {
      allowLocalTargets: config.ALLOW_LOCAL_TARGETS,
    });
    if (!policy.ok) {
      throw new AppError(422, policy.code, policy.message);
    }

    const forwardHeaders = buildProxyForwardHeaders(request.headers);

    const upstream = await sendBoundedUpstreamRequest({
      targetUrl,
      resolvedAddress: policy.resolvedAddress,
      family: policy.family,
      method: request.method,
      headers: forwardHeaders,
      bodyBuffer: reqBodyBuffer,
      connectTimeoutMs: config.CONNECT_TIMEOUT_MS,
      upstreamTimeoutMs: config.UPSTREAM_TIMEOUT_MS,
      maxResponseBytes: config.MAX_BODY_BYTES,
    });

    // Redact BOTH request and response in memory before persistence or logging
    const sanitizedReq = redactPayload({
      headers: request.headers,
      bodyBuffer: reqBodyBuffer,
      contentType: request.headers['content-type'],
      truncated: false,
      rules,
    });

    const sanitizedRes =
      upstream.outcome === 'response'
        ? redactPayload({
            headers: upstream.headers,
            bodyBuffer: upstream.bodyBuffer,
            contentType: upstream.headers['content-type'],
            truncated: upstream.truncated,
            rules,
          })
        : {
            safeHeaders: {},
            body: null,
            bodySha256: null,
            bodyBytes: 0,
            bodyState: 'unavailable',
          };

    let captureId;
    try {
      const insertRes = await pool.query(
        `INSERT INTO captures (
          project_id, method, normalized_path_query,
          safe_request_headers, request_body, request_body_sha256, request_body_bytes, request_body_state,
          response_status, safe_response_headers, response_body, response_body_sha256, response_body_bytes, response_body_state,
          duration_ms, outcome
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        RETURNING id`,
        [
          projectId,
          request.method,
          normalizedPathQuery,
          JSON.stringify(sanitizedReq.safeHeaders),
          sanitizedReq.body,
          sanitizedReq.bodySha256,
          sanitizedReq.bodyBytes,
          sanitizedReq.bodyState,
          upstream.status,
          JSON.stringify(sanitizedRes.safeHeaders),
          sanitizedRes.body,
          sanitizedRes.bodySha256,
          sanitizedRes.bodyBytes,
          sanitizedRes.bodyState,
          upstream.durationMs,
          upstream.outcome,
        ]
      );
      captureId = insertRes.rows[0].id;
    } catch (err) {
      logger.error('capture_persist_failed', {
        requestId: request.id,
        projectId,
        errCode: err.code || 'DB_ERROR',
      });
      throw new AppError(503, 'CAPTURE_PERSIST_FAILED', 'Failed to persist capture record');
    }

    logger.info('capture_recorded', {
      requestId: request.id,
      projectId,
      captureId,
      method: request.method,
      outcome: upstream.outcome,
      status: upstream.status,
      durationMs: upstream.durationMs,
    });

    reply.header('X-ReplayWorkbench-Capture-Id', captureId);

    if (upstream.outcome === 'timeout') {
      return reply.status(504).send({
        error: {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Upstream request timed out',
          requestId: request.id,
        },
      });
    }

    if (upstream.outcome === 'upstream_error') {
      return reply.status(502).send({
        error: {
          code: 'UPSTREAM_ERROR',
          message: 'Upstream request failed',
          requestId: request.id,
        },
      });
    }

    // Return upstream safe headers (strip hop-by-hop and protected headers)
    for (const [k, v] of Object.entries(upstream.headers)) {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP_SET.has(lower) || PROTECTED_SET.has(lower) || lower === 'content-length') {
        continue;
      }
      if (v !== undefined) {
        reply.header(lower, v);
      }
    }

    if (upstream.truncated) {
      reply.header('X-ReplayWorkbench-Response-Truncated', 'true');
    }

    return reply.status(upstream.status).send(upstream.bodyBuffer);
  }

  scoped.all('/capture/:projectId', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, handleProxy);
  scoped.all('/capture/:projectId/*', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, handleProxy);
  });
}
