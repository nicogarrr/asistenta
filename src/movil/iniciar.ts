import { spawn } from 'node:child_process';
import { setTimeout as pausa } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { log } from '../log.js';
import { PUENTE_URL_POR_DEFECTO, PuenteMovil, puenteActivo, puenteUrl } from './puente.js';

export async function iniciarPuenteLocal(env = process.env) {
  if (
    env.PA_STARDIVE_AUTO !== '1' ||
    !puenteActivo(env) ||
    !env.STARDIVE_IPHONE?.trim() ||
    puenteUrl(env) !== PUENTE_URL_POR_DEFECTO
  ) return;
  const puente = PuenteMovil.desdeEnv(env);
  const salud = await puente.salud();
  if (salud.ok || !salud.error?.includes('no responde en')) return;
  const script = fileURLToPath(new URL('../../deploy/stardive/windows/puente.py', import.meta.url));
  const child = spawn(process.platform === 'win32' ? 'python' : 'python3', ['-X', 'utf8', script], {
    windowsHide: true,
    stdio: 'ignore',
    env: Object.fromEntries(Object.entries(env).filter(([key]) =>
      /^(path|systemroot|userprofile|home|localappdata|appdata|temp|tmp|PA_MOVIL_PUENTE_TOKEN|STARDIVE_IPHONE)$/i.test(key))),
  });
  const cerrar = () => child.kill();
  process.once('exit', cerrar);
  child.once('error', () => log.warn('Stardive: no se pudo lanzar Python'));
  child.once('close', () => process.off('exit', cerrar));
  child.unref();
  for (let i = 0; i < 15 && child.exitCode === null; i++) {
    await pausa(200);
    if ((await puente.salud(AbortSignal.timeout(500))).backends.includes('iphone')) {
      log.info('Stardive: puente local del iPhone listo');
      return;
    }
  }
  log.warn('Stardive: el puente del iPhone no confirmó el arranque');
}
