import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { PanelStop } from '../src/daemon/panel-stop.js';
import { Store } from '../src/db.js';
import { startWebUi } from '../src/webui/server.js';
import { crearLecturaTareas } from '../src/webui/tareas.js';
import { renderVozPage } from '../src/webui/voz-page.js';

const ruta = '/api/seguimiento?vista=ultimo-encargo';
const token = 'token-panel-de-prueba';
const resumen = 'En el último registro, hay un paso sin confirmar en el iPhone.';
const tick = () => new Promise<void>((ok) => setImmediate(ok));
const json = (dato: unknown, status = 200) =>
  new Response(JSON.stringify(dato), { status, headers: { 'Content-Type': 'application/json' } });

function porVoz(
  respuesta: typeof fetch,
  opcion: { token?: string; enLinea?: boolean; html?: string } = {},
) {
  const { document, window: dom } = parseHTML(opcion.html ?? renderVozPage());
  const script = Array.from(document.querySelectorAll('script')).find((s) =>
    s.textContent?.includes('function mandar('),
  )?.textContent;
  if (!script) throw new Error('No se encuentra el cliente real de /voz.');
  const get = vi.fn(respuesta);
  const micro = vi.fn();
  const sonido = vi.fn();
  const tts = vi.fn();
  const storage = vi.fn((k: string) => (k.endsWith('token') ? (opcion.token ?? token) : '0'));
  const eventos = new EventTarget();
  let visible = true;
  Object.defineProperty(document, 'visibilityState', {
    get: () => (visible ? 'visible' : 'hidden'),
  });
  const temporizador = new Map<number, () => void>();
  let id = 0;
  runInNewContext(script, {
    document,
    window: {
      addEventListener: eventos.addEventListener.bind(eventos),
      speechSynthesis: { speak: tts },
      // Sesión por cookie (PR6): sin token de arranque, estado 'sin'.
      asistentaSesion: {
        listo: Promise.resolve(opcion.token === '' ? 'sin' : 'ok'),
        cabeceras: (extra?: Record<string, string>) => ({
          'X-Asistenta-Panel': '1',
          ...(extra ?? {}),
        }),
      },
    },
    fetch: get,
    URLSearchParams,
    location: { hash: '' },
    localStorage: { getItem: storage },
    navigator: { onLine: opcion.enLinea !== false, mediaDevices: { getUserMedia: micro } },
    AbortController,
    Audio: class {
      play = sonido;
    },
    setTimeout: (callback: () => void) => {
      const n = ++id;
      temporizador.set(n, callback);
      return n;
    },
    clearTimeout: (n: number) => temporizador.delete(n),
    setInterval: () => 1,
    clearInterval() {},
  });
  const boton = document.querySelector<HTMLButtonElement>('#ver-ultimo-encargo');
  const estado = document.getElementById('estado-ultimo-encargo');
  expect(boton?.textContent).toBe('Ver último encargo');
  expect(boton?.getAttribute('type')).toBe('button');
  expect(boton?.getAttribute('aria-controls')).toBe(estado?.id);
  expect(estado?.getAttribute('role')).toBe('status');
  if (!boton || !estado) throw new Error('Falta el control de lectura.');
  const pulsar = async () => {
    boton.click();
    await tick();
  };
  return {
    boton,
    estado,
    get,
    micro,
    tts,
    sonido,
    pulsar,
    chat: () => document.getElementById('chat')?.textContent,
    relojes: () => temporizador.size,
    ocultar: () => {
      visible = false;
      document.dispatchEvent(new dom.Event('visibilitychange'));
    },
    mostrar: () => {
      visible = true;
      document.dispatchEvent(new dom.Event('visibilitychange'));
    },
    cerrar: () => eventos.dispatchEvent(new Event('pagehide')),
    cambiarSesion: () =>
      eventos.dispatchEvent(Object.assign(new Event('storage'), { key: 'asistenta.webui.sesion' })),
    tiempoAgotado: () => {
      for (const vencer of temporizador.values()) vencer();
    },
  };
}

describe('Último encargo en /voz, sin enviar una orden', () => {
  it('solo una consulta GET explícita, sin STT/voz, sin caché ni turno', async () => {
    const d = Promise.withResolvers<Response>();
    const p = porVoz(async () => d.promise);
    expect(p.get).not.toHaveBeenCalled();
    await p.pulsar();
    await p.pulsar();
    expect(p.boton.hasAttribute('aria-busy')).toBe(true);
    expect(p.get.mock.calls).toEqual([
      [
        ruta,
        {
          method: 'GET',
          headers: { 'X-Asistenta-Panel': '1' },
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: expect.any(AbortSignal),
        },
      ],
    ]);
    d.resolve(json({ text: resumen }));
    await tick();
    expect(p.estado.textContent).toBe(resumen);
    expect(p.boton.hasAttribute('aria-busy')).toBe(false);
    expect(p.chat()).toBe('');
    expect(p.micro).not.toHaveBeenCalled();
    expect(p.tts).not.toHaveBeenCalled();
    expect(p.sonido).not.toHaveBeenCalled();
    expect(p.relojes()).toBe(0);
  });

  it.each([
    [401, { text: 'Dato de otra sesión' }, 'Vuelve a abrir Voz'],
    [403, { text: 'Dato de otra sesión' }, 'Vuelve a abrir Voz'],
    [503, { text: 'Dato de otra sesión' }, 'No se pudo consultar'],
    [200, { text: 'Dato de otra sesión', local: { ref: 'a'.repeat(32) } }, 'No se pudo consultar'],
    [200, { text: 'Dato de otra sesión', tareas: [] }, 'No se pudo consultar'],
  ] as const)(
    '%i: no reaparece un resultado anterior ni se pintan campos fuera del resumen',
    async (status, dato, aviso) => {
      let n = 0;
      const p = porVoz(async () => (++n === 1 ? json({ text: resumen }) : json(dato, status)));
      await p.pulsar();
      expect(p.estado.textContent).toBe(resumen);
      await p.pulsar();
      expect(p.estado.textContent).toContain(aviso);
      expect(p.estado.textContent).not.toMatch(/Dato de otra sesión|iPhone/);
      expect(p.get).toHaveBeenCalledTimes(2);
      expect(p.get.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
      expect(p.relojes()).toBe(0);
    },
  );

  it('explica el vacío y los cortes sin inventar ni reutilizar estado', async () => {
    const sinRegistro = 'No tengo un estado reciente que pueda mostrarte.';
    let n = 0;
    const p = porVoz(async () => {
      if (++n === 1) return json({ text: sinRegistro });
      if (n === 2) throw new TypeError('no hay red');
      return new Response('{"text":');
    });
    await p.pulsar();
    expect(p.estado.textContent).toBe(sinRegistro);
    for (let i = 0; i < 2; i++) {
      await p.pulsar();
      expect(p.estado.textContent).toBe('No se pudo consultar el último encargo.');
    }
  });

  it('sin sesión o conexión no solicita nada', async () => {
    const b = vi.fn(async () => json({ text: resumen }));
    const p = porVoz(b, { token: '' });
    await p.pulsar();
    expect(p.estado.textContent).toContain('Vuelve a abrir Voz');
    const q = porVoz(b, { enLinea: false });
    await q.pulsar();
    expect(q.estado.textContent).toContain('Sin conexión');
    expect(b).not.toHaveBeenCalled();
  });

  it.each(['ocultar', 'cerrar', 'cambiarSesion', 'tiempoAgotado'] as const)(
    '%s invalida la lectura pendiente; nada reaparece tarde',
    async (evento) => {
      const d = Promise.withResolvers<Response>();
      const p = porVoz(async () => d.promise);
      await p.pulsar();
      p[evento]();
      expect(p.get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      d.resolve(json({ text: resumen }));
      await tick();
      p.mostrar();
      expect(p.estado.textContent).toBe(
        evento === 'tiempoAgotado' ? 'No se pudo consultar el último encargo.' : '',
      );
      expect(p.get).toHaveBeenCalledOnce();
      expect(p.relojes()).toBe(0);
      if (evento === 'cambiarSesion') {
        await p.pulsar();
        expect(p.estado.textContent).toContain('Vuelve a abrir Voz');
        expect(p.get).toHaveBeenCalledOnce();
      }
    },
  );
});

it('HTML servido y GET reales conservan el intento del PC; otra sesión o titular no ven el estado', async () => {
  const titular = 371;
  let owner = titular;
  const db = new Store(':memory:');
  const panelStop = new PanelStop(titular);
  const turno = panelStop.reintentos.iniciar();
  const recibo = panelStop.reintentos.terminar(turno, { text: 'Sin modelo.', outage: true }).recibo;
  const lectura = crearLecturaTareas('.', db, { kind: 'start', token }, titular);
  const encargo = lectura.encargos.iniciar(
    { cuenta: 'main', owner },
    'Pon la tele y busca en el PC',
    () => true,
  );
  expect(encargo).toBeDefined();
  encargo?.antes('lectura', 'browser', 'snapshot', false);
  encargo?.despues('lectura', { bloqueado: false, fallo: false, respuesta: true });
  const mismoEstado = lectura.encargos.consulta('/encargo', owner, new AbortController().signal);
  expect(mismoEstado).toMatch(/PC/);
  const escribir = vi.spyOn(db, 'kvSet');
  const reemplazar = vi.spyOn(db, 'kvReemplazarSi');
  const metas = vi.fn(() => {
    throw new Error('No se leen las metas para un solo encargo.');
  });
  const registrar = vi.fn((corte: AbortController) => panelStop.registrar(corte));
  const agente = vi.fn(async () => ({ text: 'No se debe abrir un turno.' }));
  const backend = lectura.panel(() => owner, metas);
  const cargarSeguimiento = vi.spyOn(backend, 'seguimiento');
  const web = await startWebUi({
    token,
    status: () => ({}),
    memory: () => [],
    sessions: () => [],
    auditVerify: () => ({}),
    ...backend,
    registrarTurno: registrar,
    chat: agente,
  });
  try {
    const html = await (await fetch(`${web.url}/voz`)).text();
    // Canje real token -> cookie; la lectura viaja con la cookie, sin Bearer.
    const canje = await fetch(`${web.url}/api/sesion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Asistenta-Panel': '1' },
      body: JSON.stringify({ token }),
    });
    expect(canje.status).toBe(200);
    let cookie = (canje.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const coger: typeof fetch = async (recurso, init) => {
      expect(recurso).toBe(ruta);
      const r = await fetch(new URL(String(recurso), web.url), {
        ...init,
        headers: { ...(init?.headers as Record<string, string>), Cookie: cookie },
      });
      expect(r.headers.get('cache-control')).toBe('no-store');
      return r;
    };
    const voz = porVoz(coger, { html });
    expect(cargarSeguimiento).not.toHaveBeenCalled();
    await voz.pulsar();
    await vi.waitFor(() => expect(voz.estado.textContent).toBe(mismoEstado));
    expect(cargarSeguimiento).toHaveBeenCalledExactlyOnceWith('ultimo-encargo');

    cookie = 'pa_sesion=revocada';
    const otro = porVoz(coger, { html, token: 'token-anterior-revocado' });
    await otro.pulsar();
    await vi.waitFor(() => expect(otro.estado.textContent).toContain('Vuelve a abrir Voz'));
    expect(cargarSeguimiento).toHaveBeenCalledTimes(1);

    owner = titular + 1;
    cookie = (canje.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    await voz.pulsar();
    await vi.waitFor(() =>
      expect(voz.estado.textContent).toBe('No se pudo consultar el último encargo.'),
    );
    expect(cargarSeguimiento).toHaveBeenCalledTimes(2);
    expect(otro.estado.textContent).not.toContain('PC');
    expect(voz.estado.textContent).not.toContain('PC');
    expect(metas).not.toHaveBeenCalled();
    expect(registrar).not.toHaveBeenCalled();
    expect(agente).not.toHaveBeenCalled();
    expect(escribir).not.toHaveBeenCalled();
    expect(reemplazar).not.toHaveBeenCalled();
    expect(panelStop.reintentos.vigente(turno)).toBe(true);
    expect(recibo && panelStop.reintentos.tomar(turno, recibo)).toBeTypeOf('symbol');
  } finally {
    await web.close();
    db.close();
  }
});
