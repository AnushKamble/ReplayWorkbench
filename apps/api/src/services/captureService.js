import { AppError } from '../app.js';

export function encodeCursor(createdAt, id) {
  const payload = JSON.stringify({
    c: createdAt instanceof Date ? createdAt.toISOString() : String(createdAt),
    i: id,
  });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

export function decodeCursor(cursorStr) {
  try {
    const raw = Buffer.from(cursorStr, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.c !== 'string' || typeof parsed.i !== 'string') {
      throw new Error('Invalid cursor structure');
    }
    const d = new Date(parsed.c);
    if (Number.isNaN(d.getTime())) {
      throw new Error('Invalid cursor timestamp');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.i)) {
      throw new Error('Invalid cursor id');
    }
    return { createdAt: d.toISOString(), id: parsed.i };
  } catch {
    throw new AppError(400, 'INVALID_CURSOR', 'Pagination cursor is invalid');
  }
}

export function decodeBodyForView(bodyBuf, bodyState, headers = {}) {
  if (!bodyBuf || bodyState === 'empty' || bodyState === 'unavailable' || bodyState === 'unparseable_discarded' || bodyState === 'truncated') {
    return null;
  }
  if (bodyState === 'binary') {
    return { encoding: 'binary', preview: `[binary payload: ${bodyBuf.length} bytes]` };
  }
  const text = bodyBuf.toString('utf8');
  const contentType = String(headers['content-type'] || '').toLowerCase();
  if (contentType.includes('application/json') || contentType.includes('+json')) {
    try {
      return { encoding: 'json', json: JSON.parse(text), text };
    } catch {
      return { encoding: 'text', text };
    }
  }
  return { encoding: 'text', text };
}

function mapCaptureSummary(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    method: row.method,
    normalizedPathQuery: row.normalized_path_query,
    responseStatus: row.response_status,
    durationMs: row.duration_ms,
    outcome: row.outcome,
    requestBodyBytes: row.request_body_bytes,
    requestBodyState: row.request_body_state,
    responseBodyBytes: row.response_body_bytes,
    responseBodyState: row.response_body_state,
    createdAt: row.created_at,
  };
}

function mapCaptureDetail(row) {
  return {
    ...mapCaptureSummary(row),
    safeRequestHeaders: row.safe_request_headers,
    requestBodySha256: row.request_body_sha256,
    requestBody: decodeBodyForView(row.request_body, row.request_body_state, row.safe_request_headers),
    safeResponseHeaders: row.safe_response_headers,
    responseBodySha256: row.response_body_sha256,
    responseBody: decodeBodyForView(row.response_body, row.response_body_state, row.safe_response_headers),
  };
}

export async function listCaptures(pool, projectId, query) {
  const projRes = await pool.query('SELECT id FROM projects WHERE id = $1', [projectId]);
  if (projRes.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  const conditions = ['project_id = $1'];
  const params = [projectId];

  if (query.method) {
    params.push(query.method);
    conditions.push(`method = $${params.length}`);
  }
  if (query.status !== undefined) {
    params.push(query.status);
    conditions.push(`response_status = $${params.length}`);
  }
  if (query.from) {
    params.push(query.from);
    conditions.push(`created_at >= $${params.length}`);
  }
  if (query.to) {
    params.push(query.to);
    conditions.push(`created_at <= $${params.length}`);
  }
  if (query.q) {
    params.push(`%${query.q}%`);
    conditions.push(`normalized_path_query ILIKE $${params.length}`);
  }
  if (query.cursor) {
    const decoded = decodeCursor(query.cursor);
    params.push(decoded.createdAt);
    const tsIdx = params.length;
    params.push(decoded.id);
    const idIdx = params.length;
    conditions.push(`(created_at, id) < ($${tsIdx}::timestamptz, $${idIdx}::uuid)`);
  }

  const limit = query.limit ?? 25;
  params.push(limit + 1);
  const limitIdx = params.length;

  const sql = `
    SELECT id, project_id, method, normalized_path_query, response_status, duration_ms, outcome,
           request_body_bytes, request_body_state, response_body_bytes, response_body_state, created_at
    FROM captures
    WHERE ${conditions.join(' AND ')}
    ORDER BY created_at DESC, id DESC
    LIMIT $${limitIdx}
  `;

  const res = await pool.query(sql, params);
  const hasMore = res.rows.length > limit;
  const pageRows = hasMore ? res.rows.slice(0, limit) : res.rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    items: pageRows.map(mapCaptureSummary),
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow.created_at, lastRow.id) : null,
  };
}

export async function getCaptureById(pool, captureId) {
  const res = await pool.query('SELECT * FROM captures WHERE id = $1', [captureId]);
  if (res.rowCount === 0) {
    throw new AppError(404, 'CAPTURE_NOT_FOUND', 'Capture not found');
  }
  return mapCaptureDetail(res.rows[0]);
}

export async function deleteCapture(pool, captureId) {
  const res = await pool.query('DELETE FROM captures WHERE id = $1 RETURNING id', [captureId]);
  if (res.rowCount === 0) {
    throw new AppError(404, 'CAPTURE_NOT_FOUND', 'Capture not found');
  }
}
