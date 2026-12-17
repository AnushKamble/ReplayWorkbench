import { startFixtureServer } from './server.js';

const host = process.env.FIXTURE_HOST || '127.0.0.1';
const v1Port = Number(process.env.FIXTURE_V1_PORT || '4011');
const v2Port = Number(process.env.FIXTURE_V2_PORT || '4012');

const v1 = await startFixtureServer({ host, port: v1Port, mode: 'v1' });
const v2 = await startFixtureServer({ host, port: v2Port, mode: 'v2' });

console.log(
  JSON.stringify({
    event: 'fixtures_started',
    v1: v1.baseUrl,
    v2: v2.baseUrl,
    synthetic: true,
  })
);

async function shutdown() {
  await Promise.all([v1.close(), v2.close()]);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
