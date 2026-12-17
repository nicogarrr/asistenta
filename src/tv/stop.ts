import { AsyncLocalStorage } from 'node:async_hooks';

// Cada turno conserva su propia cancelación aunque espere en la cola global.
export const tvStop = new AsyncLocalStorage<AbortSignal | undefined>();
export function checkTvStop() {
  if (tvStop.getStore()?.aborted)
    throw new Error('Orden de TV cancelada. Comprueba el estado antes de repetir.');
}
