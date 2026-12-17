const SENSITIVE_LOG_KEYS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'body',
  'requestbody',
  'responsebody',
  'password',
  'secret',
  'token',
  'apikey',
  'api_key',
  'x-capture-token',
  'owner_api_token',
]);

/**
 * Strips any accidental sensitive keys before structured logging.
 * Never logs request/response bodies or secret-bearing headers.
 */
export function sanitizeLogFields(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeLogFields);

  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_LOG_KEYS.has(k.toLowerCase())) {
      out[k] = '[OMITTED]';
    } else if (v && typeof v === 'object') {
      out[k] = sanitizeLogFields(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function createLogger(service = 'api', sink = console.log) {
  function log(level, event, fields = {}) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      service,
      event,
      ...sanitizeLogFields(fields),
    };
    sink(JSON.stringify(entry));
  }

  return {
    info: (event, fields) => log('info', event, fields),
    warn: (event, fields) => log('warn', event, fields),
    error: (event, fields) => log('error', event, fields),
  };
}
