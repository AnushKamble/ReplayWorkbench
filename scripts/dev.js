import fs from 'node:fs';
import { spawn } from 'node:child_process';

if (!fs.existsSync('.env') && fs.existsSync('.env.example')) {
  fs.copyFileSync('.env.example', '.env');
  console.log('[dev] Created .env from .env.example');
}

const isWin = process.platform === 'win32';
const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';

const services = [
  { name: 'fixtures', args: ['dev:fixtures'] },
  { name: 'api', args: ['dev:api'] },
  { name: 'worker', args: ['dev:worker'] },
  { name: 'web', args: ['dev:web'] },
];

const children = [];

function prefixStream(stream, label) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length > 0) {
        console.log(`[${label}] ${line}`);
      }
    }
  });
}

for (const svc of services) {
  const child = spawn(pnpmCmd, svc.args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWin,
  });
  prefixStream(child.stdout, svc.name);
  prefixStream(child.stderr, svc.name);
  child.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`[${svc.name}] exited with code ${code}`);
    }
  });
  children.push(child);
}

console.log('[dev] Starting fixtures, api, worker, and web (UI at http://127.0.0.1:5173)...');
console.log('[dev] Press Ctrl+C to stop all services.');

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
