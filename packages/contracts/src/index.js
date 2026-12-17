import { z } from 'zod';

export const PROTECTED_HEADERS = Object.freeze([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
]);

export const HOP_BY_HOP_HEADERS = Object.freeze([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export const ALLOWED_CAPTURE_METHODS = Object.freeze([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

export const REPLAY_STATES = Object.freeze([
  'queued',
  'running',
  'succeeded',
  'failed',
  'timed_out',
]);

export const TERMINAL_REPLAY_STATES = new Set(['succeeded', 'failed', 'timed_out']);

/**
 * Small documented JSON path selector grammar:
 * Must start with `$.` followed by dot-separated segments of `[a-zA-Z0-9_-]+` or `[0-9]+` array indices.
 * Examples: `$.apiKey`, `$.user.token`, `$.items[0].secret`.
 */
export const JSON_PATH_SELECTOR_REGEX = /^\$\.([a-zA-Z0-9_-]+(\[[0-9]+\])*)(\.([a-zA-Z0-9_-]+(\[[0-9]+\])*))*$/;

export const HEADER_NAME_REGEX = /^[a-z0-9-]+$/i;

export const uuidSchema = z.string().uuid();

export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  upstreamBaseUrl: z.string().trim().url().max(2048),
});

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    upstreamBaseUrl: z.string().trim().url().max(2048).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const redactionRuleInputSchema = z
  .object({
    kind: z.enum(['header', 'json_path']),
    selector: z.string().trim().min(1).max(255),
    replacement: z.string().min(1).max(64).default('[REDACTED]'),
    enabled: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.kind === 'header') {
      if (!HEADER_NAME_REGEX.test(val.selector)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['selector'],
          message: 'Header selector must contain only letters, digits, and hyphens',
        });
      }
      if (PROTECTED_HEADERS.includes(val.selector.toLowerCase())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['selector'],
          message: 'Protected headers cannot be overridden; they are always stripped',
        });
      }
    } else if (val.kind === 'json_path') {
      if (!JSON_PATH_SELECTOR_REGEX.test(val.selector)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['selector'],
          message: 'JSON path selector must match $.field.nested or $.items[0].field',
        });
      }
    }
  });

export const replaceRedactionRulesSchema = z.object({
  rules: z.array(redactionRuleInputSchema).max(100),
});

export const createEnvironmentSchema = z.object({
  name: z.string().trim().min(1).max(80),
  baseUrl: z.string().trim().url().max(2048),
  isDefault: z.boolean().optional().default(false),
});

export const listCapturesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(512).optional(),
  method: z.enum(ALLOWED_CAPTURE_METHODS).optional(),
  status: z.coerce.number().int().min(100).max(599).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  q: z.string().trim().max(200).optional(),
});

export const createReplayBodySchema = z.object({
  environmentId: uuidSchema.optional(),
});

export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\x21-\x7E]+$/, 'Idempotency-Key must be 1..128 printable ASCII characters without spaces');

export const createAssertionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('status_equals'),
    expected: z.number().int().min(100).max(599),
  }),
  z.object({
    kind: z.literal('json_path_equals'),
    selector: z.string().regex(JSON_PATH_SELECTOR_REGEX, 'Invalid JSON path selector'),
    expected: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  }),
]);

export function formatErrorEnvelope(code, message, requestId, details) {
  const err = { code, message, requestId };
  if (details !== undefined) {
    err.details = details;
  }
  return { error: err };
}
