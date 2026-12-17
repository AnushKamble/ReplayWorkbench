import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config/env.js';
import { createPool } from './db/pool.js';
import { createLogger } from './lib/logger.js';
import { buildApp } from './app.js';

const rootEnv = path.resolve(process.cwd(), '../../.env');
if (fs.existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
} else if (fs.existsSync('.env')) {
  process.loadEnvFile('.env');
}

const logger = createLogger('api');
const config = loadConfig();
const pool = createPool(config.DATABASE_URL);

const app = await buildApp({ config, pool, logger });

await app.listen({ host: config.API_HOST, port: config.API_PORT });
logger.info('api_started', { host: config.API_HOST, port: config.API_PORT });

async function shutdown(signal) {
  logger.info('api_stopping', { signal });
  await app.close();
  await pool.end();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
