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
  const intervalos = new Set<number>();
  const medios = vi.fn(async () => {
    await opts.espera;
    if (medios.mock.calls.length > 1) await opts.esperaBarge;
    const n = ++id;
    micros.add(n);
    return { getTracks: () => [{ stop: () => micros.delete(n) }] };
  });
  const peticiones = vi.fn(
    async () =>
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
      return {};
    }
    decodeAudioData(_buf: unknown, ok: (data: unknown) => void, ko: () => void) {
      if (opts.fallo === 'decodificar') ko();
      else
        ok({ sampleRate: 16000, numberOfChannels: 1, getChannelData: () => new Float32Array(16) });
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
      if (opts.fallo === 'corte')
        queueMicrotask(() => {
          this.onerror?.();
          this.stop();
        });
    }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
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
    setInterval: () => {
      const n = ++id;
      intervalos.add(n);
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
  return {
    click,
    medios,
    peticiones,
    recursos,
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
