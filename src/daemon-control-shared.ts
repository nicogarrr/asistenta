/**
 * Contrato compartido del control local del daemon (Linux y Windows).
 *
 * Vive fuera de daemon-control.ts para romper el ciclo SCC
 * daemon-control <-> windows-daemon-control: el módulo de Windows solo
 * necesita este contrato, y daemon-control lo reexporta para que ningún
 * import existente cambie. daemon-control sigue cargando el de Windows
 * con import() dinámico solo en win32.
 */

/**
 * `pa stop` needs to tell «there is no Asistenta to stop» apart from «stopping failed».
 * Both control paths (Unix socket and Windows) throw this only when it is certain that no
 * daemon owns the state dir: no signed ready record, no control socket, or (Windows) no
 * owner holding the lock. Anything ambiguous keeps throwing its own error.
 */
export class DaemonNotRunningError extends Error {
  constructor() {
    super('Asistenta no está en marcha.');
    this.name = 'DaemonNotRunningError';
  }
}

export function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

export interface DaemonControl {
  instanceId: string;
  /** Publish READY only after the daemon has finished startup. */
  ready(): void;
  /** Await shutdown completion before releasing OS ownership. */
  close(clean?: boolean): Promise<void>;
}
