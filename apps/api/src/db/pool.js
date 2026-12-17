import pg from 'pg';

const { Pool } = pg;

export function createPool(connectionString) {
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
}

export async function checkDbHealth(pool) {
  try {
    await pool.query('SELECT 1');
    return { ok: true };
  } catch (err) {
    return { ok: false, code: err.code || 'DB_UNAVAILABLE' };
  }
}
