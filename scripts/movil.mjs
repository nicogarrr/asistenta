import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const env = { ...process.env };
try {
  const local = parseEnv(readFileSync('.env', 'utf8'));
  for (const key of ['PA_MOVIL_PUENTE_TOKEN', 'STARDIVE_IPHONE', 'ANDROID_SERIAL', 'ADB']) {
    if (!env[key] && local[key]) {
      env[key] = local[key];
    }
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const puenteArgs = ['-X', 'utf8', 'deploy/stardive/windows/puente.py', ...process.argv.slice(2)];

function lanzar(comando, args, permitirReintentoPy) {
  const child = spawn(comando, args, { stdio: 'inherit', env });
  child.on('error', (error) => {
    if (permitirReintentoPy && error?.code === 'ENOENT') {
      lanzar('py', ['-3', ...puenteArgs], false);
      return;
    }
    console.error(
      process.platform === 'win32'
        ? 'No se pudo iniciar Python 3.10+ (probado python y py -3). Revisa la instalación de Python.'
        : 'No se pudo iniciar Python 3.10+. Revisa el PATH.',
    );
    process.exitCode = 1;
  });
  child.on('exit', (code) => {
    process.exitCode = code ?? 1;
  });
}

lanzar(
  process.platform === 'win32' ? 'python' : 'python3',
  puenteArgs,
  process.platform === 'win32',
);
