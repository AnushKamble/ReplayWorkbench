import crypto from 'node:crypto';
import { AppError } from '../app.js';
import { validateDestinationUrl } from '../security/destinationPolicy.js';
import { decodeBodyForView, decodeCursor, encodeCursor } from './captureService.js';
import { compareCaptureAndReplay, evaluateAssertions } from './comparisonService.js';

export function computeReplayFingerprint(captureId, environmentId) {
  return crypto
    .createHash('sha256')
    .update(`${captureId}:${environmentId || 'default'}`)
    .digest('hex');
}

function mapReplayJob(row) {
  return {
    id: row.id,
    captureId: row.capture_id,
    environmentId: row.environment_id,
    idempotencyKey: row.idempotency_key,
    state: row.state,
    attempt: row.attempt,
    leaseUntil: row.lease_until,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    errorCode: row.error_code,
    createdAt: row.created_at,
  };
}

function mapReplayResult(row) {
  if (!row) return null;
  return {
    id: row.id,
    replayJobId: row.replay_job_id,
    status: row.status,
    safeHeaders: row.safe_headers,
    bodySha256: row.body_sha256,
    bodyBytes: row.body_bytes,
    bodyState: row.body_state,
    body: decodeBodyForView(row.body, row.body_state, row.safe_headers),
    durationMs: row.duration_ms,
    outcome: row.outcome,
    createdAt: row.created_at,
  };
}

function mapAssertion(row) {
  return {
    id: row.id,
    captureId: row.capture_id,
    kind: row.kind,
    selector: row.selector,
    expected: row.expected,
    createdAt: row.created_at,
  };
}

export async function enqueueReplay(pool, config, { captureId, environmentId, idempotencyKey }) {
  const capRes = await pool.query(
    'SELECT id, project_id, request_body_state FROM captures WHERE id = $1',
    [captureId]
  );
  if (capRes.rowCount === 0) {
    throw new AppError(404, 'CAPTURE_NOT_FOUND', 'Capture not found');
  }
  const capture = capRes.rows[0];

  if (capture.request_body_state === 'unparseable_discarded') {
    throw new AppError(
      422,
      'UNREPLAYABLE_CAPTURE',
      'Capture request body was discarded due to malformed JSON and cannot be replayed'
    );
  }

  let envRow;
  if (environmentId) {
    const envRes = await pool.query(
      'SELECT * FROM environments WHERE id = $1 AND project_id = $2',
      [environmentId, capture.project_id]
    );
    if (envRes.rowCount === 0) {
      throw new AppError(404, 'ENVIRONMENT_NOT_FOUND', 'Environment not found for this project');
    }
    envRow = envRes.rows[0];
  } else {
    const envRes = await pool.query(
      'SELECT * FROM environments WHERE project_id = $1 AND is_default = true LIMIT 1',
      [capture.project_id]
    );
    if (envRes.rowCount === 0) {
      throw new AppError(404, 'ENVIRONMENT_NOT_FOUND', 'No default environment configured');
    }
    envRow = envRes.rows[0];
  }

  const policy = await validateDestinationUrl(envRow.base_url, {
    allowLocalTargets: config.ALLOW_LOCAL_TARGETS,
  });
  if (!policy.ok) {
    throw new AppError(422, policy.code, policy.message);
  }

  const fingerprint = computeReplayFingerprint(captureId, envRow.id);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Check existing idempotency record first
    const existingRes = await client.query(
      'SELECT * FROM replay_jobs WHERE capture_id = $1 AND idempotency_key = $2',
      [captureId, idempotencyKey]
    );
    if (existingRes.rowCount > 0) {
      const existing = existingRes.rows[0];
      if (existing.request_fingerprint !== fingerprint) {
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key was already used with a different replay target'
        );
      }
      await client.query('COMMIT');
      return { replay: mapReplayJob(existing), created: false };
    }

    // Enforce global queue cap
    const globalCountRes = await client.query(
      "SELECT count(*)::int AS cnt FROM replay_jobs WHERE state IN ('queued', 'running')"
    );
    if (globalCountRes.rows[0].cnt >= config.MAX_QUEUED_JOBS) {
      throw new AppError(429, 'QUEUE_FULL', 'Replay queue is at capacity');
    }

    // Enforce single active replay per capture
    const captureActiveRes = await client.query(
      "SELECT count(*)::int AS cnt FROM replay_jobs WHERE capture_id = $1 AND state IN ('queued', 'running')",
      [captureId]
    );
    if (captureActiveRes.rows[0].cnt >= 1) {
      throw new AppError(
        429,
        'REPLAY_IN_PROGRESS',
        'A replay job for this capture is already queued or running'
      );
    }

    const insertRes = await client.query(
      `INSERT INTO replay_jobs (capture_id, environment_id, idempotency_key, request_fingerprint, state)
       VALUES ($1, $2, $3, $4, 'queued')
       ON CONFLICT (capture_id, idempotency_key) DO NOTHING
       RETURNING *`,
      [captureId, envRow.id, idempotencyKey, fingerprint]
    );

    if (insertRes.rowCount === 0) {
      const racedRes = await client.query(
        'SELECT * FROM replay_jobs WHERE capture_id = $1 AND idempotency_key = $2',
        [captureId, idempotencyKey]
      );
      const raced = racedRes.rows[0];
      if (raced.request_fingerprint !== fingerprint) {
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key was already used with a different replay target'
        );
      }
      await client.query('COMMIT');
      return { replay: mapReplayJob(raced), created: false };
    }

    await client.query('COMMIT');
    return { replay: mapReplayJob(insertRes.rows[0]), created: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getReplayDetail(pool, replayId) {
  const jobRes = await pool.query('SELECT * FROM replay_jobs WHERE id = $1', [replayId]);
  if (jobRes.rowCount === 0) {
    throw new AppError(404, 'REPLAY_NOT_FOUND', 'Replay job not found');
  }
  const job = jobRes.rows[0];

  const [capRes, resultRes, assertionsRes] = await Promise.all([
    pool.query('SELECT * FROM captures WHERE id = $1', [job.capture_id]),
    pool.query('SELECT * FROM replay_results WHERE replay_job_id = $1', [replayId]),
    pool.query('SELECT * FROM assertions WHERE capture_id = $1 ORDER BY created_at ASC', [
      job.capture_id,
    ]),
  ]);

  const resultRow = resultRes.rows[0] || null;
  const captureRow = capRes.rows[0];
  const assertions = assertionsRes.rows;

  let comparison = null;
  let assertionOutcomes = null;
  if (resultRow && captureRow) {
    comparison = compareCaptureAndReplay(captureRow, resultRow);
    assertionOutcomes = evaluateAssertions(assertions, resultRow);
  }

  return {
    replay: mapReplayJob(job),
    result: mapReplayResult(resultRow),
    comparison,
    assertions: assertionOutcomes,
  };
}

export async function listReplaysForCapture(pool, captureId, { limit = 25, cursor } = {}) {
  const capRes = await pool.query('SELECT id FROM captures WHERE id = $1', [captureId]);
  if (capRes.rowCount === 0) {
    throw new AppError(404, 'CAPTURE_NOT_FOUND', 'Capture not found');
  }

  const params = [captureId];
  let cursorClause = '';
  if (cursor) {
    const decoded = decodeCursor(cursor);
    params.push(decoded.createdAt, decoded.id);
    cursorClause = `AND (created_at, id) < ($2::timestamptz, $3::uuid)`;
  }

  params.push(limit + 1);
  const res = await pool.query(
    `SELECT * FROM replay_jobs
     WHERE capture_id = $1 ${cursorClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length}`,
    params
  );

  const hasMore = res.rows.length > limit;
  const pageRows = hasMore ? res.rows.slice(0, limit) : res.rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    items: pageRows.map(mapReplayJob),
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow.created_at, lastRow.id) : null,
  };
}

export async function createAssertion(pool, captureId, input) {
  const capRes = await pool.query('SELECT id FROM captures WHERE id = $1', [captureId]);
  if (capRes.rowCount === 0) {
    throw new AppError(404, 'CAPTURE_NOT_FOUND', 'Capture not found');
  }

  const res = await pool.query(
    `INSERT INTO assertions (capture_id, kind, selector, expected)
     VALUES ($1, $2, $3, $4::jsonb)
     RETURNING *`,
    [
      captureId,
      input.kind,
      input.kind === 'json_path_equals' ? input.selector : null,
      JSON.stringify(input.expected),
    ]
  );
  return mapAssertion(res.rows[0]);
}

export async function listAssertions(pool, captureId) {
  const capRes = await pool.query('SELECT id FROM captures WHERE id = $1', [captureId]);
  if (capRes.rowCount === 0) {
    throw new AppError(404, 'CAPTURE_NOT_FOUND', 'Capture not found');
  }
  const res = await pool.query(
    'SELECT * FROM assertions WHERE capture_id = $1 ORDER BY created_at ASC',
    [captureId]
  );
  return res.rows.map(mapAssertion);
}

export async function deleteAssertion(pool, assertionId) {
  const res = await pool.query('DELETE FROM assertions WHERE id = $1 RETURNING id', [assertionId]);
  if (res.rowCount === 0) {
    throw new AppError(404, 'ASSERTION_NOT_FOUND', 'Assertion not found');
  }
}
