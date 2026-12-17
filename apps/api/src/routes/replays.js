import {
  createAssertionSchema,
  createReplayBodySchema,
  idempotencyKeySchema,
  uuidSchema,
} from '@replayworkbench/contracts';
import { AppError } from '../app.js';
import {
  createAssertion,
  deleteAssertion,
  enqueueReplay,
  getReplayDetail,
  listAssertions,
  listReplaysForCapture,
} from '../services/replayService.js';

function parseOrThrow(schema, data, message = 'Invalid request input') {
  const res = schema.safeParse(data);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', message, res.error.flatten());
  }
  return res.data;
}

export async function registerReplayRoutes(app, { config, pool }) {
  app.post(
    '/api/v1/captures/:captureId/replays',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const captureId = parseOrThrow(uuidSchema, request.params.captureId);
      const idempotencyKey = parseOrThrow(
        idempotencyKeySchema,
        request.headers['idempotency-key'],
        'Missing or invalid Idempotency-Key header'
      );
      const body = parseOrThrow(createReplayBodySchema, request.body ?? {});
      const { replay, created } = await enqueueReplay(pool, config, {
        captureId,
        environmentId: body.environmentId,
        idempotencyKey,
      });
      return reply.status(created ? 202 : 200).send({ replay });
    }
  );

  app.get('/api/v1/replays/:replayId', async (request) => {
    const replayId = parseOrThrow(uuidSchema, request.params.replayId);
    return getReplayDetail(pool, replayId);
  });

  app.get('/api/v1/captures/:captureId/replays', async (request) => {
    const captureId = parseOrThrow(uuidSchema, request.params.captureId);
    const limit = request.query.limit ? Math.min(Math.max(Number(request.query.limit), 1), 100) : 25;
    const cursor = request.query.cursor || undefined;
    return listReplaysForCapture(pool, captureId, { limit, cursor });
  });

  app.post('/api/v1/captures/:captureId/assertions', async (request, reply) => {
    const captureId = parseOrThrow(uuidSchema, request.params.captureId);
    const body = parseOrThrow(createAssertionSchema, request.body);
    const assertion = await createAssertion(pool, captureId, body);
    return reply.status(201).send({ assertion });
  });

  app.get('/api/v1/captures/:captureId/assertions', async (request) => {
    const captureId = parseOrThrow(uuidSchema, request.params.captureId);
    const items = await listAssertions(pool, captureId);
    return { items };
  });

  app.delete('/api/v1/assertions/:assertionId', async (request, reply) => {
    const assertionId = parseOrThrow(uuidSchema, request.params.assertionId);
    await deleteAssertion(pool, assertionId);
    return reply.status(204).send();
  });
}
