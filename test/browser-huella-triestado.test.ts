import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { measureChange, pagePrint } from '../src/browser/service.js';

/**
 * La huella de cambio tras un clic es tri-estado: cambio confirmado, ausencia de
 * cambio e ilegibilidad. Una lectura fallida NUNCA cuenta como cambio confirmado.
 * Casos ordinarios con página falsa (sin navegador real, plazos cortos).
 */

type FakePage = {
  evaluate: (js: string) => Promise<string>;
  frames: () => unknown[];
  mainFrame: () => unknown;
  context: () => { pages: () => unknown[] };
};

function fakePage(opts: {
  prints: Array<string | Error>;
  framePrints?: Array<string | Error>;
  pageCount?: number;
  contextFails?: boolean;
  clock?: { t: number };
  mainDelay?: number;
  frameDelay?: number;
  frameRealDelayMs?: number;
}): FakePage {
  let call = 0;
  const frames = (opts.framePrints ?? []).map((p) => ({
    evaluate: async () => {
      if (opts.clock) opts.clock.t += opts.frameDelay ?? 0;
      if (opts.frameRealDelayMs) {
        await new Promise((r) => setTimeout(r, opts.frameRealDelayMs));
      }
      return p instanceof Error ? Promise.reject(p) : Promise.resolve(p);
    },
    isDetached: () => false,
  }));
  const main = { isDetached: () => false };
  return {
    evaluate: () => {
      if (opts.clock) opts.clock.t += opts.mainDelay ?? 0;
      const p = opts.prints[Math.min(call++, opts.prints.length - 1)] as string | Error;
      return p instanceof Error ? Promise.reject(p) : Promise.resolve(p);
    },
    frames: () => [main, ...frames],
    mainFrame: () => main,
    context: () => {
      if (opts.contextFails) throw new Error('contexto destruido');
      return { pages: () => new Array(opts.pageCount ?? 1) };
    },
  };
}

const MS = 300;

describe('huella de cambio tri-estado', () => {
  it('cambio confirmado: la huella cambia y responde true', async () => {
    const page = fakePage({ prints: ['b', 'b'] });
    expect(await measureChange(page as never, 'a', 1, MS)).toBe(true);
  });

  it('ausencia de cambio: huella estable hasta el plazo y responde false', async () => {
    const page = fakePage({ prints: ['a', 'a', 'a', 'a'] });
    expect(await measureChange(page as never, 'a', 1, MS)).toBe(false);
  });

  it('ilegibilidad: todas las lecturas fallan y responde null, nunca cambio', async () => {
    const page = fakePage({ prints: [new Error('destroyed')] });
    expect(await measureChange(page as never, 'a', 1, MS)).toBeNull();
  });

  it('un frame ilegible invalida la huella completa: no es un cambio confirmado', async () => {
    // El frame principal se lee ('x', igual que before) pero el hijo falla:
    // la huella es ilegible y el sondeo responde null, no «cambió».
    const page = fakePage({
      prints: ['x', 'x', 'x', 'x'],
      framePrints: [new Error('frame ocupado')],
    });
    expect(await measureChange(page as never, 'x', 1, MS)).toBeNull();
  });

  it('un frame que cambia sí es un cambio confirmado aunque el principal no cambie', async () => {
    const page = fakePage({ prints: ['m', 'm'], framePrints: ['f2'] });
    expect(await measureChange(page as never, 'm§f1', 1, MS)).toBe(true);
  });

  it('una pestaña nueva confirma cambio sin esperar huella', async () => {
    const page = fakePage({ prints: ['a'], pageCount: 2 });
    expect(await measureChange(page as never, 'a', 1, MS)).toBe(true);
  });

  it('pagePrint: sin frames devuelve la huella principal; main ilegible da null', async () => {
    expect(await pagePrint(fakePage({ prints: ['solo'] }) as never)).toBe('solo');
    expect(await pagePrint(fakePage({ prints: [new Error('x')] }) as never)).toBeNull();
  });

  it('no poder contar pestañas al inicio: manda la huella (estable = false)', async () => {
    // pagesBefore=null (no se pudieron contar al inicio): la vía pestañas queda
    // desconocida y decide la huella; con huella estable responde false, nunca true.
    const page = fakePage({ prints: ['a', 'a', 'a'], contextFails: true });
    expect(await measureChange(page as never, 'a', null, MS)).toBe(false);
  });

  it('no poder contar pestañas y huella ilegible: sin otra evidencia queda desconocido', async () => {
    const page = fakePage({ prints: [new Error('destroyed')], contextFails: true });
    expect(await measureChange(page as never, 'a', null, MS)).toBeNull();
  });

  it('fallo al contar pestañas a mitad del sondeo no fabrica un cambio', async () => {
    // pagesBefore=1 pero contar falla durante el sondeo: se omite la comparación,
    // no se confirma nada por esa vía; huella estable → false.
    const page = fakePage({ prints: ['a', 'a', 'a'], contextFails: true });
    expect(await measureChange(page as never, 'a', 1, MS)).toBe(false);
  });

  it('no poder contar pestañas no tapa la otra evidencia: huella distinta sigue siendo cambio', async () => {
    const page = fakePage({ prints: ['b'], contextFails: true });
    expect(await measureChange(page as never, 'a', null, MS)).toBe(true);
  });

  it('presupuesto menor que la lectura: la lectura empieza en plazo pero llega tarde y se descarta', async () => {
    // Reloj simulado: cada lectura consume 120 ms y el presupuesto es 100 ms.
    // Se inicia UNA lectura (dentro de plazo) pero su resultado llega a los 120 ms:
    // tardío, se descarta. Sin lectura válida dentro de plazo: desconocido.
    let t = 0;
    const page = fakePage({ prints: ['a', 'a', 'a'] });
    const realPrint = page.evaluate;
    let reads = 0;
    page.evaluate = (js: string) => {
      reads++;
      t += 120;
      return realPrint(js);
    };
    const out = await measureChange(page as never, 'a', 1, 100, () => t);
    expect(out).toBeNull();
    expect(reads).toBe(1);
  });

  it('presupuesto agotado antes de leer: desconocido sin lectura alguna', async () => {
    let reads = 0;
    const page = fakePage({ prints: ['a'] });
    const realPrint = page.evaluate;
    page.evaluate = (js: string) => {
      reads++;
      return realPrint(js);
    };
    expect(await measureChange(page as never, 'a', 1, 0)).toBeNull();
    expect(reads).toBe(0);
  });

  it('regresión en dos etapas con plazo compartido: la lectura tardía se descarta', async () => {
    // Etapa 1: el principal responde a los 25 ms y el hijo a los 65 (total 90)
    // con presupuesto 40: la lectura llega a los 90 ms y se DESCARTA — no puede
    // confirmar el cambio aunque la huella tardía sea distinta. Resultado: null.
    const clock = { t: 0 };
    const lenta = fakePage({
      prints: ['b', 'b'],
      framePrints: ['f2'],
      clock,
      mainDelay: 25,
      frameDelay: 65,
    });
    expect(await measureChange(lenta as never, 'a', 1, 40, () => clock.t)).toBeNull();
    // Etapa 2: la MISMA página con presupuesto suficiente confirma dentro de plazo.
    const clock2 = { t: 0 };
    const misma = fakePage({
      prints: ['b', 'b'],
      framePrints: ['f2'],
      clock: clock2,
      mainDelay: 25,
      frameDelay: 65,
    });
    expect(await measureChange(misma as never, 'a', 1, 200, () => clock2.t)).toBe(true);
  });

  it('tiempo de retorno real: un frame más lento que el presupuesto corta la medición en plazo', async () => {
    // Reloj REAL: el frame tarda 500 ms de verdad y el presupuesto es 60 ms. La
    // medición tiene que volver muy cerca del plazo (no a los 500 ms) y con
    // resultado desconocido, porque la lectura del frame se aborta compartiendo
    // el mismo plazo absoluto.
    const page = fakePage({ prints: ['a', 'a'], framePrints: ['f'], frameRealDelayMs: 500 });
    const t0 = Date.now();
    const out = await measureChange(page as never, 'a', 1, 60);
    const elapsed = Date.now() - t0;
    expect(out).toBeNull();
    expect(elapsed).toBeLessThan(400);
  }, 10_000);

  it('tiempo de retorno real: frame rápido sí completa la huella a tiempo', async () => {
    const page = fakePage({ prints: ['m', 'm'], framePrints: ['f2'], frameRealDelayMs: 10 });
    const out = await measureChange(page as never, 'm§f1', 1, 900);
    expect(out).toBe(true);
  });
});

describe('despertar del sondeo de pestañas', () => {
  function tabPage(print: string | Error = 'a') {
    const emitter = new EventEmitter();
    let count = 1;
    const reads = vi.fn(async () => {
      if (print instanceof Error) throw print;
      return print;
    });
    const context = Object.assign(emitter, { pages: () => new Array(count) });
    const page = { ...fakePage({ prints: ['a'] }), evaluate: reads, context: () => context };
    return {
      page,
      emitter,
      reads,
      setCount: (newCount: number) => {
        count = newCount;
      },
    };
  }

  it('confirma el conteo antes del siguiente sondeo y retira el listener', async () => {
    vi.useFakeTimers();
    try {
      const { page, emitter, reads, setCount } = tabPage();
      const observed = measureChange(page as never, 'a', 1, 300);
      await vi.advanceTimersByTimeAsync(30);
      expect(emitter.listenerCount('page')).toBe(1);
      setCount(2);
      emitter.emit('page');
      await expect(observed).resolves.toBe(true);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(emitter.listenerCount('page')).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('el evento sin cambio de conteo no confirma ni causa otra lectura', async () => {
    vi.useFakeTimers();
    try {
      const { page, emitter, reads } = tabPage(new Error('ilegible'));
      const observed = measureChange(page as never, 'a', 1, 100);
      await vi.advanceTimersByTimeAsync(20);
      expect(emitter.listenerCount('page')).toBe(1);
      emitter.emit('page');
      expect(reads).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(80);
      await expect(observed).resolves.toBeNull();
      expect(reads).toHaveBeenCalledTimes(1);
      expect(emitter.listenerCount('page')).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignora un evento que llega con el plazo agotado sin iniciar otra lectura', async () => {
    vi.useFakeTimers();
    try {
      const { page, emitter, reads, setCount } = tabPage();
      let now = 0;
      const observed = measureChange(page as never, 'a', 1, 100, () => now);
      await vi.advanceTimersByTimeAsync(10);
      expect(emitter.listenerCount('page')).toBe(1);
      now = 100;
      setCount(2);
      emitter.emit('page');
      await expect(observed).resolves.toBe(false);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(emitter.listenerCount('page')).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
