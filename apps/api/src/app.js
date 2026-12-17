import crypto from 'node:crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { formatErrorEnvelope } from '@replayworkbench/contracts';
import { checkDbHealth } from './db/pool.js';
import { createLogger } from './lib/logger.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerCaptureRoutes } from './routes/captures.js';
import { registerReplayRoutes } from './routes/replays.js';
import { registerCaptureProxyRoutes } from './proxy/captureProxy.js';

export class AppError extends Error {
  constructor(statusCode, code, message, details) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function timingSafeTokenMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function extractBearerToken(authHeader) {
  if (typeof authHeader !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

export async function buildApp({ config, pool, logger = createLogger('api') }) {
  const app = Fastify({
    logger: false,
    genReqId: () => crypto.randomUUID(),
    bodyLimit: config.HARD_MAX_BODY_BYTES,
    disableRequestLogging: true,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (Array.isArray(config.CORS_ORIGIN) && config.CORS_ORIGIN.includes(origin)) {
        return cb(null, true);
      }
      try {
        const parsed = new URL(origin);
        if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
          return cb(null, true);
        }
      } catch {
        // reject malformed origin
      }
      return cb(new AppError(403, 'CORS_REJECTED', 'Origin not allowed'), false);
    },
    credentials: false,
  });

  await app.register(rateLimit, {
    global: false,
  });

  app.addHook('onRequest', async (request) => {
    request.startTimeMs = Date.now();

    if (config.OWNER_API_TOKEN) {
      const urlPath = (request.raw.url || '/').split('?')[0];
      if (urlPath.startsWith('/api/v1/')) {
        const token = extractBearerToken(request.headers.authorization);
        if (!timingSafeTokenMatch(token, config.OWNER_API_TOKEN)) {
          throw new AppError(401, 'UNAUTHORIZED', 'Valid owner bearer token is required');
        }
      } else if (urlPath.startsWith('/capture/')) {
        const captureToken =
          typeof request.headers['x-capture-token'] === 'string'
            ? request.headers['x-capture-token'].trim()
            : extractBearerToken(request.headers.authorization);
        if (!timingSafeTokenMatch(captureToken, config.OWNER_API_TOKEN)) {
          throw new AppError(401, 'UNAUTHORIZED', 'Valid X-Capture-Token is required');
        }
      }
    }
  });

  app.addHook('onResponse', async (request, reply) => {
    const durationMs = Date.now() - (request.startTimeMs || Date.now());
    logger.info('http_request', {
      requestId: request.id,
      method: request.method,
      route: request.routeOptions?.url || 'unmatched',
      status: reply.statusCode,
      durationMs,
    });
  });

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof AppError) {
      return reply
        .status(err.statusCode)
        .send(formatErrorEnvelope(err.code, err.message, request.id, err.details));
    }

    if (err.validation) {
      return reply
        .status(400)
        .send(formatErrorEnvelope('VALIDATION_ERROR', 'Invalid request', request.id));
    }

    if (err.statusCode === 413 || err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply
        .status(413)
        .send(formatErrorEnvelope('PAYLOAD_TOO_LARGE', 'Request body exceeds size limit', request.id));
    }

    if (err.statusCode === 429) {
      return reply
        .status(429)
        .send(formatErrorEnvelope('RATE_LIMITED', 'Too many requests', request.id));
    }

    logger.error('unhandled_error', {
      requestId: request.id,
      errCode: err.code || 'INTERNAL_ERROR',
    });

    return reply
      .status(500)
      .send(formatErrorEnvelope('INTERNAL_ERROR', 'An unexpected error occurred', request.id));
  });

  app.get('/health', async () => {
    return { status: 'ok', service: 'replayworkbench-api' };
  });

  app.get('/auth/mode', async () => {
    return { authRequired: Boolean(config.OWNER_API_TOKEN) };
  });

  app.get('/ready', async (_request, reply) => {
    const db = await checkDbHealth(pool);
    if (!db.ok) {
      return reply.status(503).send({
        status: 'not_ready',
        checks: { db: 'unavailable' },
      });
    }
    return { status: 'ready', checks: { db: 'ok' } };
  });

  await registerProjectRoutes(app, { config, pool });
  await registerCaptureRoutes(app, { pool });
  await registerReplayRoutes(app, { config, pool });
  await registerCaptureProxyRoutes(app, { config, pool, logger });

  return app;
}
