import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const env = { ...process.env };
try {
  const local = parseEnv(readFileSync('.env', 'utf8'));
  env.PA_MOVIL_PUENTE_TOKEN ||= local.PA_MOVIL_PUENTE_TOKEN || '';
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const python = process.platform === 'win32' ? 'python' : 'python3';
const child = spawn(
  python,
  ['-X', 'utf8', 'deploy/stardive/windows/puente.py', ...process.argv.slice(2)],
  { stdio: 'inherit', env },
);
child.on('error', () => {
  console.error('No se pudo iniciar Python 3.10+. Revisa el PATH.');
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
