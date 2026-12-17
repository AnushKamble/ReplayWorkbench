import { parseJsonPathSelector } from '../security/redaction.js';

const DEFAULT_HEADER_ALLOWLIST = ['content-type'];
const MAX_DIFF_ITEMS = 100;
const MAX_TEXT_PREVIEW = 4096;

function safeParseJson(buf, headers = {}) {
  if (!buf || buf.length === 0) return { ok: false };
  const ct = String(headers['content-type'] || '').toLowerCase();
  const text = buf.toString('utf8');
  if (!ct.includes('json') && !text.trimStart().startsWith('{') && !text.trimStart().startsWith('[')) {
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function diffJsonValues(before, after, path = '$', diffs = []) {
  if (diffs.length >= MAX_DIFF_ITEMS) return diffs;
  if (Object.is(before, after)) return diffs;

  if (
    before === null ||
    after === null ||
    typeof before !== 'object' ||
    typeof after !== 'object' ||
    Array.isArray(before) !== Array.isArray(after)
  ) {
    diffs.push({ path, kind: 'changed', before, after });
    return diffs;
  }

  if (Array.isArray(before)) {
    const maxLen = Math.max(before.length, after.length);
    for (let i = 0; i < maxLen && diffs.length < MAX_DIFF_ITEMS; i += 1) {
      const itemPath = `${path}[${i}]`;
      if (i >= before.length) {
        diffs.push({ path: itemPath, kind: 'added', before: undefined, after: after[i] });
      } else if (i >= after.length) {
        diffs.push({ path: itemPath, kind: 'removed', before: before[i], after: undefined });
      } else {
        diffJsonValues(before[i], after[i], itemPath, diffs);
      }
    }
    return diffs;
  }

  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of [...keys].sort()) {
    if (diffs.length >= MAX_DIFF_ITEMS) break;
    const childPath = `${path}.${key}`;
    if (!(key in before)) {
      diffs.push({ path: childPath, kind: 'added', before: undefined, after: after[key] });
    } else if (!(key in after)) {
      diffs.push({ path: childPath, kind: 'removed', before: before[key], after: undefined });
    } else {
      diffJsonValues(before[key], after[key], childPath, diffs);
    }
  }
  return diffs;
}

export function compareCaptureAndReplay(capture, result, headerAllowlist = DEFAULT_HEADER_ALLOWLIST) {
  const statusChanged = capture.response_status !== result.status;

  const headerDiffs = [];
  for (const h of headerAllowlist) {
    const key = h.toLowerCase();
    const before = capture.safe_response_headers?.[key] ?? null;
    const after = result.safe_headers?.[key] ?? null;
    if (before !== after) {
      headerDiffs.push({ header: key, before, after });
    }
  }

  let bodyComparison;
  const origBinary = capture.response_body_state === 'binary';
  const replayBinary = result.body_state === 'binary';

  if (origBinary || replayBinary) {
    const sameHash =
      Boolean(capture.response_body_sha256) &&
      capture.response_body_sha256 === result.body_sha256;
    bodyComparison = {
      mode: 'binary',
      changed: !sameHash,
      summary: sameHash ? 'Binary payloads match by SHA-256' : 'Binary payloads differ',
    };
  } else if (
    capture.response_body_state === 'unavailable' ||
    result.body_state === 'unavailable' ||
    capture.response_body_state === 'unparseable_discarded' ||
    result.body_state === 'unparseable_discarded'
  ) {
    bodyComparison = {
      mode: 'unavailable',
      changed: capture.response_body_state !== result.body_state,
      summary: `Original body state: ${capture.response_body_state}; replay body state: ${result.body_state}`,
    };
  } else {
    const origJson = safeParseJson(capture.response_body, capture.safe_response_headers);
    const replayJson = safeParseJson(result.body, result.safe_headers);

    if (origJson.ok && replayJson.ok) {
      const jsonDiffs = diffJsonValues(origJson.value, replayJson.value);
      bodyComparison = {
        mode: 'json',
        changed: jsonDiffs.length > 0,
        changedPaths: jsonDiffs,
      };
    } else {
      const beforeText = (capture.response_body ? capture.response_body.toString('utf8') : '').slice(
        0,
        MAX_TEXT_PREVIEW
      );
      const afterText = (result.body ? result.body.toString('utf8') : '').slice(0, MAX_TEXT_PREVIEW);
      bodyComparison = {
        mode: 'text',
        changed: beforeText !== afterText || capture.response_body_bytes !== result.body_bytes,
        beforeExcerpt: beforeText,
        afterExcerpt: afterText,
      };
    }
  }

  return {
    matched: !statusChanged && headerDiffs.length === 0 && !bodyComparison.changed,
    status: {
      before: capture.response_status,
      after: result.status,
      changed: statusChanged,
    },
    headers: {
      allowlist: headerAllowlist,
      changed: headerDiffs.length > 0,
      diffs: headerDiffs,
    },
    body: bodyComparison,
    latency: {
      beforeMs: capture.duration_ms,
      afterMs: result.duration_ms,
      deltaMs:
        capture.duration_ms !== null && result.duration_ms !== null
          ? result.duration_ms - capture.duration_ms
          : null,
    },
  };
}

export function extractJsonPathValue(obj, selector) {
  const tokens = parseJsonPathSelector(selector);
  let cur = obj;
  for (const token of tokens) {
    if (cur === null || typeof cur !== 'object' || !(token in cur)) {
      return { found: false, value: undefined };
    }
    cur = cur[token];
  }
  return { found: true, value: cur };
}

export function evaluateAssertions(assertions, result) {
  const parsedBody = safeParseJson(result.body, result.safe_headers);

  return assertions.map((a) => {
    if (a.kind === 'status_equals') {
      const passed = result.status === a.expected;
      return {
        id: a.id,
        kind: a.kind,
        selector: null,
        expected: a.expected,
        actual: result.status,
        passed,
      };
    }

    if (a.kind === 'json_path_equals') {
      if (!parsedBody.ok) {
        return {
          id: a.id,
          kind: a.kind,
          selector: a.selector,
          expected: a.expected,
          actual: null,
          passed: false,
          reason: 'Replay body is not valid JSON',
        };
      }
      const extracted = extractJsonPathValue(parsedBody.value, a.selector);
      const passed = extracted.found && Object.is(extracted.value, a.expected);
      return {
        id: a.id,
        kind: a.kind,
        selector: a.selector,
        expected: a.expected,
        actual: extracted.found ? extracted.value : null,
        passed,
      };
    }

    return {
      id: a.id,
      kind: a.kind,
      passed: false,
      reason: 'Unsupported assertion kind',
    };
  });
}
