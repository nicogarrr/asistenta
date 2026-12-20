import { createContext, runInContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { renderVozPage } from '../src/webui/voz-page.js';

// Ejecutamos el script de la página y pulsamos su botón real. MediaRecorder,
// micrófono, reloj de seguridad y transporte son locales y simulados.
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function pagina(
  fetch: typeof globalThis.fetch,
  audioContext?: unknown,
  tracks = [{ readyState: 'live', stop() {} }],
  live = false,
  instalar = '',
) {
  const { document } = parseHTML(renderVozPage(undefined, live));
  const script = Array.from(document.querySelectorAll('script')).find((s) =>
    s.textContent?.includes('function mandar('),
  )?.textContent;
  if (!script) throw new Error('Falta el cliente de /voz');
  class MediaRecorder {
    state = 'inactive';
    ondataavailable?: (e: { data: Blob }) => void;
    onstop?: () => void;
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['prueba']) });
        this.onstop?.();
      });
    }
  }
  const pronunciadas: string[] = [];
  const speechSynthesis = {
    cancel() {},
    speak(u: { text: string; onend(): void }) {
      pronunciadas.push(u.text);
      queueMicrotask(() => u.onend());
    },
  };
  const window = {
    speechSynthesis,
    MediaRecorder,
    AudioContext: audioContext,
    addEventListener: () => {},
    TextDecoder,
  };
  const contexto = createContext({
    document,
    window,
    speechSynthesis,
    SpeechSynthesisUtterance: class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    },
    MediaRecorder,
    fetch,
    AbortController,
    URLSearchParams,
    TextDecoder,
    Blob,
    Audio: class {
      play() {}
      pause() {}
      removeAttribute() {}
      load() {}
    },
    location: { hash: '', search: live ? '?llamar=1' : '' },
    localStorage: { getItem: (k: string) => (k.endsWith('token') ? 'prueba' : '0') },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => tracks }) } },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: live ? setTimeout : () => 1,
    clearTimeout: live ? clearTimeout : () => {},
    ...(live ? { performance } : {}),
  });
  runInContext(instalar ? script.replace(/\}\)\(\);\s*$/, instalar + '})();') : script, contexto);
  const click = async () => {
    document.getElementById('boton')?.click();
    await tick();
  };
  return { document, click, pronunciadas, contexto };
}

describe('Interrumpir en el cliente de /voz', () => {
  it.each(['manos', 'leer'])('Escape con foco en %s detiene el turno activo', async (id) => {
    const tarde = Promise.withResolvers<Response>();
    const fetchFalso = vi.fn<typeof fetch>(() => tarde.promise);
    const { click, document } = pagina(fetchFalso);
    const control = document.getElementById(id);
    expect(control).not.toBeNull();
    function pulsarEscape({ composing = false, consumed = false } = {}) {
      const ventana = document.defaultView;
      if (!ventana) throw new Error('sin window en la página de prueba');
      const ev = new ventana.Event('keydown', { bubbles: true, cancelable: true });
      Object.defineProperties(ev, { key: { value: 'Escape' }, isComposing: { value: composing } });
      if (consumed) ev.preventDefault();
      control?.dispatchEvent(ev);
      return ev.defaultPrevented;
    }
    expect(pulsarEscape()).toBe(false); // Sin turno activo conserva el comportamiento nativo.
    await click();
    await click();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    expect(pulsarEscape({ composing: true })).toBe(false);
    expect(pulsarEscape({ consumed: true })).toBe(true);
    expect(fetchFalso.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    expect(pulsarEscape()).toBe(true);
    tarde.resolve(Response.json({ text: 'Respuesta vieja' }));
    await tick();
    expect(fetchFalso.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(document.getElementById('chat')?.textContent).not.toContain('Respuesta vieja');
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it.each(['ndjson', 'json', 'resto'])(
    '%s: /stop desde Telegram no vuelve a abrir el micro ni reintenta',
    async (formato) => {
      const detenido = { tipo: 'fin', detenido: true, text: 'Turno detenido.' };
      const fetchFalso = vi.fn<typeof fetch>(async (url) => {
        if (formato === 'resto' && !String(url).includes('/resto'))
          return Response.json({ pendiente: 'local' });
        return formato === 'ndjson'
          ? new Response(`${JSON.stringify(detenido)}\n`, {
              headers: { 'content-type': 'application/x-ndjson' },
            })
          : Response.json(detenido);
      });
      const { click, document } = pagina(fetchFalso);
      const manos = document.getElementById('manos') as HTMLInputElement;
      manos.checked = true;
      await click();
      await click();
      await tick();
      expect(document.getElementById('chat')?.textContent).toContain('Turno detenido.');
      expect(document.getElementById('boton')?.textContent).not.toContain('Enviar');
      expect(fetchFalso).toHaveBeenCalledTimes(formato === 'resto' ? 2 : 1);
    },
  );
  it.each(['ndjson', 'json'])(
    '%s: cancela también la espera de /resto y no revive su audio',
    async (formato) => {
      const tarde = Promise.withResolvers<Response>();
      const fin = { tipo: 'fin', text: 'Sigo pensando', pendiente: 'id-de-prueba', fallo: 'tarde' };
      const peticiones = vi.fn<typeof fetch>(async (url) => {
        if (String(url).startsWith('/api/voz/resto')) return tarde.promise;
        return formato === 'ndjson'
          ? new Response(`${JSON.stringify(fin)}\n`, {
              headers: { 'content-type': 'application/x-ndjson' },
            })
          : Response.json(fin);
      });
      const { click, document } = pagina(peticiones);
      await click();
      await click();
      expect(peticiones.mock.calls.map((c) => c[0])).toEqual([
        '/api/voz',
        '/api/voz/resto?id=id-de-prueba',
      ]);
      await click();
      tarde.resolve(Response.json({ text: 'Respuesta vieja' }));
      await tick();
      expect(peticiones.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      expect(document.getElementById('chat')?.textContent).not.toContain('Respuesta vieja');
      expect(document.getElementById('boton')?.textContent).toContain('Enviar');
    },
  );

  it.each(['json', 'ndjson'])(
    '%s: muestra hitos del PC sin atribuir audio al texto ni al turno siguiente',
    async (formato) => {
      const conDatos = {
        tipo: 'fin',
        text: 'Hola',
        tiempos: {
          recibirMs: 100,
          oirMs: 200,
          transcripcionMs: 300,
          pensarMs: 100,
          primeraVozMs: 400,
          primerAudioPcMs: null,
          vozMs: 0,
          totalMs: 400,
        },
      };
      const fetchFalso = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          formato === 'json'
            ? Response.json(conDatos)
            : new Response(`${JSON.stringify(conDatos)}\n`, {
                headers: { 'content-type': 'application/x-ndjson' },
              }),
        )
        .mockRejectedValueOnce(new Error('sin red'));
      const { click, document } = pagina(fetchFalso);
      const tiempos = () => document.getElementById('tiempos')?.textContent;
      await click();
      await click();
      expect(tiempos()).toContain('transcripción 0,3 s');
      expect(tiempos()).toContain('1.ª frase 0,4 s');
      expect(tiempos()).toContain('1.er audio listo: sin audio en el envío inicial');
      await click();
      await click();
      expect(fetchFalso).toHaveBeenCalledTimes(2);
      expect(tiempos()).toBe('');
    },
  );

  it('un audio breve y la falta de transcripción se distinguen de cero y de una medida ausente', async () => {
    const { click, document } = pagina(async () =>
      Response.json({
        text: 'No te he oído',
        fallo: 'oir',
        tiempos: {
          recibirMs: 0,
          oirMs: 6,
          transcripcionMs: null,
          pensarMs: 0,
          primeraVozMs: 11,
          primerAudioPcMs: 11,
          vozMs: 5,
          totalMs: 11,
        },
      }),
    );
    await click();
    await click();
    const tiempos = document.getElementById('tiempos')?.textContent;
    expect(tiempos).toContain('sin transcripción');
    expect(tiempos).toContain('1.er audio listo: 0,011 s');
    expect(tiempos).toContain('recibir 0 s');
  });

  it('un servidor antiguo solo acredita el evento, no el audio', async () => {
    const { click, document } = pagina(async () =>
      Response.json({
        text: 'Hola',
        tiempos: {
          recibirMs: 100,
          oirMs: 200,
          pensarMs: 100,
          primeraVozMs: 400,
          vozMs: 0,
          totalMs: 400,
        },
      }),
    );
    await click();
    await click();
    const tiempos = document.getElementById('tiempos')?.textContent;
    expect(tiempos).toContain('1.ª frase 0,4 s');
    expect(tiempos).toContain('1.er audio listo: sin medir');
  });

  it('un fin ya en tránsito no vuelve a pintar ni cambia el estado de la grabación siguiente', async () => {
    const tarde = Promise.withResolvers<Response>();
    const peticiones = vi.fn<typeof fetch>(async () => tarde.promise);
    const { click, document } = pagina(peticiones);
    await click();
    await click();
    await click();
    tarde.resolve(Response.json({ text: 'Respuesta vieja', tiempos: { primerAudioPcMs: 999 } }));
    await tick();
    expect(document.getElementById('tiempos')?.textContent).toBe('');
    expect(document.getElementById('chat')?.textContent).not.toContain('Respuesta vieja');
    expect(document.getElementById('boton')?.textContent).toContain('Enviar');
  });

  it('cortar antes de convertir el audio impide mandar el WAV o su reserva tardía', async () => {
    const preparado = Promise.withResolvers<void>();
    let rechazar = () => {};
    class AudioContext {
      decodeAudioData(_buf: unknown, _ok: unknown, ko: () => void) {
        rechazar = ko;
        preparado.resolve();
      }
    }
    const peticiones = vi.fn<typeof fetch>(async () => Response.json({ text: 'Respuesta vieja' }));
    const { click, document } = pagina(peticiones, AudioContext);
    await click();
    await click();
    await preparado.promise;
    await click();
    rechazar();
    await tick();
    expect(peticiones).not.toHaveBeenCalled();
    expect(document.getElementById('boton')?.textContent).toContain('Enviar');
  });

  it.each([
    { decir: '', esperado: [] },
    { decir: 'Quedan dos avisos.', esperado: ['Quedan dos avisos.'] },
    { decir: undefined, esperado: ['He abierto el panel.'] },
  ])(
    'respeta el resto "$decir" sin repetir la respuesta y admite servidores antiguos',
    async ({ decir, esperado }) => {
      const primera = 'He abierto el panel.';
      const text = [primera, decir].filter(Boolean).join(' ');
      const fetchVoz = async (url: RequestInfo | URL) => {
        if (String(url).startsWith('/api/voz/resto')) return Response.json({ text, decir });
        const eventos = [
          ...(decir === undefined ? [] : [{ tipo: 'frase', texto: primera }]),
          { tipo: 'fin', text: 'Sigo pensando', pendiente: 'id-de-prueba' },
        ];
        return new Response(`${eventos.map((e) => JSON.stringify(e)).join('\n')}\n`, {
          headers: { 'content-type': 'application/x-ndjson' },
        });
      };
      const { click, document, pronunciadas } = pagina(fetchVoz);
      const leer = document.getElementById('leer') as HTMLInputElement;
      leer.checked = true;
      await click();
      await click();
      expect(document.getElementById('chat')?.textContent).toContain(text);
      expect(pronunciadas).toEqual([...(decir === undefined ? [] : [primera]), ...esperado]);
    },
  );
});

it.each([[{ readyState: 'ended', stop() {} }], []].map((tracks) => ({ tracks })))(
  'no envía al faltar una pista viva ($tracks.length pistas)',
  async ({ tracks }) => {
    const peticiones = vi.fn<typeof fetch>();
    const { click, document } = pagina(peticiones, undefined, tracks);
    await click();
    await click();
    expect(peticiones).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('No he enviado la grabación.');
  },
);

it('Voz Live conserva el límite total aunque sigan llegando fragmentos', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const peticiones = vi.fn<typeof fetch>();
    // Sustituye solo el transporte: ejecuta el watchdog real montado en /voz.
    const { contexto, document } = pagina(
      peticiones,
      undefined,
      undefined,
      true,
      `
      globalThis.señalPrueba = null; globalThis.eventoPrueba = null;
      enviarLlamadaV1 = function (_audio, _mime, _headers, signal, evento) {
        globalThis.señalPrueba = signal; globalThis.eventoPrueba = evento;
        return new Promise(function (_resolve, reject) {
          signal.addEventListener('abort', function () { reject(new Error('abortada')); });
        });
      };
      mandar(new Blob(['prueba']), 'audio/wav');
    `,
    );
    for (const ms of [50_000, 50_000, 19_999]) {
      await vi.advanceTimersByTimeAsync(ms);
      expect(runInContext('señalPrueba.aborted', contexto)).toBe(false);
      runInContext("eventoPrueba({ tipo: 'actividad' })", contexto);
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(runInContext('señalPrueba.aborted', contexto)).toBe(true);
    expect(document.getElementById('chat')?.textContent).toContain(
      'Se agotó el tiempo de la llamada.',
    );
    expect(peticiones).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
