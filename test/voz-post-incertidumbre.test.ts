import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { expect, it, vi } from 'vitest';
import { startWebUi } from '../src/webui/server.js';

const token = 'p'.repeat(32);
const nota = 'nota de prueba, sin audio físico';
const tick = () => new Promise<void>((ok) => setImmediate(ok));
const espera = async (revisar: () => void) => vi.waitFor(revisar, { interval: 5, timeout: 3_000 });

/** Servidor de /voz real y proxy local: la acción es un contador, no internet ni dispositivos. */
async function fixture(
  caso:
    | 'antes de cabecera'
    | 'solo oyendo'
    | 'fin incompleto'
    | 'json inválido'
    | 'fallo pensar'
    | 'oir flujo'
    | 'oir json'
    | 'offline'
    | 'en espera',
) {
  const contador = { posts: 0, stt: 0, efectos: 0 };
  const soltar = Promise.withResolvers<void>();
  const retenida = Promise.withResolvers<void>();
  const chat = vi.fn(async () => {
    contador.efectos++;
    if (caso === 'fallo pensar' && contador.efectos === 1)
      throw new Error('Falló tras efecto sintético');
    return { text: 'Resultado confirmado de la operación simulada.' };
  });
  const web = await startWebUi({
    token,
    status: () => ({}),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({}),
    transcribe: async () =>
      ++contador.stt === 1 && caso.startsWith('oir ') ? ' ' : 'orden simulada',
    chat,
  });
  // La página ya no usa el token maestro en cada petición. El navegador
  // aporta la cookie HttpOnly de su sesión al POST de voz.
  const login = await fetch(`${web.url}/api/sesion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Asistenta-Panel': '1' },
    body: JSON.stringify({ token }),
  });
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  expect(cookie).toBeTruthy();
  const proxy = createServer((req, res) => {
    void (async () => {
      const n = ++contador.posts;
      const buffers = [];
      for await (const parte of req) buffers.push(Buffer.from(parte));
      const body = Buffer.concat(buffers);
      expect(body.toString()).toBe(nota);
      const anterior = contador.efectos;
      const r = await fetch(new URL(req.url ?? '/api/voz', web.url), {
        method: 'POST',
        body,
        headers: {
          Cookie: req.headers.cookie ?? '',
          'X-Asistenta-Panel': String(req.headers['x-asistenta-panel'] ?? ''),
          'Content-Type': req.headers['content-type'] ?? '',
          Accept:
            (caso === 'json inválido' || caso === 'oir json') && n === 1
              ? 'application/json'
              : (req.headers.accept ?? ''),
        },
      });
      const bus = await r.text();
      if (n === 1 && caso === 'en espera') {
        retenida.resolve();
        await soltar.promise;
        if (res.destroyed) return;
      }
      const rotura =
        n === 1 &&
        ['antes de cabecera', 'solo oyendo', 'fin incompleto', 'json inválido'].includes(caso);
      if (rotura) {
        expect(contador.efectos).toBe(anterior + 1);
        expect(bus).toContain('Resultado confirmado de la operación simulada.');
      }
      res.setHeader('content-type', r.headers.get('content-type') ?? '');
      res.statusCode = r.status;
      if (rotura && caso === 'antes de cabecera') {
        res.destroy();
        return;
      }
      if (rotura && caso === 'solo oyendo') {
        res.end(`${bus.split('\n')[0]}\n`);
        return;
      }
      if (rotura && caso === 'json inválido') {
        res.end(bus.slice(0, -2));
        return;
      }
      if (rotura && caso === 'fin incompleto') {
        res.end(bus.slice(0, bus.lastIndexOf('{"tipo":"fin"') + 12));
        return;
      }
      res.end(bus);
    })().catch((err) => {
      res.statusCode = 502;
      res.end(String(err));
    });
  });
  await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok));
  const destino = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const pagina = async () => {
    let tope = () => {};
    const { document } = parseHTML(await (await fetch(new URL('/voz', web.url))).text());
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
          this.ondataavailable?.({ data: new Blob([nota]) });
          this.onstop?.();
        });
      }
    }
    const nav = {
      onLine: caso !== 'offline',
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
    };
    const peticiones = vi.fn<typeof fetch>((url, opts) => {
      const navegadorHeaders = new Headers(opts?.headers);
      if (cookie) navegadorHeaders.set('Cookie', cookie);
      return fetch(new URL(String(url), destino), { ...opts, headers: navegadorHeaders });
    });
    runInNewContext(script, {
      document,
      MediaRecorder,
      AbortController,
      URLSearchParams,
      TextDecoder,
      Blob,
      window: { MediaRecorder, TextDecoder, addEventListener() {} },
      location: { hash: '' },
      navigator: nav,
      localStorage: {
        getItem: (k: string) => (k.endsWith('token') ? token : '0'),
      },
      fetch: peticiones,
      Audio: class {
        play() {}
        pause() {}
        removeAttribute() {}
        load() {}
      },
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: (callback: () => void, ms: number) => {
        if (ms === 60_000) tope = callback;
        return 1;
      },
      clearTimeout() {},
    });
    const click = async (id = 'boton') => {
      document.getElementById(id)?.click();
      await tick();
    };
    const habla = async () => {
      await click();
      await click();
    };
    return { document, click, habla, nav, peticiones, agotarTiempo: () => tope() };
  };
  return {
    pagina,
    contador,
    liberarRespuesta: soltar.resolve,
    retenida: retenida.promise,
    cerrar: async () => {
      soltar.resolve();
      proxy.closeAllConnections();
      await new Promise<void>((ok, err) => proxy.close((e) => (e ? err(e) : ok())));
      await web.close();
    },
  };
}

it.each([
  'antes de cabecera',
  'solo oyendo',
  'fin incompleto',
  'json inválido',
  'fallo pensar',
] as const)(
  'si se perdió la confirmación (%s), el clic de reintento no repite la acción',
  async (caso) => {
    const f = await fixture(caso);
    try {
      const p = await f.pagina();
      await p.habla();
      await espera(() => {
        expect(f.contador.efectos).toBe(1);
        expect(p.document.getElementById('chat')?.textContent).not.toBe('');
        expect(p.document.getElementById('estado')?.textContent).not.toMatch(
          /^Pensando|^Oyendo|^Grabando/,
        );
      });
      // Da igual si la notificación de falta de confirmación fue antes o después de un onOido.
      await p.click('reintentar');
      if (p.peticiones.mock.calls.length > 1) {
        await espera(() => expect(f.contador.efectos).toBe(2));
      }
      expect(p.peticiones).toHaveBeenCalledTimes(1);
      expect(f.contador).toEqual({ posts: 1, stt: 1, efectos: 1 });
      const texto = p.document.getElementById('chat')?.textContent ?? '';
      expect(texto).toContain('No he podido confirmar el resultado');
      expect(texto).not.toMatch(/pulsa.*reintentar|prueba otra vez/i);
      expect(p.document.getElementById('reintentar')?.hidden).toBe(true);
    } finally {
      await f.cerrar();
    }
  },
);

it.each(['oir flujo', 'oir json', 'offline'] as const)(
  'sí permite un reintento seguro: %s',
  async (caso) => {
    const f = await fixture(caso);
    try {
      const p = await f.pagina();
      await p.habla();
      await espera(() => expect(p.document.getElementById('reintentar')?.hidden).toBe(false));
      expect(f.contador.efectos).toBe(0);
      p.nav.onLine = true;
      await p.click('reintentar');
      await espera(() => expect(f.contador.efectos).toBe(1));
      expect(f.contador.posts).toBe(caso === 'offline' ? 1 : 2);
    } finally {
      await f.cerrar();
    }
  },
);

it('ni carga de página ni nueva grabación son un reintento identificado', async () => {
  const f = await fixture('fin incompleto');
  try {
    const p = await f.pagina();
    await p.habla();
    await espera(() => expect(f.contador.efectos).toBe(1));
    const recarga = await f.pagina();
    await recarga.click('reintentar');
    expect(f.contador.efectos).toBe(1);
    // El equipo sigue siendo el mismo. Una orden nueva introducida por el usuario no
    // lleva identificador de la anterior, incluso si su grabación es byte a byte igual.
    await recarga.habla();
    await espera(() => expect(f.contador.efectos).toBe(2));
  } finally {
    await f.cerrar();
  }
});

it.each(['tope', 'interrupción'] as const)(
  'dos turnos seguidos: %s con la acción anterior ya ejecutada',
  async (modo) => {
    const f = await fixture('en espera');
    try {
      const p = await f.pagina();
      await p.habla();
      await f.retenida;
      expect(f.contador).toEqual({ posts: 1, stt: 1, efectos: 1 });
      if (modo === 'tope') {
        p.agotarTiempo();
        await espera(() =>
          expect(p.document.getElementById('estado')?.textContent).toMatch(
            /No he podido confirmar el resultado|Pulsa «Reintentar»/,
          ),
        );
        await p.click('reintentar');
        if (p.peticiones.mock.calls.length > 1) {
          await espera(() => expect(f.contador.efectos).toBe(2));
        }
        expect(f.contador.efectos).toBe(1);
        expect(p.peticiones).toHaveBeenCalledTimes(1);
        expect(p.document.getElementById('reintentar')?.hidden).toBe(true);
        await p.click(); // una grabación nueva, no el mismo audio reenviado
      } else {
        await p.click(); // interrumpe, e inicia otra grabación por acción del usuario
      }
      expect(p.peticiones.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(p.document.getElementById('boton')?.textContent).toContain('Enviar');
      await p.click();
      await espera(() => expect(f.contador.efectos).toBe(2));
      await espera(() =>
        expect(p.document.getElementById('estado')?.textContent).toContain(
          'Pulsa el botón y habla',
        ),
      );
      const texto = p.document.getElementById('chat')?.textContent ?? '';
      expect(texto.match(/Resultado confirmado de la operación simulada/g)).toHaveLength(1);
      expect(p.peticiones.mock.calls[0]?.[1]?.body).not.toBe(p.peticiones.mock.calls[1]?.[1]?.body);
      f.liberarRespuesta();
      await tick();
      expect(f.contador).toEqual({ posts: 2, stt: 2, efectos: 2 });
      expect(p.document.getElementById('reintentar')?.hidden).toBe(true);
    } finally {
      await f.cerrar();
    }
  },
);
