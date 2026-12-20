import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { renderSesionScript } from '../src/webui/sesion-cliente.js';

// Sesión web (PR6): el token que llega una vez (fragmento del lanzador,
// ?token= heredado o localStorage de una versión anterior) se canjea en
// /api/sesion por una cookie HttpOnly y desaparece de la URL y del
// almacenamiento. Sin localStorage (modo privado estricto) el canje funciona
// igual: la cookie no depende de él.
interface Arranque {
  estado: string;
  canjes: string[];
  urls: string[];
  almacen: Map<string, string>;
}

async function abrir(
  search: string,
  opts: {
    hash?: string;
    guardado?: string;
    bloqueado?: boolean;
    respuestaOk?: boolean;
  } = {},
): Promise<Arranque> {
  const almacen = new Map<string, string>();
  if (opts.guardado) almacen.set('asistenta.webui.token', opts.guardado);
  const canjes: string[] = [];
  const urls: string[] = [];
  const window: Record<string, unknown> = {
    location: { search, pathname: '/', hash: opts.hash ?? '' },
    history: { replaceState: (_a: unknown, _b: string, url: string) => urls.push(url) },
  };
  const localStorage = opts.bloqueado
    ? {
        getItem: () => {
          throw new Error('SecurityError');
        },
        setItem: () => {
          throw new Error('SecurityError');
        },
        removeItem: () => {
          throw new Error('SecurityError');
        },
      }
    : {
        getItem: (k: string) => almacen.get(k) ?? null,
        setItem: (k: string, v: string) => almacen.set(k, v),
        removeItem: (k: string) => almacen.delete(k),
      };
  runInNewContext(renderSesionScript(), {
    window,
    localStorage,
    document: { dispatchEvent: () => true },
    CustomEvent: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    URLSearchParams,
    JSON,
    Promise,
    fetch: async (_ruta: string, init: { body: string }) => {
      canjes.push(JSON.parse(init.body).token as string);
      const ok = opts.respuestaOk !== false;
      return { ok, status: ok ? 200 : 401, json: async () => ({ ok }) };
    },
  });
  const sesion = window.asistentaSesion as { listo: Promise<string> };
  return { estado: await sesion.listo, canjes, urls, almacen };
}

describe('panel: canje del token por cookie de sesión', () => {
  it('canjea el token del enlace aunque no se pueda guardar nada', async () => {
    const r = await abrir('?token=abc123', { bloqueado: true });
    expect(r.estado).toBe('ok');
    expect(r.canjes).toEqual(['abc123']);
    expect(r.urls).toEqual(['/']);
  });

  it('el enlace nuevo gana al token viejo guardado y lo borra', async () => {
    const r = await abrir('?token=nuevo', { guardado: 'viejo' });
    expect(r.canjes).toEqual(['nuevo']);
    expect(r.almacen.has('asistenta.webui.token')).toBe(false);
  });

  it('consume el fragmento del lanzador y conserva la consulta', async () => {
    const r = await abrir('?vista=tareas', { hash: '#paToken=nuevo%2B1', bloqueado: true });
    expect(r.canjes).toEqual(['nuevo+1']);
    expect(r.urls).toEqual(['/?vista=tareas']);
  });

  it('el enlace antiguo limpia solo su token y conserva un ancla ajena', async () => {
    const r = await abrir('?token=antiguo', { hash: '#tgWebAppData=dato', bloqueado: true });
    expect(r.canjes).toEqual(['antiguo']);
    expect(r.urls).toEqual(['/#tgWebAppData=dato']);
  });

  it('sin token en el enlace migra el guardado y lo borra tras canjear', async () => {
    const r = await abrir('', { guardado: 'guardado' });
    expect(r.estado).toBe('ok');
    expect(r.canjes).toEqual(['guardado']);
    expect(r.almacen.has('asistenta.webui.token')).toBe(false);
    expect(r.almacen.get('asistenta.webui.sesion')).toBe('1');
  });

  it('si el PC rechaza el token guardado, se borra y el estado es sin sesión', async () => {
    const r = await abrir('', { guardado: 'caducado', respuestaOk: false });
    expect(r.estado).toBe('sin');
    expect(r.almacen.has('asistenta.webui.token')).toBe(false);
  });

  it('sin token ni guardado no canjea nada: puede haber cookie de otra visita', async () => {
    const r = await abrir('');
    expect(r.estado).toBe('desconocida');
    expect(r.canjes).toEqual([]);
  });
});
