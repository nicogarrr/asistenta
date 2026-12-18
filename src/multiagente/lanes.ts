// Lanes de ejecución, estilo OpenClaw: dentro de una sesión los turnos van
// en serie (nunca dos respuestas a la vez pisándose el historial), entre
// sesiones van en paralelo, y el paralelismo dentro de una misma sesión solo
// existe si se pide explícitamente con una lane nombrada y su concurrencia.
//
//   lanes.enqueue(sessionKey, tarea)                       → serie por sesión
//   lanes.enqueue(sessionKey, tarea, { lane: 'media', maxConcurrent: 4 })
//                                                          → paralelo explícito
//
// Un fallo en una tarea no atasca la lane: la siguiente entra igual.

export interface LaneOptions {
  /** Lane nombrada dentro de la sesión. Sin lane, la lane es la sesión. */
  lane?: string;
  /** Concurrencia de la lane. Por defecto 1 (serie). >1 es el paralelismo
   * explícito: hay que pedirlo, nunca viene dado. */
  maxConcurrent?: number;
}

export interface LaneStats {
  key: string;
  running: number;
  queued: number;
  maxConcurrent: number;
}

interface QueuedTask {
  run: () => Promise<void>;
}

interface Lane {
  maxConcurrent: number;
  running: number;
  queue: QueuedTask[];
}

export class LaneQueue {
  private readonly lanes = new Map<string, Lane>();
  private readonly idleWaiters: Array<() => void> = [];

  /** Encola `task` en la lane de la sesión y devuelve su resultado. */
  enqueue<T>(sessionKey: string, task: () => Promise<T>, options: LaneOptions = {}): Promise<T> {
    const maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? 1));
    const key = options.lane ? `${sessionKey}#${options.lane}` : sessionKey;
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { maxConcurrent, running: 0, queue: [] };
      this.lanes.set(key, lane);
    } else if (maxConcurrent > lane.maxConcurrent) {
      // Solo se ensancha: bajar la concurrencia con tareas en marcha
      // dejaría la lane en un estado imposible de razonar.
      lane.maxConcurrent = maxConcurrent;
    }
    const target = lane;
    return new Promise<T>((resolve, reject) => {
      target.queue.push({
        run: async () => {
          try {
            resolve(await task());
          } catch (error) {
            reject(error);
          }
        },
      });
      this.pump(key, target);
    });
  }

  private pump(key: string, lane: Lane): void {
    while (lane.running < lane.maxConcurrent && lane.queue.length > 0) {
      const next = lane.queue.shift();
      if (!next) break;
      lane.running += 1;
      void next.run().finally(() => {
        lane.running -= 1;
        if (lane.running === 0 && lane.queue.length === 0) {
          this.lanes.delete(key);
          this.notifyIdle();
        } else {
          this.pump(key, lane);
        }
      });
    }
  }

  private notifyIdle(): void {
    if (this.lanes.size > 0) return;
    for (const waiter of this.idleWaiters.splice(0)) waiter();
  }

  stats(): LaneStats[] {
    return [...this.lanes.entries()].map(([key, lane]) => ({
      key,
      running: lane.running,
      queued: lane.queue.length,
      maxConcurrent: lane.maxConcurrent,
    }));
  }

  /** Resuelve cuando no queda ninguna tarea en marcha ni en cola. */
  async drain(): Promise<void> {
    if (this.lanes.size === 0) return;
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }
}
