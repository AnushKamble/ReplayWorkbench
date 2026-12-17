import { z } from 'zod';

const workerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://postgres:postgres@127.0.0.1:5432/replayworkbench'),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(10000).default(500),
  WORKER_LEASE_SECONDS: z.coerce.number().int().min(2).max(300).default(15),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
  MAX_BODY_BYTES: z.coerce.number().int().min(1024).max(1048576).default(262144),
  CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(30000).default(2000),
  REPLAY_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),
  ALLOW_LOCAL_TARGETS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export function loadWorkerConfig(rawEnv = process.env) {
  const parsed = workerEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new Error(`Invalid worker configuration: ${parsed.error.message}`);
  }
  return Object.freeze(parsed.data);
}
