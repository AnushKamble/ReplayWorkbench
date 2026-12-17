import { listCapturesQuerySchema, uuidSchema } from '@replayworkbench/contracts';
import { AppError } from '../app.js';
import { deleteCapture, getCaptureById, listCaptures } from '../services/captureService.js';

function parseOrThrow(schema, data) {
  const res = schema.safeParse(data);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request input', res.error.flatten());
  }
  return res.data;
}

export async function registerCaptureRoutes(app, { pool }) {
  app.get('/api/v1/projects/:projectId/captures', async (request) => {
    const projectId = parseOrThrow(uuidSchema, request.params.projectId);
    const query = parseOrThrow(listCapturesQuerySchema, request.query);
    return listCaptures(pool, projectId, query);
  });

  app.get('/api/v1/captures/:captureId', async (request) => {
    const captureId = parseOrThrow(uuidSchema, request.params.captureId);
    const capture = await getCaptureById(pool, captureId);
    return { capture };
  });

  app.delete('/api/v1/captures/:captureId', async (request, reply) => {
    const captureId = parseOrThrow(uuidSchema, request.params.captureId);
    await deleteCapture(pool, captureId);
    return reply.status(204).send();
  });
}
