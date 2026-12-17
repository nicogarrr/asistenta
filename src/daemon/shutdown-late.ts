/**
 * Subsistemas que nacen DESPUÉS de instalar el ciclo de vida del daemon.
 *
 * `installLifecycle` se instala a mitad del arranque de `serveCommand`
 * (para que una señal temprana cierre limpio), pero el vigilante, el
 * correo IDLE, la cola de atención, las descargas, las rutinas, el timer
 * de objetivos y la sesión de voz se crean miles de líneas después. Si
 * `onShutdown` los referencia directamente por su `const`, una señal
 * durante ese arranque ejecuta el apagado con constantes en TDZ
 * (ReferenceError en pleno cierre, auditoría de arquitectura 2026-12-12).
 *
 * Un slot tardío se declara antes del lifecycle, se rellena en el mismo
 * instante en que nace cada subsistema (sin `await` entre la creación y
 * el `set`) y el apagado solo para lo que ya existe: lo que aún no ha
 * nacido no tiene nada que drenar. Con el arranque completo, el orden y
 * el comportamiento del apagado son los de siempre.
 */
export interface LateSlot<T> {
  /** Registra el subsistema ya creado. Llamar sin `await` tras crearlo. */
  set(value: T): void;
  /** El subsistema, o `undefined` si la señal llegó antes de que naciera. */
  get(): T | undefined;
}

export function lateSlot<T>(): LateSlot<T> {
  let value: T | undefined;
  return {
    set(next: T): void {
      value = next;
    },
    get(): T | undefined {
      return value;
    },
  };
}
