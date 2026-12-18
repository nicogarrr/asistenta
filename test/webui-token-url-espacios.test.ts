import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { renderSesionScript } from '../src/webui/sesion-cliente.js';

// Primer uso en Windows: el enlace del panel se copia a menudo con un espacio
// o un salto de línea al final. Ese token no coincidía nunca y el panel pedía
// el token una y otra vez aunque fuera el bueno. El canje por cookie
// (sesion-cliente.ts) recorta igual que antes y no guarda el token.
async function abrir(search: string, guardado: string | null = null) {
  const almacen = new Map<string, string>();
  if (guardado !== null) almacen.set('asistenta.webui.token', guardado);
  const canjes: string[] = [];
  const urls: string[] = [];
  const window: Record<string, unknown> = {
    location: { search, pathname: '/', hash: '' },
    history: { replaceState: (_a: unknown, _b: string, url: string) => urls.push(url) },
  };
  runInNewContext(renderSesionScript(), {
    window,
    localStorage: {
      getItem: (k: string) => almacen.get(k) ?? null,
      setItem: (k: string, v: string) => almacen.set(k, v),
      removeItem: (k: string) => almacen.delete(k),
    },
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
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  const sesion = window.asistentaSesion as { listo: Promise<string> };
  const estado = await sesion.listo;
  return { estado, canjes, guardado: almacen.get('asistenta.webui.token'), urls };
}

describe('panel: token de la URL con espacios', () => {
  it('recorta el salto de línea y los espacios antes de canjear, sin guardarlo', async () => {
    const r = await abrir('?token=%20abc123%0A%20');
    expect(r.estado).toBe('ok');
    expect(r.canjes).toEqual(['abc123']);
    expect(r.guardado).toBeUndefined();
    expect(r.urls).toEqual(['/']);
  });

  it('un token guardado antes con espacios también se recorta al migrar', async () => {
    const r = await abrir('', 'abc123\n');
    expect(r.canjes).toEqual(['abc123']);
  });

  it('un token solo con espacios no pisa el bueno guardado', async () => {
    const r = await abrir('?token=%20%20', 'bueno');
    expect(r.canjes).toEqual(['bueno']);
  });
});
