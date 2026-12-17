import { z } from 'zod';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(0).max(65535).default(3001),
  ALLOW_NON_LOOPBACK_BIND: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  OWNER_API_TOKEN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  CORS_ORIGIN: z
    .string()
    .optional()
    .transform((v) =>
      v
        ? v
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : []
    ),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://postgres:postgres@127.0.0.1:5432/replayworkbench'),
  MAX_BODY_BYTES: z.coerce.number().int().min(1024).max(1048576).default(262144),
  HARD_MAX_BODY_BYTES: z.coerce.number().int().min(1024).max(1048576).default(1048576),
  CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(30000).default(2000),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),
  REPLAY_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
  MAX_QUEUED_JOBS: z.coerce.number().int().min(1).max(1000).default(100),
  ALLOW_LOCAL_TARGETS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export function loadConfig(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
  }
  const config = parsed.data;

  if (config.OWNER_API_TOKEN && config.OWNER_API_TOKEN.length < 32) {
    throw new Error('OWNER_API_TOKEN must be at least 32 characters long');
  }

  if (!LOOPBACK_HOSTS.has(config.API_HOST)) {
    if (!config.ALLOW_NON_LOOPBACK_BIND) {
      throw new Error(
        `Refusing to bind API to non-loopback host "${config.API_HOST}" without ALLOW_NON_LOOPBACK_BIND=true.`
      );
    }
    if (!config.OWNER_API_TOKEN) {
      throw new Error(
        'Refusing to bind API to non-loopback host without OWNER_API_TOKEN (min 32 chars).'
      );
    }
    if (config.ALLOW_LOCAL_TARGETS) {
      throw new Error(
        'Refusing to bind API to non-loopback host with ALLOW_LOCAL_TARGETS=true (SSRF risk).'
      );
    }
  }

  if (config.MAX_BODY_BYTES > config.HARD_MAX_BODY_BYTES) {
    throw new Error('MAX_BODY_BYTES cannot exceed HARD_MAX_BODY_BYTES');
  }

  return Object.freeze(config);
}
