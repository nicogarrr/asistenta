import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { crearDetectorBargeIn } from '../src/webui/barge-in.js';
import { renderVozPage } from '../src/webui/voz-page.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Script real de /voz. El temporizador de un navegador devuelve un número; no
 * un Timeout de Node. No se toca ningún dispositivo ni se accede a la red. */
function abrir(
  opts: {
    manos?: boolean;
    espera?: Promise<void>;
    esperaBarge?: Promise<void>;
    fallo?: 'decodificar' | 'nivel' | 'grabar' | 'barge' | 'corte';
    mantener?: Promise<{ release: () => void }>;
    finalizar?: Promise<void>;
    decodificar?: Promise<void>;
  } = {},
) {
  const { document, window: dom } = parseHTML(renderVozPage());
  const script = Array.from(document.querySelectorAll('script')).find((s) =>
    s.textContent?.includes('function mandar('),
  )?.textContent;
  if (!script) throw new Error('Falta el cliente de /voz');
  let id = 0;
  const contextos = new Set<AudioContext>();
  const micros = new Set<number>();
  const intervalos = new Map<number, { cb: () => void; cada: number; siguiente: number }>();
  let ahora = 0;
  let nivel = 128;
  let grabadorActual: MediaRecorder | undefined;
  let pista: { readyState: 'live' | 'ended'; stop(): void };
  let visible = true;
  Object.defineProperty(document, 'visibilityState', {
    get: () => (visible ? 'visible' : 'hidden'),
  });
  const medios = vi.fn(async () => {
    await opts.espera;
    if (medios.mock.calls.length > 1) await opts.esperaBarge;
    const n = ++id;
    micros.add(n);
    const estaPista = {
      readyState: 'live' as 'live' | 'ended',
      stop() {
        this.readyState = 'ended';
        micros.delete(n);
      },
    };
    pista = estaPista;
    return { getTracks: () => [estaPista] };
  });
  const peticiones = vi.fn(
    async (_url: string) =>
      new Response('{"tipo":"frase","texto":"Una frase."}\n{"tipo":"fin","text":"Una frase."}\n', {
        headers: { 'content-type': 'application/x-ndjson' },
      }),
  );
  class AudioContext {
    constructor() {
      contextos.add(this);
    }
    close() {
      contextos.delete(this);
    }
    createMediaStreamSource() {
      if (opts.fallo === 'nivel' || (opts.fallo === 'barge' && medios.mock.calls.length > 1))
        throw new Error('no se puede medir');
      return { connect() {} };
    }
    createAnalyser() {
      return { getByteTimeDomainData: (datos: Uint8Array) => datos.fill(nivel) };
    }
    decodeAudioData(_buf: unknown, ok: (data: unknown) => void, ko: () => void) {
      void Promise.resolve(opts.decodificar).then(() => {
        if (opts.fallo === 'decodificar') ko();
        else
          ok({
            sampleRate: 16000,
            numberOfChannels: 1,
            getChannelData: () => new Float32Array(16),
          });
      });
    }
  }
  class MediaRecorder {
    state = 'inactive';
    ondataavailable?: (e: { data: Blob }) => void;
    onstop?: () => void;
    onerror?: () => void;
    start() {
      if (opts.fallo === 'grabar') throw new Error('fallo de inicio');
      this.state = 'recording';
      grabadorActual = this;
      if (opts.fallo === 'corte')
        queueMicrotask(() => {
          this.onerror?.();
          this.stop();
        });
    }
    stop() {
      this.state = 'inactive';
      void Promise.resolve(opts.finalizar).then(() => {
        this.ondataavailable?.({ data: new Blob(['prueba']) });
        this.onstop?.();
      });
    }
  }
  let terminarFrase = () => {};
  const speechSynthesis = {
    cancel() {},
    speak(u: { onend: () => void }) {
      terminarFrase = u.onend;
    },
  };
  const window = {
    MediaRecorder,
    AudioContext,
    TextDecoder,
    speechSynthesis,
    asistentaBargeIn: { crearDetector: crearDetectorBargeIn },
    addEventListener() {},
  };
  runInNewContext(script, {
    document,
    window,
    MediaRecorder,
    TextDecoder,
    speechSynthesis,
    fetch: peticiones,
    AbortController,
    URLSearchParams,
    Blob,
    SpeechSynthesisUtterance: class {},
    Audio: class {
      play() {}
    },
    location: { hash: '' },
    localStorage: {
      getItem: (k: string) => (k.endsWith('token') ? 'local' : opts.manos ? '1' : '0'),
    },
    navigator: {
      mediaDevices: { getUserMedia: medios },
      wakeLock: opts.mantener ? { request: () => opts.mantener } : undefined,
    },
    Date: class extends Date {
      static override now() {
        return ahora;
      }
    },
    setInterval: (cb: () => void, cada: number) => {
      const n = ++id;
      intervalos.set(n, { cb, cada, siguiente: ahora + cada });
      return n;
    },
    clearInterval: (n: number) => intervalos.delete(n),
    setTimeout: () => 1,
    clearTimeout() {},
  });
  const click = async () => {
    document.getElementById('boton')?.click();
    await tick();
  };
  const manos = (activo: boolean) => {
    const control = document.getElementById('manos') as HTMLInputElement;
    control.checked = activo;
    control.dispatchEvent(new dom.Event('change'));
  };
  const iniciales = intervalos.size; // El latido /calentar existe antes de hablar.
  const recursos = () => [micros.size, contextos.size, intervalos.size - iniciales];
  const pasar = (ms: number, muestra = 128) => {
    nivel = muestra;
    const hasta = ahora + ms;
    while (true) {
      const vence = Math.min(...[...intervalos.values()].map(({ siguiente }) => siguiente));
      if (vence > hasta) break;
      ahora = vence;
      for (const t of [...intervalos.values()]) {
        if (t.siguiente !== ahora) continue;
        t.siguiente += t.cada;
        t.cb();
      }
    }
    ahora = hasta;
  };
  const visibilidad = (mostrar: boolean) => {
    visible = mostrar;
    document.dispatchEvent(new dom.Event('visibilitychange'));
  };
  return {
    click,
    perderMicro: (emitirStop = true) => {
      pista.stop();
      if (emitirStop) grabadorActual?.stop();
    },
    medios,
    peticiones,
    recursos,
    pasar,
    ocultar: () => visibilidad(false),
    mostrar: () => visibilidad(true),
    apagarManos: () => manos(false),
    activarManos: () => manos(true),
    terminar: () => terminarFrase(),
  };
}

describe('Duración del micro y de Web Audio en /voz', () => {
  it.each([undefined, 'decodificar', 'nivel'] as const)(
    'no acumula recursos entre notas (fallo: %s)',
    async (fallo) => {
      const p = abrir({ fallo });
      for (let i = 0; i < 10; i++) {
        await p.click();
        await p.click();
      }
      expect(p.peticiones).toHaveBeenCalledTimes(10);
      expect(p.recursos()).toEqual([0, 0, 0]);
    },
  );

  it.each(['grabar', 'corte'] as const)(
    'cierra el micro sin enviar si el grabador falla: %s',
    async (fallo) => {
      const p = abrir({ fallo });
      await p.click();
      expect(p.recursos()).toEqual([0, 0, 0]);
      expect(p.peticiones).not.toHaveBeenCalled();
    },
  );

  it('cancelar con el permiso pendiente descarta el flujo tardío sin grabar', async () => {
    const permiso = Promise.withResolvers<void>();
    const p = abrir({ espera: permiso.promise });
    await p.click();
    await p.click();
    permiso.resolve();
    await tick();
    expect(p.medios).toHaveBeenCalledTimes(1);
    expect(p.recursos()).toEqual([0, 0, 0]);
    expect(p.peticiones).not.toHaveBeenCalled();
  });

  it('una sola vigilancia mientras habla; al quitar manos libres para incluso sin wake lock', async () => {
    const p = abrir({ manos: true });
    await p.click();
    await p.click();
    expect(p.medios).toHaveBeenCalledTimes(2);
    expect(p.recursos()).toEqual([1, 1, 1]);
    p.apagarManos();
    expect(p.recursos()).toEqual([0, 0, 0]);
  });

  it('descarta el permiso de vigilancia que llega al quitar manos libres', async () => {
    const permiso = Promise.withResolvers<void>();
    const p = abrir({ manos: true, esperaBarge: permiso.promise });
    await p.click();
    await p.click();
    p.apagarManos();
    permiso.resolve();
    await tick();
    expect(p.medios).toHaveBeenCalledTimes(2);
    expect(p.recursos()).toEqual([0, 0, 0]);
  });

  it('no abre la siguiente escucha si ya se desactivaron las manos libres', async () => {
    const permiso = Promise.withResolvers<void>();
    const p = abrir({ manos: true, esperaBarge: permiso.promise });
    await p.click();
    await p.click();
    p.terminar();
    p.apagarManos();
    permiso.resolve();
    await tick();
    expect(p.recursos()).toEqual([0, 0, 0]);
    expect(p.peticiones).toHaveBeenCalledTimes(1);
  });

  it('libera también la pantalla si el bloqueo llega después de desactivar manos libres', async () => {
    const bloqueo = Promise.withResolvers<{ release: () => void }>();
    const release = vi.fn();
    const p = abrir({ mantener: bloqueo.promise });
    p.activarManos();
    p.apagarManos();
    bloqueo.resolve({ release });
    await tick();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('si falla la vigilancia no deja el micro activo', async () => {
    const p = abrir({ manos: true, fallo: 'barge' });
    await p.click();
    await p.click();
    expect(p.recursos()).toEqual([0, 0, 0]);
    expect(p.peticiones).toHaveBeenCalledTimes(1);
  });
});

const cortes = [200, 400, 1200, 2400].flatMap((voz) =>
  [100, 700, 1100].map((pausa) => ({ voz, pausa })),
);

describe.each(['apagarManos', 'ocultar'] as const)('Interrumpir la captura: %s', (accion) => {
  it.each(cortes)('no envía tras $voz ms de voz y $pausa ms de pausa', async ({ voz, pausa }) => {
    const p = abrir({ manos: true });
    await p.click();
    p.pasar(voz, 153);
    p.pasar(pausa);
    expect(p.recursos()).toEqual([1, 1, 1]);
    p[accion]();
    await tick();
    p.pasar(1400 - pausa);
    await tick();
    expect(p.recursos()).toEqual([0, 0, 0]);
    expect(p.peticiones).not.toHaveBeenCalled();
  });

  it('cierra una apertura cuyo permiso llega después de cancelar', async () => {
    const permiso = Promise.withResolvers<void>();
    const p = abrir({ manos: true, espera: permiso.promise });
    await p.click();
    p[accion]();
    permiso.resolve();
    await tick();
    expect(p.medios).toHaveBeenCalledTimes(1);
    expect(p.recursos()).toEqual([0, 0, 0]);
    expect(p.peticiones).not.toHaveBeenCalled();
  });

  it.each(['finalizar', 'decodificar'] as const)(
    'un callback tardío (%s) no envía aunque vuelva a estar visible',
    async (fase) => {
      const tarde = Promise.withResolvers<void>();
      const p = abrir({ manos: true, [fase]: tarde.promise });
      await p.click();
      p.pasar(400, 153);
      p.pasar(1400); // ya ha parado, pero no ha mandado la nota
      await tick();
      expect(p.recursos()).toEqual([0, fase === 'decodificar' ? 1 : 0, 0]);
      p[accion]();
      expect(p.recursos()).toEqual([0, 0, 0]);
      p.mostrar();
      p.apagarManos();
      await p.click();
      tarde.resolve();
      await tick();
      expect(p.peticiones).not.toHaveBeenCalled();
      expect(p.recursos()).toEqual([1, 1, 1]);
      await p.click();
      expect(p.peticiones).toHaveBeenCalledTimes(1);
      expect(p.recursos()).toEqual([0, 0, 0]);
    },
  );
});

describe('Controles en /voz', () => {
  it('descarta el bloque automático de 60 s si no hubo voz y conserva el envío manual', async () => {
    const p = abrir({ manos: true });
    await p.click();
    p.pasar(60100);
    await tick();
    expect(p.recursos()).toEqual([0, 0, 0]);
    expect(p.peticiones).not.toHaveBeenCalled();
    p.apagarManos();
    await p.click();
    p.pasar(60100);
    await tick();
    // /calentar, si toca, no equivale a enviar la nota.
    expect(p.peticiones.mock.calls.filter(([url]) => url === '/api/voz')).toHaveLength(0);
    expect(p.recursos()).toEqual([1, 1, 1]);
    await p.click();
    expect(p.peticiones.mock.calls.filter(([url]) => url === '/api/voz')).toHaveLength(1);
    expect(p.recursos()).toEqual([0, 0, 0]);
  });

  it('sigue enviando tras 1,4 s de silencio si se mantiene Manos libres', async () => {
    const p = abrir({ manos: true });
    await p.click();
    p.pasar(400, 153);
    p.pasar(1300);
    expect(p.peticiones).not.toHaveBeenCalled();
    p.pasar(100);
    await tick();
    expect(p.peticiones).toHaveBeenCalledTimes(1);
  });

  it('apagar Manos libres no cancela el toque explícito de Enviar mientras se convierte', async () => {
    const tarde = Promise.withResolvers<void>();
    const p = abrir({ manos: true, decodificar: tarde.promise });
    await p.click();
    await p.click();
    p.apagarManos();
    tarde.resolve();
    await tick();
    expect(p.peticiones).toHaveBeenCalledTimes(1);
    expect(p.recursos()).toEqual([0, 0, 0]);
  });

  it('ocultar apaga la escucha de interrupciones y el fin de voz no reabre el micro', async () => {
    const p = abrir({ manos: true });
    await p.click();
    await p.click();
    expect(p.recursos()).toEqual([1, 1, 1]); // escucha mientras habla
    p.ocultar();
    p.terminar();
    await tick();
    expect(p.recursos()).toEqual([0, 0, 0]);
    expect(p.peticiones).toHaveBeenCalledTimes(1);
  });
});

describe('Fin inesperado del micrófono en /voz', () => {
  it.each(['natural', 'en cola', 'pista acabada'] as const)(
    'descarta audio parcial al perder la pista (%s)',
    async (modo) => {
      const p = abrir({ manos: true });
      await p.click();
      p.pasar(300, 153);
      p.perderMicro(modo !== 'pista acabada');
      if (modo !== 'natural') p.pasar(1400);
      await tick();
      expect(p.peticiones.mock.calls.filter(([url]) => url === '/api/voz')).toHaveLength(0);
      expect(p.recursos()).toEqual([0, 0, 0]);
    },
  );
});
