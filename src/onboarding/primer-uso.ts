/**
 * Primer uso guiado (tras flag, apagado por defecto): convierte la lista de
 * comprobaciones de `pa iniciar` en los pasos que faltan, en orden y en
 * castellano llano, sin crear cuentas nuevas y sin pedir ningún secreto por
 * el chat.
 *
 * No sustituye a la puerta de permisos (`src/permissions.ts`) ni al vault
 * (`src/vault.ts`): los explica en el momento en que la persona arranca por
 * primera vez. La regla que se enseña aquí es la que ya impone la puerta:
 * una acción sensible o un pago siempre pasa por tarjeta de aprobación y
 * solo admite «una vez» o «denegar», nunca «por ahora» ni «siempre»; y un
 * secreto se usa por nombre (`secret_key`), de modo que el modelo nunca ve
 * su valor.
 */
import { envSwitch } from '../env-flags.js';
import type { PreflightCheck } from '../preflight.js';

/** Interruptor del primer uso guiado. Apagado salvo que se ponga a 1. */
export const FLAG_ONBOARDING_GUIADO = 'PA_ONBOARDING_GUIADO';

export function onboardingGuiadoOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return envSwitch(env[FLAG_ONBOARDING_GUIADO], false);
}

/**
 * Decisiones admisibles ante una tarjeta sensible o de pago. «session» y
 * «always» quedan fuera a propósito: cada pago y cada uso de un secreto se
 * aprueba en el momento, con la acción exacta delante.
 */
export type DecisionSensible = 'once' | 'deny';

export function decisionSensiblePermitida(decision: string): decision is DecisionSensible {
  return decision === 'once' || decision === 'deny';
}

export interface PasoPrimerUso {
  id: 'vault' | 'modelo' | 'telegram' | 'dueno' | 'aprobaciones';
  titulo: string;
  queHacer: string;
}

const PASO_APROBACIONES: PasoPrimerUso = {
  id: 'aprobaciones',
  titulo: 'Aprobaciones y pagos',
  queHacer:
    'Antes de una acción sensible o un pago verás siempre una tarjeta con la acción exacta: ' +
    'solo puedes aprobarla una vez o denegarla, nunca dejarla aprobada para siempre. ' +
    'Las contraseñas viven en la caja fuerte y se usan por nombre, así que el modelo nunca ve su valor.',
};

/**
 * Pasos pendientes según las comprobaciones de arranque. Solo mira el id y
 * el estado de cada comprobación: nunca copia su detalle, que puede llevar
 * datos del dueño, a la guía.
 */
export function pasosPrimerUso(checks: readonly PreflightCheck[]): PasoPrimerUso[] {
  const estado = (id: string) => checks.find((c) => c.id === id)?.status;
  const pasos: PasoPrimerUso[] = [];
  if (estado('vault') === 'fallo') {
    pasos.push({
      id: 'vault',
      titulo: 'Crea tu caja fuerte (vault)',
      queHacer:
        'Guarda cada secreto con `pa vault set-stdin <clave>`: te lo pide sin que se vea y no queda ' +
        'en el historial. Nunca pegues una contraseña o una clave en el chat.',
    });
  }
  if (estado('modelo') === 'fallo') {
    pasos.push({
      id: 'modelo',
      titulo: 'Guarda la clave del modelo',
      queHacer:
        'Es lo único de pago y va en la caja fuerte, como el resto de secretos: ' +
        '`pa vault set-stdin provider:apiKey`. No se crea ninguna cuenta nueva por ti.',
    });
  }
  if (estado('telegram') === 'fallo') {
    pasos.push({
      id: 'telegram',
      titulo: 'Conecta tu bot de Telegram',
      queHacer:
        'Usa el bot que ya tengas: guarda su token en la caja fuerte con ' +
        '`pa vault set-stdin telegram:botToken` y vuelve a ejecutar `pa iniciar --solo-comprobar`.',
    });
  }
  const dueno = estado('dueno');
  if (dueno === 'fallo' || dueno === 'aviso') {
    pasos.push({
      id: 'dueno',
      titulo: 'Di quién es el dueño',
      queHacer:
        'Escribe a tu bot en privado y sigue la pista que te dé `pa iniciar`: solo tu chat privado ' +
        'puede aprobar acciones sensibles.',
    });
  }
  pasos.push(PASO_APROBACIONES);
  return pasos;
}

/** La guía tal como se pinta tras la lista de comprobaciones de `pa iniciar`. */
export function renderPrimerUso(checks: readonly PreflightCheck[]): string {
  const pasos = pasosPrimerUso(checks);
  const lineas = ['Primer uso guiado (no se crea ninguna cuenta nueva):'];
  pasos.forEach((paso, i) => {
    lineas.push(`  ${i + 1}. ${paso.titulo}. ${paso.queHacer}`);
  });
  if (pasos.length === 1) {
    lineas.push('  Todo lo demás ya está listo: arranca con `pa iniciar`.');
  }
  return `${lineas.join('\n')}\n`;
}
