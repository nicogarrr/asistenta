import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { orbitCommand } from '../src/orbit/cli.js';
import { type OrbitServer, startOrbitServer } from '../src/orbit/server.js';
import { panelTokenPath } from '../src/panel-token.js';
import { localDay, TaskBoard } from '../src/tasks/board.js';
import { weekText } from '../src/tools/tasks.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import { panelTareas } from '../src/webui/tareas.js';

const token = 'token-del-panel-solo-de-prueba-00000001';
const cierre: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cerrar of cierre.splice(0).reverse()) await cerrar();
});
const carpeta = () => mkdtempSync(join(tmpdir(), 'orbit-prueba-'));
const deps = (tareas: WebUiDeps['tareas']): WebUiDeps => ({
  token,
  status: () => ({}),
  sessions: () => [],
  memory: () => [],
  auditVerify: () => ({}),
  tareas,
});

async function panel(d: WebUiDeps) {
  const ui = await startWebUi(d);
  cierre.push(ui.close);
  return ui.url;
}

async function simularPanel(handler: RequestListener): Promise<string> {
  const s = createServer(handler);
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  cierre.push(
    () =>
      new Promise<void>((ok) => {
        s.close(() => ok());
        s.closeAllConnections();
      }),
  );
  const addr = s.address();
  if (!addr || typeof addr === 'string') throw new Error('puerto');
  return `http://127.0.0.1:${addr.port}`;
}

function consulta(o: OrbitServer, orden: string, t = o.token, extras = {}) {
  return fetch(`http://127.0.0.1:${o.port}/api/orbit/orden?t=${t}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orden, ...extras }),
  });
}

// El mismo comando que en la consola. La prueba solo sustituye el puerto de Orbit por uno libre.
async function sesion(
  url: string,
  prueba: (o: OrbitServer) => Promise<void>,
  opciones: {
    tokenPanel?: string;
    stateDir?: string;
    activar?: boolean;
  } = {},
) {
  let o: OrbitServer | undefined;
  const salida: string[] = [];
  let fallo: unknown;
  const code = await orbitCommand(opciones.activar === false ? [] : ['--tareas'], {
    env: { PA_WEB_PORT: new URL(url).port, PA_WEB_TOKEN: opciones.tokenPanel ?? token },
    stateDir: opciones.stateDir ?? carpeta(),
    print: (s) => salida.push(s),
    start: async (args) => {
      o = await startOrbitServer({ ...args, port: 0 });
      return o;
    },
    waitStop: async () => {
      if (!o) throw new Error('sin servidor');
      try {
        await prueba(o);
      } catch (e) {
        fallo = e;
      }
    },
  });
  if (fallo) throw fallo;
  expect(code).toBe(0);
  expect(o).toBeDefined();
  expect(salida.join(' ')).not.toContain(token);
}

describe('Orbit: solo recuentos del tablero autorizado', () => {
  it('el panel y Orbit ven los mismos cambios; ningún contenido privado ni acciones', async () => {
    const b = new TaskBoard(join(carpeta(), 'tareas.json'));
    const hoy = b.today();
    const anterior = new Date();
    anterior.setDate(anterior.getDate() - 8);
    const propia = b.add('telegram:bot:71:4#trabajo', 'TÍTULO PRIVADO', hoy);
    b.toAgent(propia.id);
    b.agentClaim(propia.id);
    b.agentAsk(propia.id, 'PREGUNTA PRIVADA');
    const local = b.add('local', 'PRIVADA LOCAL', hoy);
    b.setStatus(local.id, 'en_curso');
    b.add('telegram:dm:71', 'PRIVADA ANTERIOR', localDay(anterior));
    b.setStatus(b.add('telegram:bot:71', 'HECHA', hoy).id, 'hecho');
    b.add('telegram:bot:710', 'AJENA', hoy);
    b.add('telegram:group:71', 'GRUPO', hoy);
    b.add('telegram:bot:-71', 'GRUPO', hoy);
    const chat = () => weekText(b, 'telegram:bot:71:4#trabajo');
    expect(chat()).toContain('PREGUNTA PRIVADA');
    expect(chat()).not.toMatch(/AJENA|GRUPO|PRIVADA LOCAL/);
    const ui = deps(() => panelTareas(b, 71));
    ui.approvals = vi.fn(() => []);
    ui.taskPanel = vi.fn();
    const base = await panel(ui);
    const api = `${base}/api/tareas`;
    const headers = { authorization: `Bearer ${token}` };
    const mini = `${api}?vista=resumen`;
    expect((await fetch(mini)).status).toBe(401);
    expect((await fetch(mini, { headers: { authorization: 'Bearer ajeno' } })).status).toBe(401);
    expect((await fetch(mini, { headers, method: 'POST' })).status).toBe(405);
    expect(await (await fetch(api, { headers })).json()).toEqual(panelTareas(b, 71));
    const estado = await fetch(mini, { headers });
    expect(estado.headers.get('cache-control')).toBe('no-store');
    expect(await estado.json()).toEqual({
      hoy: 2,
      semana: 2,
      anteriores: 1,
      enCurso: 1,
      esperanRespuesta: 1,
    });
    await sesion(base, async (o) => {
      const previa = readFileSync(b.file);
      const html = await fetch(`http://127.0.0.1:${o.port}/?t=${o.token}`);
      expect(html.headers.get('content-security-policy')).toContain("connect-src 'self'");
      expect(html.headers.get('referrer-policy')).toBe('no-referrer');
      expect(await html.text()).not.toContain(token);
      const resp = await consulta(o, 'tareas y pendientes');
      expect(resp.headers.get('cache-control')).toBe('no-store');
      const texto = await resp.text();
      expect(texto).not.toContain(token);
      expect(texto).not.toMatch(/PRIVAD|AJENA|GRUPO|HECHA|telegram|TÍTULO|PREGUNTA/);
      expect(texto).toContain('Panel: tus chats privados y tareas locales.');
      expect(texto).toContain('Hoy: 2');
      expect(texto).toContain('Esta semana: 2');
      expect(texto).toContain('Semanas anteriores: 1');
      expect(texto).toContain('En curso: 1');
      expect(texto).toContain('Esperan tu respuesta: 1');
      expect(JSON.parse(texto).resumen).not.toMatch(/\d/);
      expect(readFileSync(b.file)).toEqual(previa);
      b.agentCancel(propia.id);
      b.setStatus(propia.id, 'hecho');
      const siguiente = await (await consulta(o, 'pendientes')).text();
      expect(siguiente).toContain('Hoy: 1');
      expect(siguiente).toContain('Esperan tu respuesta: 0');
      expect(chat()).toContain('1 de 1 hechas');
      expect(chat()).not.toContain('PREGUNTA PRIVADA');
      expect(b.agentAnswer(propia.id, 'sí')).toBeUndefined();
      expect(b.all().find((t) => t.id === propia.id)?.status).toBe('hecho');
      expect(ui.taskPanel).not.toHaveBeenCalled();
      expect(ui.approvals).not.toHaveBeenCalled();
    });
  });
  it('sin opt-in, otro token, identidad en el cuerpo o cierre no consultan el tablero', async () => {
    const tareas = vi.fn(() => ({ tareas: [], atrasadas: [] }));
    const base = await panel(deps(tareas));
    await sesion(
      base,
      async (o) => {
        expect(await (await consulta(o, 'tareas')).text()).toContain('aún no las lee');
      },
      { activar: false },
    );
    await sesion(base, async (o) => {
      expect((await consulta(o, 'tareas', 'otra-sesion')).status).toBe(401);
      const externa = await fetch(`http://127.0.0.1:${o.port}/api/orbit/orden?t=${o.token}`, {
        method: 'POST',
        headers: { origin: 'https://ajeno.invalid' },
        body: JSON.stringify({ orden: 'tareas' }),
      });
      expect(externa.status).toBe(403);
      await consulta(o, '¿Está todo bien?');
      expect((await consulta(o, 'tareas', o.token, { scope: 'telegram:dm:999' })).status).toBe(400);
      expect(await (await consulta(o, 'tareas y cierra todo')).json()).toMatchObject({
        cerrarTodo: true,
      });
    });
    await sesion(
      base,
      async (o) => {
        expect(await (await consulta(o, 'tareas')).text()).toContain('no disponibles');
      },
      { tokenPanel: 'otro-token-del-panel-solo-de-prueba' },
    );
    expect(tareas).not.toHaveBeenCalled();
  });
  it('al revocar el token no recupera los recuentos anteriores ni renueva el acceso', async () => {
    const d = deps(() => ({ tareas: [], atrasadas: [] }));
    const base = await panel(d);
    const dir = carpeta();
    writeFileSync(panelTokenPath(dir), token);
    await sesion(
      base,
      async (o) => {
        expect(await (await consulta(o, 'tareas')).text()).toContain('Hoy: 0');
        writeFileSync(panelTokenPath(dir), 'token-nuevo-del-panel-solo-de-prueba');
        const segunda = await (await consulta(o, 'tareas')).text();
        expect(segunda).not.toMatch(/Hoy:|token-nuevo|token-del-panel/);
        expect(segunda).toContain('no disponibles');
        writeFileSync(panelTokenPath(dir), token);
        expect(await (await consulta(o, 'tareas')).text()).toContain('no disponibles');
      },
      { tokenPanel: '', stateDir: dir },
    );
  });
  it('no crea un token ni inicia Orbit con panel apagado, token ausente o puertos iguales', async () => {
    const dir = carpeta();
    const start = vi.fn();
    for (const env of [
      { PA_WEB_PORT: '0', PA_WEB_TOKEN: token },
      { PA_WEB_PORT: '8791', PA_WEB_TOKEN: token },
      { PA_WEB_PORT: '8787' },
    ]) {
      expect(await orbitCommand(['--tareas'], { stateDir: dir, env, start, print: () => {} })).toBe(
        1,
      );
    }
    expect(start).not.toHaveBeenCalled();
    expect(existsSync(panelTokenPath(dir))).toBe(false);
  });
  it('una vista de solo lectura no mueve ni sustituye un tablero ilegible', async () => {
    const b = new TaskBoard(join(carpeta(), 'tareas.json'));
    writeFileSync(b.file, '{incompleto');
    const base = await panel(deps(() => panelTareas(b, 71)));
    await sesion(base, async (o) => {
      expect(await (await consulta(o, 'tareas')).text()).toContain('no disponibles');
      expect(readFileSync(b.file, 'utf8')).toBe('{incompleto');
    });
  });
  it('ni sigue redirecciones ni transmite la orden al panel, ni lee un cuerpo de una versión anterior', async () => {
    const destino = vi.fn();
    const otra = await simularPanel((_req, res) => {
      destino();
      res.end();
    });
    const rutas: string[] = [];
    const base = await simularPanel((req, res) => {
      rutas.push(`${req.method} ${req.url}`);
      if (rutas.length === 1) res.writeHead(302, { location: otra });
      else res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          rutas.length === 2
            ? { tareas: [{ titulo: 'PRIVADO' }], atrasadas: [] }
            : rutas.length === 3
              ? { hoy: 'PRIVADO', semana: 0, anteriores: 0, enCurso: 0, esperanRespuesta: 0 }
              : { privado: 'PRIVADO'.repeat(1000) },
        ),
      );
    });
    await sesion(base, async (o) => {
      for (let n = 0; n < 4; n++) {
        const texto = await (await consulta(o, 'tareas PRIVADAS')).text();
        expect(texto).not.toMatch(/PRIVAD|Hoy:|Bearer/);
        expect(texto).toContain('no disponibles');
      }
    });
    expect(rutas).toEqual(Array(4).fill('GET /api/tareas?vista=resumen'));
    expect(destino).not.toHaveBeenCalled();
  });
  it('si rota el token mientras el panel lee la tarea, descarta el recuento en vuelo', async () => {
    const dir = carpeta();
    writeFileSync(panelTokenPath(dir), token);
    const b = new TaskBoard(join(dir, 'tareas.json'));
    b.add('telegram:main:71#main', 'PRIVADA', b.today());
    const tareas = vi.fn(() => {
      const datos = panelTareas(b, 71);
      writeFileSync(panelTokenPath(dir), 'token-cambiado-a-mitad-de-prueba');
      return datos;
    });
    const base = await panel(deps(tareas));
    await sesion(
      base,
      async (o) => {
        const texto = await (await consulta(o, 'tareas')).text();
        expect(texto).toContain('no disponibles');
        expect(texto).not.toMatch(/Hoy:|PRIVADA|token-cambiado/);
        writeFileSync(panelTokenPath(dir), token);
        expect(await (await consulta(o, 'tareas')).text()).toContain('no disponibles');
        expect(tareas).toHaveBeenCalledOnce();
      },
      { tokenPanel: '', stateDir: dir },
    );
  });
  it('un 401 revoca también las consultas en vuelo, sin reabrir después', async () => {
    const inicio = Promise.withResolvers<void>();
    let peticiones = 0;
    const base = await simularPanel((_req, res) => {
      if (++peticiones === 1) inicio.resolve();
      else res.writeHead(401).end();
    });
    await sesion(base, async (o) => {
      const previa = consulta(o, 'tareas');
      await inicio.promise;
      expect(await (await consulta(o, 'tareas')).text()).toContain('no disponibles');
      expect(await (await previa).text()).toContain('no disponibles');
      expect(await (await consulta(o, 'tareas')).text()).toContain('no disponibles');
      expect(peticiones).toBe(2);
    });
  }, 5000);

  it('si el panel no responde corta la lectura, no se inventa cifras y recupera al repetir', async () => {
    let n = 0;
    const base = await simularPanel((_req, res) => {
      if (++n === 1) return;
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          hoy: 1,
          semana: 2,
          anteriores: 3,
          enCurso: 0,
          esperanRespuesta: 0,
        }),
      );
    });
    await sesion(base, async (o) => {
      const fallida = await (await consulta(o, 'tareas')).text();
      expect(fallida).toContain('no disponibles');
      expect(fallida).not.toContain('Hoy:');
      const siguiente = await (await consulta(o, 'to-do')).text();
      expect(siguiente).toContain('Hoy: 1');
      expect(siguiente).toContain('Esta semana: 2');
    });
  }, 6000);
  it('cierra todo cancela una lectura en vuelo: no reaparece un panel tardío', async () => {
    const inicio = Promise.withResolvers<void>();
    const fin = Promise.withResolvers<void>();
    const base = await simularPanel((_req, res) => {
      res.on('close', () => fin.resolve());
      inicio.resolve();
    });
    await sesion(base, async (o) => {
      const previa = consulta(o, 'tareas');
      await inicio.promise;
      const cierre = await consulta(o, 'cierra todo');
      expect(await cierre.json()).toMatchObject({ cerrarTodo: true });
      expect(await (await previa).json()).toMatchObject({ cerrarTodo: true, paneles: [] });
      await fin.promise;
    });
  }, 5000);
});
