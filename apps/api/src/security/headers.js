import { HOP_BY_HOP_HEADERS, PROTECTED_HEADERS } from '@replayworkbench/contracts';

const HOP_BY_HOP_SET = new Set(HOP_BY_HOP_HEADERS);
const PROTECTED_SET = new Set(PROTECTED_HEADERS);

/**
 * Normalizes incoming/outgoing headers into a flat lowercase map,
 * stripping hop-by-hop headers and always-protected sensitive headers.
 */
export function sanitizeHeaders(rawHeaders = {}, extraHeaderRules = []) {
  const ruleMap = new Map();
  for (const rule of extraHeaderRules) {
    if (rule.kind === 'header' && rule.enabled !== false) {
      ruleMap.set(rule.selector.toLowerCase(), rule.replacement || '[REDACTED]');
    }
  }

  const safe = {};
  for (const [rawKey, rawVal] of Object.entries(rawHeaders)) {
    const key = rawKey.toLowerCase().trim();
    if (!key) continue;
    if (HOP_BY_HOP_SET.has(key)) continue;
    if (key === 'host' || key === 'content-length' || key === 'x-capture-token') continue;

    if (PROTECTED_SET.has(key)) {
      continue;
    }

    if (ruleMap.has(key)) {
      safe[key] = ruleMap.get(key);
      continue;
    }

    if (Array.isArray(rawVal)) {
      safe[key] = rawVal.map(String).join(', ');
    } else if (rawVal !== undefined && rawVal !== null) {
      safe[key] = String(rawVal);
    }
  }
  return safe;
}

/**
 * Builds outbound headers for upstream proxy forwarding (preserves auth/cookies
 * if client sent them to upstream, but strips hop-by-hop and host).
 */
export function buildProxyForwardHeaders(rawHeaders = {}) {
  const forwarded = {};
  for (const [rawKey, rawVal] of Object.entries(rawHeaders)) {
    const key = rawKey.toLowerCase().trim();
    if (!key) continue;
    if (HOP_BY_HOP_SET.has(key)) continue;
    if (key === 'host' || key === 'content-length' || key === 'connection' || key === 'x-capture-token') continue;
    if (rawVal !== undefined && rawVal !== null) {
      forwarded[key] = Array.isArray(rawVal) ? rawVal.map(String).join(', ') : String(rawVal);
    }
  }
  return forwarded;
}

/**
 * Builds outbound headers for replay (never forwards captured auth/cookies/host/hop-by-hop).
 */
export function buildReplayHeaders(safeRequestHeaders = {}) {
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(safeRequestHeaders)) {
    const key = rawKey.toLowerCase().trim();
    if (!key) continue;
    if (HOP_BY_HOP_SET.has(key) || PROTECTED_SET.has(key) || key === 'host' || key === 'content-length') {
      continue;
    }
    if (rawVal !== undefined && rawVal !== null) {
      out[key] = String(rawVal);
    }
  }
  return out;
}
