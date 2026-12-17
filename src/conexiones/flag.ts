/**
 * Interruptor de los conectores reales (PA_CONECTORES_REALES), en su propio
 * módulo para que drive.ts/mensajeria.ts no importen reales.ts (que los
 * importa a ellos: era un ciclo nuevo detectado por qa/arquitectura.mjs).
 */
import { ConexionDenegada } from './ficha.js';

export const FLAG_CONECTORES_REALES = 'PA_CONECTORES_REALES';

/** Interruptor de seguridad: solo el valor exacto `1` enciende; todo lo demás apaga. */
export function conectoresRealesActivos(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[FLAG_CONECTORES_REALES] === '1';
}

export function exigirConectoresReales(
  env: Record<string, string | undefined> = process.env,
): void {
  if (!conectoresRealesActivos(env)) {
    throw new ConexionDenegada(
      'Los conectores reales están apagados (PA_CONECTORES_REALES no vale 1): no leo ni propongo nada.',
    );
  }
}
