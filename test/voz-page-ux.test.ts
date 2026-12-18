import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { avatarConfig } from '../src/webui/avatar.js';
import { renderVozPage } from '../src/webui/voz-page.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function montarVoz(
  opciones: {
    vozLive?: boolean;
    search?: string;
    fetch?: typeof globalThis.fetch;
    writeText?: (t: string) => Promise<void>;
  } = {},
) {
  const html = renderVozPage(avatarConfig(), opciones.vozLive ?? false);
  const { document, window: dom } = parseHTML(html);
  const script = Array.from(document.querySelectorAll('script')).find((s) =>
    s.textContent?.includes('function mandar('),
  )?.textContent;
  if (!script) throw new Error('Falta el cliente de /voz');

  const grabadores: MediaRecorderMock[] = [];
  class MediaRecorderMock {
    state = 'inactive';
    ondataavailable?: (e: { data: Blob }) => void;
    onstop?: () => void;
    constructor() {
      grabadores.push(this);
    }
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

  const speechSynthesis = {
    speaking: false,
    cancel: vi.fn(() => {
      speechSynthesis.speaking = false;
    }),
    speak: vi.fn((u: { onend?: () => void }) => {
      speechSynthesis.speaking = true;
      void u;
    }),
  };

  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimer = 0;

  const microTracksStop = vi.fn();
  const getUserMedia = vi.fn(async () => ({
    getTracks: () => [{ stop: microTracksStop }],
  }));

  const clipboard = opciones.writeText ? { writeText: vi.fn(opciones.writeText) } : undefined;
  const fetchMock =
    opciones.fetch ??
    vi.fn<typeof fetch>(async () => Response.json({ text: 'Respuesta de prueba.' }));

  runInNewContext(script, {
    document,
    window: {
      speechSynthesis,
      MediaRecorder: MediaRecorderMock,
      addEventListener: () => {},
      TextDecoder,
      asistentaSesion: {
        listo: Promise.resolve('ok'),
        cabeceras: (extra?: Record<string, string>) => ({
          'X-Asistenta-Panel': '1',
          ...(extra ?? {}),
        }),
      },
    },
    speechSynthesis,
    SpeechSynthesisUtterance: class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    },
    MediaRecorder: MediaRecorderMock,
    fetch: fetchMock,
    AbortController,
    URLSearchParams,
    TextDecoder,
    Blob,
    Promise,
    Audio: class {
      play() {}
      pause() {}
      removeAttribute() {}
      load() {}
    },
    location: { hash: '', search: opciones.search ?? '' },
    localStorage: { getItem: () => '0' },
    navigator: {
      mediaDevices: { getUserMedia },
      clipboard,
      onLine: true,
    },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn: () => void, ms: number) => {
      const id = ++nextTimer;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
  });

  const dispararTecla = (
    key: string,
    extra: {
      code?: string;
      repeat?: boolean;
      ctrlKey?: boolean;
      altKey?: boolean;
      metaKey?: boolean;
      target?: EventTarget | null;
    } = {},
  ) => {
    const ev = new dom.Event('keydown', { bubbles: true, cancelable: true }) as Event & {
      key: string;
      code: string;
      repeat: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      metaKey: boolean;
    };
    ev.key = key;
    ev.code = extra.code ?? (key === ' ' ? 'Space' : key);
    ev.repeat = Boolean(extra.repeat);
    ev.ctrlKey = Boolean(extra.ctrlKey);
    ev.altKey = Boolean(extra.altKey);
    ev.metaKey = Boolean(extra.metaKey);
    if (extra.target && typeof (extra.target as EventTarget).dispatchEvent === 'function') {
      (extra.target as EventTarget).dispatchEvent(ev);
    } else {
      document.dispatchEvent(ev);
    }
    return ev;
  };

  return {
    html,
    document,
    dom,
    fetchMock,
    grabadores,
    speechSynthesis,
    clipboard,
    timers,
    dispararTecla,
  };
}

describe('/voz J.A.R.V.I.S. Cockpit UX', () => {
  it('cumple los invariantes de marcado, seguridad y estilos', () => {
    const html = renderVozPage();
    expect(html).toContain('id="modo-voz-chip"');
    expect(html).toContain('id="limpiar-chat"');
    expect(html).toContain('aria-keyshortcuts="Space"');
    expect(html).toContain('btn-copiar-voz');
    expect(html).toContain('chat.replaceChildren()');
    expect(html).toContain("document.addEventListener('keydown'");
    expect(html).toContain("ev.code === 'Space'");
    expect(html).toContain("ev.key === 'Escape'");
    expect(html).toContain('TEXTAREA');
    expect(html).toContain('INPUT');
    expect(html).toContain("mandarSiVigente(wav, 'audio/wav')");
    expect(html).toContain("mandarSiVigente(audio, tipo.split(';')[0])");
    expect(html).not.toContain('innerHTML');
    expect(html).not.toMatch(/https?:\/\//i);
    for (const match of html.matchAll(/font-size:\s*(\d+)px/g)) {
      expect(Number(match[1])).toBeGreaterThanOrEqual(13);
    }
  });

  it('actualiza #modo-voz-chip entre VOZ · PC y VOZ · EN VIVO', () => {
    const pc = montarVoz({ vozLive: false, search: '' });
    expect(pc.document.getElementById('modo-voz-chip')?.textContent).toBe('VOZ · PC');

    const soloFlag = montarVoz({ vozLive: true, search: '' });
    expect(soloFlag.document.getElementById('modo-voz-chip')?.textContent).toBe('VOZ · PC');

    const vivo = montarVoz({ vozLive: true, search: '?llamar=1' });
    expect(vivo.document.getElementById('modo-voz-chip')?.textContent).toBe('VOZ · EN VIVO');
  });

  it('#limpiar-chat vacía #chat con replaceChildren() y actualiza #estado', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ text: 'Hola desde PC.' }));
    const { document, dom } = montarVoz({ fetch: fetchMock });
    const dictado = document.getElementById('dictado') as HTMLFormElement;
    const dictadoTexto = document.getElementById('dictado-texto') as HTMLTextAreaElement;
    dictadoTexto.value = 'Buenos días';
    dictado.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }));
    await tick();

    const chat = document.getElementById('chat');
    expect(chat?.children.length).toBeGreaterThanOrEqual(2);

    document.getElementById('limpiar-chat')?.click();
    expect(chat?.children.length).toBe(0);
    expect(document.getElementById('estado')?.textContent).toBe(
      'Conversación limpiada. Pulsa el botón o Espacio para hablar.',
    );
  });

  it('añade botón Copiar en burbujas del asistente, copia el texto y restaura etiqueta tras 1400ms', async () => {
    const writeText = vi.fn(async () => {});
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ text: 'Texto exacto para copiar.' }),
    );
    const { document, dom, timers } = montarVoz({ fetch: fetchMock, writeText });
    const dictado = document.getElementById('dictado') as HTMLFormElement;
    const dictadoTexto = document.getElementById('dictado-texto') as HTMLTextAreaElement;
    dictadoTexto.value = 'Dime algo';
    dictado.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }));
    await tick();

    const btnCopiar = document.querySelector<HTMLButtonElement>('.ella .btn-copiar-voz');
    expect(btnCopiar).toBeTruthy();
    expect(btnCopiar?.getAttribute('aria-label')).toBe('Copiar respuesta');
    expect(btnCopiar?.textContent).toBe('Copiar');
    expect(document.querySelector('.yo .btn-copiar-voz')).toBeNull();

    btnCopiar?.click();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('Texto exacto para copiar.');
    await tick();
    expect(btnCopiar?.textContent).toBe('Copiado');

    const temporizadorRestaurar = Array.from(timers.values()).find((t) => t.ms === 1400);
    expect(temporizadorRestaurar).toBeDefined();
    temporizadorRestaurar?.fn();
    expect(btnCopiar?.textContent).toBe('Copiar');
  });

  it('ignora sin errores un fallo al copiar al portapapeles', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('permiso denegado');
    });
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ text: 'Respuesta.' }));
    const { document, dom } = montarVoz({ fetch: fetchMock, writeText });
    const dictado = document.getElementById('dictado') as HTMLFormElement;
    const dictadoTexto = document.getElementById('dictado-texto') as HTMLTextAreaElement;
    dictadoTexto.value = 'Prueba';
    dictado.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }));
    await tick();

    const btnCopiar = document.querySelector<HTMLButtonElement>('.ella .btn-copiar-voz');
    btnCopiar?.click();
    await tick();
    expect(btnCopiar?.textContent).toBe('Copiar');
  });

  it('Space activa #boton salvo en entradas de texto, repeticiones o modificadores', async () => {
    const { document, dispararTecla } = montarVoz();
    const boton = document.getElementById('boton') as HTMLButtonElement;
    const dictadoTexto = document.getElementById('dictado-texto') as HTMLTextAreaElement;
    const manos = document.getElementById('manos') as HTMLInputElement;
    const clicks = vi.fn();
    boton.addEventListener('click', clicks);

    dispararTecla(' ', { target: dictadoTexto });
    expect(clicks).not.toHaveBeenCalled();

    dispararTecla(' ', { target: manos });
    expect(clicks).not.toHaveBeenCalled();

    Object.defineProperty(document, 'activeElement', { value: dictadoTexto, configurable: true });
    dispararTecla(' ');
    expect(clicks).not.toHaveBeenCalled();

    Object.defineProperty(document, 'activeElement', { value: document.body, configurable: true });
    dispararTecla(' ', { repeat: true });
    dispararTecla(' ', { ctrlKey: true });
    dispararTecla(' ', { altKey: true });
    dispararTecla(' ', { metaKey: true });
    expect(clicks).not.toHaveBeenCalled();

    const ev = dispararTecla(' ', { code: 'Space' });
    expect(ev.defaultPrevented).toBe(true);
    expect(clicks).toHaveBeenCalledOnce();
  });

  it('Escape cancela la grabación activa sin enviarla y corta turno/TTS en curso', async () => {
    const pendiente = Promise.withResolvers<Response>();
    const fetchMock = vi.fn<typeof fetch>(async () => pendiente.promise);
    const { document, dispararTecla, grabadores, speechSynthesis } = montarVoz({
      fetch: fetchMock,
    });
    const dictadoTexto = document.getElementById('dictado-texto') as HTMLTextAreaElement;

    // 1. Iniciar grabación con Space y cancelar con Escape sin enviar audio.
    dispararTecla(' ');
    await tick();
    expect(grabadores[0]?.state).toBe('recording');

    dispararTecla('Escape', { target: dictadoTexto });
    expect(grabadores[0]?.state).toBe('recording');

    dispararTecla('Escape');
    await tick();
    expect(grabadores[0]?.state).toBe('inactive');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.getElementById('boton')?.textContent).toContain('Hablar');

    // 2. Enviar un turno real y abortarlo al vuelo con Escape (barge-in instantáneo).
    dispararTecla(' ');
    await tick();
    dispararTecla(' ');
    await tick();
    expect(fetchMock).toHaveBeenCalledOnce();
    const signal = fetchMock.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);

    dispararTecla('Escape');
    await tick();
    expect(signal?.aborted).toBe(true);
    expect(speechSynthesis.cancel).toHaveBeenCalled();
    expect(document.getElementById('boton')?.textContent).toContain('Hablar');
    expect(document.getElementById('estado')?.textContent).toBe('Turno cancelado.');
    pendiente.resolve(Response.json({ text: 'Respuesta tardía' }));
    await tick();
    expect(document.getElementById('chat')?.textContent).not.toContain('Respuesta tardía');
  });
});
