import { validateDestinationUrl } from '../security/destinationPolicy.js';
import { AppError } from '../app.js';

function mapProject(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    upstreamBaseUrl: row.upstream_base_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEnvironment(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    baseUrl: row.base_url,
    isDefault: row.is_default,
    createdAt: row.created_at,
  };
}

function mapRule(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    selector: row.selector,
    replacement: row.replacement,
    enabled: row.enabled,
    createdAt: row.created_at,
  };
}

export async function createProject(pool, config, input) {
  const check = await validateDestinationUrl(input.upstreamBaseUrl, {
    allowLocalTargets: config.ALLOW_LOCAL_TARGETS,
  });
  if (!check.ok) {
    throw new AppError(422, check.code, check.message);
  }

  const normalizedUrl = check.url.origin + check.url.pathname.replace(/\/+$/, '');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const projRes = await client.query(
      `INSERT INTO projects (name, description, upstream_base_url)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [input.name, input.description ?? null, normalizedUrl]
    );
    const project = projRes.rows[0];

    await client.query(
      `INSERT INTO environments (project_id, name, base_url, is_default)
       VALUES ($1, $2, $3, true)`,
      [project.id, 'default', normalizedUrl]
    );

    await client.query('COMMIT');
    return mapProject(project);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function listProjects(pool) {
  const res = await pool.query('SELECT * FROM projects ORDER BY created_at DESC, id DESC');
  return res.rows.map(mapProject);
}

export async function getProjectById(pool, projectId) {
  const res = await pool.query('SELECT * FROM projects WHERE id = $1', [projectId]);
  if (res.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }
  return mapProject(res.rows[0]);
}

export async function updateProject(pool, config, projectId, input) {
  let normalizedUrl;
  if (input.upstreamBaseUrl !== undefined) {
    const check = await validateDestinationUrl(input.upstreamBaseUrl, {
      allowLocalTargets: config.ALLOW_LOCAL_TARGETS,
    });
    if (!check.ok) {
      throw new AppError(422, check.code, check.message);
    }
    normalizedUrl = check.url.origin + check.url.pathname.replace(/\/+$/, '');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
    if (existing.rowCount === 0) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
    }

    const row = existing.rows[0];
    const nextName = input.name ?? row.name;
    const nextDesc = input.description !== undefined ? input.description : row.description;
    const nextUrl = normalizedUrl ?? row.upstream_base_url;

    const updated = await client.query(
      `UPDATE projects
       SET name = $2, description = $3, upstream_base_url = $4, updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [projectId, nextName, nextDesc, nextUrl]
    );

    if (normalizedUrl !== undefined) {
      await client.query(
        `UPDATE environments
         SET base_url = $2
         WHERE project_id = $1 AND is_default = true`,
        [projectId, normalizedUrl]
      );
    }

    await client.query('COMMIT');
    return mapProject(updated.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteProject(pool, projectId) {
  const res = await pool.query('DELETE FROM projects WHERE id = $1 RETURNING id', [projectId]);
  if (res.rowCount === 0) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }
}

export async function listRedactionRules(pool, projectId) {
  await getProjectById(pool, projectId);
  const res = await pool.query(
    'SELECT * FROM redaction_rules WHERE project_id = $1 ORDER BY created_at ASC, id ASC',
    [projectId]
  );
  return res.rows.map(mapRule);
}

export async function replaceRedactionRules(pool, projectId, rules) {
  await getProjectById(pool, projectId);
  const seen = new Set();
  for (const r of rules) {
    const key = `${r.kind}:${r.kind === 'header' ? r.selector.toLowerCase() : r.selector}`;
    if (seen.has(key)) {
      throw new AppError(400, 'DUPLICATE_RULE', `Duplicate redaction rule for ${r.selector}`);
    }
    seen.add(key);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM redaction_rules WHERE project_id = $1', [projectId]);
    const inserted = [];
    for (const r of rules) {
      const selector = r.kind === 'header' ? r.selector.toLowerCase() : r.selector;
      const res = await client.query(
        `INSERT INTO redaction_rules (project_id, kind, selector, replacement, enabled)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [projectId, r.kind, selector, r.replacement ?? '[REDACTED]', r.enabled ?? true]
      );
      inserted.push(mapRule(res.rows[0]));
    }
    await client.query('COMMIT');
    return inserted;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function listEnvironments(pool, projectId) {
  await getProjectById(pool, projectId);
  const res = await pool.query(
    'SELECT * FROM environments WHERE project_id = $1 ORDER BY is_default DESC, created_at ASC',
    [projectId]
  );
  return res.rows.map(mapEnvironment);
}

export async function createEnvironment(pool, config, projectId, input) {
  await getProjectById(pool, projectId);
  const check = await validateDestinationUrl(input.baseUrl, {
    allowLocalTargets: config.ALLOW_LOCAL_TARGETS,
  });
  if (!check.ok) {
    throw new AppError(422, check.code, check.message);
  }
  const normalizedUrl = check.url.origin + check.url.pathname.replace(/\/+$/, '');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (input.isDefault) {
      await client.query(
        'UPDATE environments SET is_default = false WHERE project_id = $1 AND is_default = true',
        [projectId]
      );
    }
    const res = await client.query(
      `INSERT INTO environments (project_id, name, base_url, is_default)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [projectId, input.name, normalizedUrl, Boolean(input.isDefault)]
    );
    await client.query('COMMIT');
    return mapEnvironment(res.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      throw new AppError(409, 'ENVIRONMENT_EXISTS', 'An environment with that name already exists');
    }
    throw err;
  } finally {
    client.release();
  }
}
