import {
  createEnvironmentSchema,
  createProjectSchema,
  replaceRedactionRulesSchema,
  updateProjectSchema,
  uuidSchema,
} from '@replayworkbench/contracts';
import { AppError } from '../app.js';
import {
  createEnvironment,
  createProject,
  deleteProject,
  getProjectById,
  listEnvironments,
  listProjects,
  listRedactionRules,
  replaceRedactionRules,
  updateProject,
} from '../services/projectService.js';

function parseOrThrow(schema, data) {
  const res = schema.safeParse(data);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request input', res.error.flatten());
  }
  return res.data;
}

export async function registerProjectRoutes(app, { config, pool }) {
  app.post('/api/v1/projects', async (request, reply) => {
    const body = parseOrThrow(createProjectSchema, request.body);
    const project = await createProject(pool, config, body);
    return reply.status(201).send({ project });
  });

  app.get('/api/v1/projects', async () => {
    const items = await listProjects(pool);
    return { items };
  });

  app.get('/api/v1/projects/:projectId', async (request) => {
    const projectId = parseOrThrow(uuidSchema, request.params.projectId);
    const project = await getProjectById(pool, projectId);
    return { project };
  });

  app.patch('/api/v1/projects/:projectId', async (request) => {
    const projectId = parseOrThrow(uuidSchema, request.params.projectId);
    const body = parseOrThrow(updateProjectSchema, request.body);
    const project = await updateProject(pool, config, projectId, body);
    return { project };
  });

  app.delete('/api/v1/projects/:projectId', async (request, reply) => {
    const projectId = parseOrThrow(uuidSchema, request.params.projectId);
    await deleteProject(pool, projectId);
    return reply.status(204).send();
  });

  app.get('/api/v1/projects/:projectId/redaction-rules', async (request) => {
    const projectId = parseOrThrow(uuidSchema, request.params.projectId);
    const items = await listRedactionRules(pool, projectId);
    return { items };
  });

  app.put('/api/v1/projects/:projectId/redaction-rules', async (request) => {
    const projectId = parseOrThrow(uuidSchema, request.params.projectId);
    const body = parseOrThrow(replaceRedactionRulesSchema, request.body);
    const items = await replaceRedactionRules(pool, projectId, body.rules);
    return { items };
  });

  app.get('/api/v1/projects/:projectId/environments', async (request) => {
    const projectId = parseOrThrow(uuidSchema, request.params.projectId);
    const items = await listEnvironments(pool, projectId);
    return { items };
  });

  app.post('/api/v1/projects/:projectId/environments', async (request, reply) => {
    const projectId = parseOrThrow(uuidSchema, request.params.projectId);
    const body = parseOrThrow(createEnvironmentSchema, request.body);
    const environment = await createEnvironment(pool, config, projectId, body);
    return reply.status(201).send({ environment });
  });
}
