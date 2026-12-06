import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  corregirRecuerdoPanel,
  idMemoriaValido,
  olvidarRecuerdoPanel,
} from '../src/memoria-panel.js';
import { MemoryStore, memoryScopesFor, panelMemoryEntries } from '../src/memory.js';
import { agruparMemoria } from '../src/webui/client-format.js';
import { renderPage } from '../src/webui/page.js';
import { startWebUi } from '../src/webui/server.js';

const DUENO = '42';
const SCOPE = `telegram:dm:${DUENO}#main`;

describe('memoria visible y editable en el panel', () => {
  let dir = '';
  let memory: MemoryStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pa-memoria-panel-'));
    memory = new MemoryStore(dir, { porTema: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const leer = () => memoryScopesFor(SCOPE).read;

  it('corregir sustituye: el nuevo vale, el viejo queda en el historial con su enlace', () => {
    const e = memory.remember(SCOPE, 'Vivo en Oviedo', { tema: 'casa', tags: ['vida'] });
    const r = corregirRecuerdoPanel(memory, leer(), e.id, 'Vivo en Gijón');
    expect(r.ok).toBe(true);
    expect(r.id).toBeDefined();
    expect(r.id).not.toBe(e.id);
    const todo = memory.all(SCOPE);
    const viejo = todo.find((x) => x.id === e.id);
    const nuevo = todo.find((x) => x.id === r.id);
    expect(viejo?.supersededBy).toBe(r.id);
    expect(viejo?.text).toBe('Vivo en Oviedo');
    expect(nuevo?.text).toBe('Vivo en Gijón');
    expect(nuevo?.tema).toBe('casa');
    expect(nuevo?.tags).toEqual(['vida']);
  });

  it('corregir conserva la caducidad', () => {
    const e = memory.remember(SCOPE, 'Esta semana estoy en Sevilla', { caduca: '2099-01-01' });
    const r = corregirRecuerdoPanel(memory, leer(), e.id, 'Esta semana estoy en Cádiz');
    expect(memory.get(SCOPE, r.id as string)?.caduca).toBe('2099-01-01');
  });

  it('rechaza texto vacío, de varias líneas, largo o con pinta de clave, sin tocar nada', () => {
    const e = memory.remember(SCOPE, 'Me gusta el café');
    const malos: Array<[string, string]> = [
      ['   ', 'vacío'],
      ['uno\ndos', 'una sola línea'],
      ['x'.repeat(2001), 'largo'],
      ['mi clave es sk-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF', 'contraseña'],
    ];
    for (const [texto, frag] of malos) {
      const r = corregirRecuerdoPanel(memory, leer(), e.id, texto);
      expect(r.ok, texto).toBe(false);
      expect(r.estado).toBe(400);
      expect(r.mensaje.toLowerCase()).toContain(frag);
    }
    expect(memory.all(SCOPE)).toHaveLength(1);
    expect(memory.get(SCOPE, e.id)?.text).toBe('Me gusta el café');
  });

  it('un recuerdo ya sustituido no se corrige otra vez (409) y uno inexistente da 404', () => {
    const e = memory.remember(SCOPE, 'Trabajo en A');
    corregirRecuerdoPanel(memory, leer(), e.id, 'Trabajo en B');
    const otra = corregirRecuerdoPanel(memory, leer(), e.id, 'Trabajo en C');
    expect([otra.ok, otra.estado]).toEqual([false, 409]);
    expect(memory.all(SCOPE).filter((x) => !x.supersededBy)).toHaveLength(1);
    const nada = corregirRecuerdoPanel(memory, leer(), 'zzzz', 'algo');
    expect([nada.ok, nada.estado]).toEqual([false, 404]);
  });

  it('el mismo texto no crea un duplicado', () => {
    const e = memory.remember(SCOPE, 'Duermo ocho horas');
    const r = corregirRecuerdoPanel(memory, leer(), e.id, '  Duermo ocho horas ');
    expect(r.ok).toBe(true);
    expect(r.id).toBe(e.id);
    expect(memory.all(SCOPE)).toHaveLength(1);
  });

  it('olvidar borra solo ese recuerdo; un segundo intento da 404', () => {
    const a = memory.remember(SCOPE, 'Dato A');
    const b = memory.remember(SCOPE, 'Dato B');
    expect(olvidarRecuerdoPanel(memory, leer(), a.id)).toEqual({ ok: true, mensaje: 'Olvidado.' });
    expect(memory.all(SCOPE).map((x) => x.id)).toEqual([b.id]);
    const otra = olvidarRecuerdoPanel(memory, leer(), a.id);
    expect([otra.ok, otra.estado]).toEqual([false, 404]);
  });

  it('solo toca los ámbitos que se le dan: un recuerdo de otro chat no se borra ni se corrige', () => {
    const ajeno = memory.remember('telegram:dm:99#main', 'Secreto de otro chat');
    expect(olvidarRecuerdoPanel(memory, leer(), ajeno.id).estado).toBe(404);
    expect(corregirRecuerdoPanel(memory, leer(), ajeno.id, 'cambiado').estado).toBe(404);
    expect(memory.get('telegram:dm:99#main', ajeno.id)?.text).toBe('Secreto de otro chat');
  });

  it('idMemoriaValido: solo ids cortos sin espacios ni rutas', () => {
    expect(idMemoriaValido('m3f2a1b4')).toBe(true);
    for (const x of ['', ' ', 'a b', '../x', 'a/b', 'x'.repeat(65), 5, null, undefined]) {
      expect(idMemoriaValido(x), String(x)).toBe(false);
    }
  });

  it('agruparMemoria: por tema (sin tildes), «Sin tema» al final, lo nuevo primero, sin sustituidos', () => {
    const datos = [
      { id: 'a', text: 'viejo', date: '2026-01-01', tema: 'Zeta', tags: [] },
      { id: 'b', text: 'nuevo', date: '2026-03-01', tema: 'Zeta', tags: ['x'] },
      { id: 'c', text: 'águila', date: '2026-02-01', tema: 'árbol', tags: [] },
      { id: 'd', text: 'suelto', date: '2026-02-01', tags: [] },
      {
        id: 'e',
        text: 'sustituido',
        date: '2026-02-01',
        tema: 'Zeta',
        supersededBy: 'b',
        tags: [],
      },
      { text: 'sin id', date: '2026-02-01', tema: 'Zeta', tags: [] },
    ];
    const g = agruparMemoria(datos);
    expect(g.map((x) => x.tema)).toEqual(['árbol', 'Zeta', 'Sin tema']);
    expect(g[1]?.entradas.map((e) => e.id)).toEqual(['b', 'a']);
    expect(g[1]?.entradas[0]?.meta).toBe('01/03/2026 · #x');
    expect(agruparMemoria('no es memoria')).toEqual([]);
  });

  it('la página incluye los botones y su JS sigue siendo válido', () => {
    const html = renderPage();
    expect(html).toContain("enviar('/api/memory/forget'");
    expect(html).toContain("enviar('/api/memory/edit'");
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '');
    expect(scripts.length).toBeGreaterThan(0);
    for (const js of scripts) expect(() => new Function(js)).not.toThrow();
  });

  it('HTTP: sin token 401, id mal 400, falta texto 400, no existe 404, 503 sin dep; editar y olvidar de verdad', async () => {
    const e = memory.remember(SCOPE, 'Prefiero el té', { tema: 'gustos' });
    const srv = await startWebUi({
      token: 'secreto',
      status: () => ({}),
      sessions: () => [],
      memory: (scope?: string) => panelMemoryEntries(memory, scope, DUENO),
      auditVerify: () => ({}),
      memoryForget: (id, scope) =>
        olvidarRecuerdoPanel(memory, memoryScopesFor(scope ?? SCOPE).read, id),
      memoryEdit: (id, text, scope) =>
        corregirRecuerdoPanel(memory, memoryScopesFor(scope ?? SCOPE).read, id, text),
    });
    try {
      const base = srv.url.replace(/\/$/, '');
      const post = (ruta: string, body: unknown, auth = true) =>
        fetch(`${base}${ruta}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(auth ? { Authorization: 'Bearer secreto' } : {}),
          },
          body: JSON.stringify(body),
        });
      expect((await post('/api/memory/forget', { id: e.id }, false)).status).toBe(401);
      expect((await post('/api/memory/edit', { id: e.id, text: 'x' }, false)).status).toBe(401);
      expect((await post('/api/memory/forget', { id: '../x' })).status).toBe(400);
      const sinTexto = await post('/api/memory/edit', { id: e.id });
      expect(sinTexto.status).toBe(400);
      expect(JSON.stringify(await sinTexto.json())).toContain('Falta el texto');
      expect((await post('/api/memory/edit', { id: e.id, text: '  ' })).status).toBe(400);
      expect((await post('/api/memory/forget', { id: 'noexiste' })).status).toBe(404);
      const ok = await post('/api/memory/edit', { id: e.id, text: 'Prefiero el café' });
      expect(ok.status).toBe(200);
      const nuevoId = ((await ok.json()) as { id: string }).id;
      const lista = (await (
        await fetch(`${base}/api/memory`, { headers: { Authorization: 'Bearer secreto' } })
      ).json()) as Array<{ id: string; text: string; supersededBy: string | null }>;
      expect(lista.find((x) => x.id === nuevoId)?.text).toBe('Prefiero el café');
      expect(lista.find((x) => x.id === e.id)?.supersededBy).toBe(nuevoId);
      expect((await post('/api/memory/forget', { id: nuevoId })).status).toBe(200);
      expect(memory.get(SCOPE, nuevoId)).toBeNull();
    } finally {
      await srv.close();
    }
    const sin = await startWebUi({
      token: 'secreto',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
    });
    try {
      const base = sin.url.replace(/\/$/, '');
      const r = await fetch(`${base}/api/memory/forget`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secreto' },
        body: JSON.stringify({ id: 'abc' }),
      });
      expect(r.status).toBe(503);
    } finally {
      await sin.close();
    }
  });
});
