import fs from 'node:fs';
import path from 'node:path';
import { createPool } from '../../api/src/db/pool.js';
import { createLogger } from '../../api/src/lib/logger.js';
import { loadWorkerConfig } from './config/env.js';
import { startWorker } from './jobs/workerLoop.js';

const rootEnv = path.resolve(process.cwd(), '../../.env');
if (fs.existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
} else if (fs.existsSync('.env')) {
  process.loadEnvFile('.env');
}

const logger = createLogger('worker');
const config = loadWorkerConfig();
const pool = createPool(config.DATABASE_URL);

const handle = startWorker({ config, pool, logger });
logger.info('worker_started', {
  concurrency: config.WORKER_CONCURRENCY,
  leaseSeconds: config.WORKER_LEASE_SECONDS,
});

async function shutdown(signal) {
  logger.info('worker_stopping', { signal });
  await handle.stop();
  await pool.end();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
