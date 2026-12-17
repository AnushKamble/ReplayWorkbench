import crypto from 'node:crypto';
import { JSON_PATH_SELECTOR_REGEX } from '@replayworkbench/contracts';
import { sanitizeHeaders } from './headers.js';

/**
 * Parses a supported JSON path selector into path tokens.
 * E.g. "$.user.tokens[0].secret" -> ['user', 'tokens', 0, 'secret']
 */
export function parseJsonPathSelector(selector) {
  if (!JSON_PATH_SELECTOR_REGEX.test(selector)) {
    throw new Error(`Unsupported JSON path selector: ${selector}`);
  }
  const body = selector.slice(2); // strip "$."
  const tokens = [];
  for (const segment of body.split('.')) {
    const match = /^([a-zA-Z0-9_-]+)((?:\[[0-9]+\])*)$/.exec(segment);
    if (!match) {
      throw new Error(`Invalid segment in JSON path selector: ${segment}`);
    }
    tokens.push(match[1]);
    if (match[2]) {
      const indices = match[2].match(/\[([0-9]+)\]/g) || [];
      for (const idx of indices) {
        tokens.push(Number(idx.slice(1, -1)));
      }
    }
  }
  return tokens;
}

export function applyJsonPathRedaction(obj, selector, replacement = '[REDACTED]') {
  const tokens = parseJsonPathSelector(selector);
  if (tokens.length === 0 || obj === null || typeof obj !== 'object') {
    return obj;
  }

  let current = obj;
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const token = tokens[i];
    if (current === null || typeof current !== 'object' || !(token in current)) {
      return obj;
    }
    current = current[token];
  }

  const last = tokens[tokens.length - 1];
  if (current !== null && typeof current === 'object' && last in current) {
    current[last] = replacement;
  }
  return obj;
}

export function isJsonContentType(contentType = '') {
  const lower = String(contentType).toLowerCase();
  return lower.includes('application/json') || lower.includes('+json');
}

export function isBinaryContentType(contentType = '') {
  const lower = String(contentType).toLowerCase().split(';')[0].trim();
  if (!lower) return false;
  if (lower.startsWith('text/')) return false;
  if (isJsonContentType(lower)) return false;
  if (lower === 'application/x-www-form-urlencoded' || lower === 'application/xml') return false;
  return (
    lower.startsWith('image/') ||
    lower.startsWith('audio/') ||
    lower.startsWith('video/') ||
    lower === 'application/octet-stream' ||
    lower === 'application/pdf' ||
    lower === 'application/zip'
  );
}

/**
 * Redacts headers and body in memory BEFORE persistence or logging.
 * Fail-closed for malformed JSON: discards body and marks state 'unparseable_discarded'.
 */
export function redactPayload({ headers = {}, bodyBuffer = Buffer.alloc(0), contentType, truncated = false, rules = [] }) {
  const safeHeaders = sanitizeHeaders(headers, rules);
  const effectiveContentType = contentType ?? safeHeaders['content-type'] ?? '';

  if (truncated) {
    return {
      safeHeaders,
      body: null,
      bodySha256: null,
      bodyBytes: bodyBuffer.length,
      bodyState: 'truncated',
    };
  }

  if (!bodyBuffer || bodyBuffer.length === 0) {
    return {
      safeHeaders,
      body: null,
      bodySha256: null,
      bodyBytes: 0,
      bodyState: 'empty',
    };
  }

  if (isBinaryContentType(effectiveContentType)) {
    const sha = crypto.createHash('sha256').update(bodyBuffer).digest('hex');
    return {
      safeHeaders,
      body: bodyBuffer,
      bodySha256: sha,
      bodyBytes: bodyBuffer.length,
      bodyState: 'binary',
    };
  }

  const jsonRules = rules.filter((r) => r.kind === 'json_path' && r.enabled !== false);
  const text = bodyBuffer.toString('utf8');
  const looksJson = isJsonContentType(effectiveContentType) || text.trimStart().startsWith('{') || text.trimStart().startsWith('[');

  if (looksJson) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Fail-closed: never persist unparseable JSON that might contain unredacted secrets
      return {
        safeHeaders,
        body: null,
        bodySha256: null,
        bodyBytes: 0,
        bodyState: 'unparseable_discarded',
      };
    }

    for (const rule of jsonRules) {
      applyJsonPathRedaction(parsed, rule.selector, rule.replacement || '[REDACTED]');
    }

    const sanitizedBuffer = Buffer.from(JSON.stringify(parsed), 'utf8');
    const sha = crypto.createHash('sha256').update(sanitizedBuffer).digest('hex');
    return {
      safeHeaders,
      body: sanitizedBuffer,
      bodySha256: sha,
      bodyBytes: sanitizedBuffer.length,
      bodyState: 'stored',
    };
  }

  const sha = crypto.createHash('sha256').update(bodyBuffer).digest('hex');
  return {
    safeHeaders,
    body: bodyBuffer,
    bodySha256: sha,
    bodyBytes: bodyBuffer.length,
    bodyState: 'stored',
  };
}
