import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { afterEach, expect, it, vi } from 'vitest';
import { Store } from '../src/db.js';
import { GoalStore } from '../src/goals/store.js';
import { loadDatabaseSync } from '../src/sqlite.js';
import { TaskBoard } from '../src/tasks/board.js';
import { ownerGoals } from '../src/webui/goals.js';
import { renderPage } from '../src/webui/page.js';
import { startWebUi } from '../src/webui/server.js';
import { crearLecturaTareas } from '../src/webui/tareas.js';

const quien = 71;
const panel = { kind: 'start', token: 'solo-panel-prueba' } as const;
const t = '2026-12-17T10:00:00.000Z';
const limpiar: Array<() => void> = [];
afterEach(() => {
  while (limpiar.length) limpiar.pop()?.();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function banco(owner = quien) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(t));
  const dir = mkdtempSync(join(tmpdir(), 'pa-seguimiento-'));
  const kv = join(dir, 'estado.sqlite3');
  const db = new Store(kv);
  const metasDb = new (loadDatabaseSync())(':memory:');
  const tareas = new TaskBoard(join(dir, 'tareas.json'));
  const objetivos = new GoalStore({ db: metasDb });
  const abrir = (store = db, id = owner) => crearLecturaTareas(dir, store, panel, id);
  const lectura = abrir();
  limpiar.push(() => {
    db.close();
    metasDb.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const goal = (title: string, scope = 'telegram:dm:71#main') =>
    objetivos.propose({
      scope,
      title,
      verbatim: 'NO_MOSTRAR_VERBATIM',
      plan: [{ text: 'NO_MOSTRAR_PLAN', done: false }],
      cadence: '0 8 * * *',
    });
  const turno = (titular = quien) => {
    const r = lectura.encargos.iniciar(
      { cuenta: 'dm', owner: titular },
      'Tele, iPhone y PC. Comprueba NO_MOSTRAR_ORDEN',
      () => true,
      'a'.repeat(32),
    );
    if (!r) throw Error('sin observador');
    return r;
  };
  return { lectura, db, kv, abrir, dir, tareas, objetivos, owner, goal, turno };
}

type Atender = (req: Readable, res: EventEmitter) => void;
let atender: Atender;
vi.mock('../src/node-http.js', async (real) => {
  const http = await real<typeof import('../src/node-http.js')>();
  return {
    ...http,
    createServer: (fn: Atender) => {
      atender = fn;
      const s = Object.assign(new EventEmitter(), {
        listen: () => queueMicrotask(() => s.emit('listening')),
        address: () => ({ address: '127.0.0.1', port: 4321 }),
      });
      return s;
    },
  };
});

async function pedir(url: string, method = 'GET', token: string = panel.token) {
  const fin = Promise.withResolvers<{ status: number; body: string }>();
  const entrada = Object.assign(Readable.from([]), {
    method,
    url,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${token}`,
      'x-asistenta-vista': 'a'.repeat(32),
    },
  });
  const salida = Object.assign(new EventEmitter(), {
    statusCode: 0,
    setHeader: vi.fn(),
    end: (data: string) => fin.resolve({ status: salida.statusCode, body: data }),
  });
  atender(entrada, salida);
  const r = await fin.promise;
  expect(salida.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  return r;
}

async function abrirPanel(b: ReturnType<typeof banco>, owner = b.owner, store = b.db) {
  const lectura = b.abrir(store, b.owner);
  const metas = () => ownerGoals(b.objetivos, owner);
  const v = await startWebUi({
    token: panel.token,
    status: () => ({}),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({}),
    goals: metas,
    ...lectura.panel?.(() => owner, metas),
  });
  limpiar.push(() => {
    void v.close();
  });
  return lectura;
}

const ruta = '/api/seguimiento';

it('GET autenticado vacío y sin opción de escribir ni comprar desde la bandeja', async () => {
  const b = banco();
  await abrirPanel(b);
  expect((await pedir(ruta, 'GET', 'ajeno')).status).toBe(401);
  expect((await pedir(ruta, 'POST')).status).toBe(405);
  const r = await pedir(ruta);
  expect(r.status).toBe(200);
  expect(JSON.parse(r.body)).toEqual({
    grupos: {
      comprobado: { filas: [], total: 0 },
      espera: { filas: [], total: 0 },
      decision: { filas: [], total: 0 },
    },
    incompletas: [],
  });
});

it('tras reiniciar: una prueba vigente, una incógnita y un trabajo en espera no son lo mismo', async () => {
  const b = banco();
  const propia = 'telegram:main:71';
  const otra = 'telegram:main:713';
  const nombre = 'Tarea desde el PC';
  const a = b.tareas.add(propia, nombre, '2026-12-17');
  const c = b.tareas.add(propia, 'Revisar el encargo «hecho y enviado»', '2026-12-15');
  b.tareas.toAgent(c.id);
  b.tareas.agentClaim(c.id);
  b.tareas.agentDone(c.id, 'NO_MOSTRAR_RESULTADO: WhatsApp entregado');
  b.tareas.add(otra, 'NO_MOSTRAR_TAREA_AJENA', '2026-12-17');
  b.tareas.add('telegram:group:71', 'NO_MOSTRAR_TAREA_GRUPO', '2026-12-17');
  b.tareas.add(propia, 'Tarea fuera de la semana', '2027-01-15');
  const m = b.goal('Objetivo que espera decisión');
  b.objetivos.activate(m.id, null);
  b.objetivos.block(m.id, 'NO_MOSTRAR_MOTIVO');
  b.goal('NO_MOSTRAR_META_AJENA', `${otra}#main`);
  const terminado = b.goal('No afirmar que se entregó');
  b.objetivos.complete(terminado.id, 'El modelo dice que lo hizo.');
  const turno = b.turno();
  turno.antes('tele', 'tv', 'launch', false, 'app');
  turno.despues('tele', { fallo: false, bloqueado: false, tv: 'confirmado' });
  turno.antes('iPhone', 'iphone_orden', 'whatsapp', false);
  turno.despues('iPhone', { fallo: false, bloqueado: false, respuesta: true });
  // Caída antes de alcanzar siquiera el PC. No se puede deducir si ocurrió.
  const nueva = new Store(b.kv);
  limpiar.push(() => nueva.close());
  await abrirPanel(b, quien, nueva);
  const bytes = readFileSync(b.tareas.file);
  const set = vi.spyOn(nueva, 'kvSet');
  const cas = vi.spyOn(nueva, 'kvReemplazarSi');
  const r = await pedir(ruta);
  expect(r.status).toBe(200);
  const s = JSON.parse(r.body);
  expect(s.grupos.comprobado.filas).toHaveLength(1);
  expect(s.grupos.espera.filas).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ titulo: nombre, ancla: `seguimiento-tarea-${a.id}` }),
    ]),
  );
  const filas = s.grupos.decision.filas;
  expect(filas).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ titulo: m.title, ancla: `seguimiento-objetivo-${m.id}` }),
      expect.objectContaining({ titulo: c.title, ancla: `seguimiento-tarea-${c.id}` }),
      expect.objectContaining({
        titulo: 'Encargo entre dispositivos',
        ancla: s.grupos.comprobado.filas[0].ancla,
      }),
    ]),
  );
  const datos = JSON.parse((await pedir('/api/tareas')).body);
  expect(s.grupos.comprobado.filas[0].ancla).toBe(
    `seguimiento-encargo-${datos.encargos[0].referencia}`,
  );
  expect((await pedir('/api/tareas?vista=resumen')).body).not.toContain('referencia');
  expect(r.body).not.toMatch(
    /NO_MOSTRAR|telegram:|scope|"ref":|whatsapp entregado|Tarea fuera de la semana|No afirmar/i,
  );
  expect(set).not.toHaveBeenCalled();
  expect(cas).not.toHaveBeenCalled();
  expect(readFileSync(b.tareas.file).equals(bytes)).toBe(true);
});

it('rechaza otro titular, incluso si un parámetro de la URL trata de sustituirlo', async () => {
  const b = banco();
  b.tareas.add('telegram:main:71', 'NO_MOSTRAR_TAREA', '2026-12-17');
  b.goal('NO_MOSTRAR_META');
  b.turno();
  await abrirPanel(b, 72);
  for (const path of [ruta, `${ruta}?owner=71`]) {
    const r = await pedir(path);
    expect(r.status).toBe(503);
    expect(r.body).not.toMatch(/NO_MOSTRAR|referencia/);
  }
  await abrirPanel(b, quien);
  expect((await pedir(`${ruta}?owner=72`)).status).toBe(200);
});

it('un tablero que no se puede leer queda explícito y no tapa las otras fuentes', async () => {
  const b = banco();
  await abrirPanel(b);
  b.goal('Objetivo visible');
  writeFileSync(b.tareas.file, '{archivo truncado');
  const r = await pedir(ruta);
  expect(r.status).toBe(200);
  const s = JSON.parse(r.body);
  expect(s.incompletas).toEqual(['tareas']);
  expect(s.grupos.decision.filas[0].titulo).toBe('Objetivo visible');
  expect(readFileSync(b.tareas.file, 'utf8')).toBe('{archivo truncado');
});

it('dos cuentas del mismo dueño en el mismo segundo tienen enlaces distintos y caducan a las 24 horas', async () => {
  const b = banco();
  for (const cuenta of ['main', 'dm'] as const) {
    const observador = b.lectura.encargos.iniciar(
      { cuenta, owner: quien },
      'Tele y PC',
      () => true,
    );
    observador?.antes('pc', 'browser', 'snapshot', false);
    observador?.despues('pc', { fallo: false, bloqueado: false, respuesta: true });
    observador?.antes('tv', 'tv', 'search', false);
    observador?.despues('tv', { fallo: false, bloqueado: false, respuesta: true });
  }
  await abrirPanel(b);
  const a = JSON.parse((await pedir(ruta)).body);
  const validos = a.grupos.espera.filas;
  expect(validos).toHaveLength(2);
  expect(validos.every((f: { fecha: number }) => f.fecha === Date.parse(t))).toBe(true);
  expect(new Set(validos.map((f: { ancla: string }) => f.ancla)).size).toBe(2);
  expect(a.grupos.comprobado.total).toBe(0);
  expect(a.grupos.decision.total).toBe(0);
  vi.setSystemTime(new Date(Date.parse(t) + 86_399_999));
  const b2 = JSON.parse((await pedir(ruta)).body);
  expect(b2).toEqual(a);
  vi.setSystemTime(new Date(Date.parse(t) + 86_400_000));
  const c = JSON.parse((await pedir(ruta)).body);
  expect(c.grupos.espera.total).toBe(0);
});

it('solo los ocho registros más recientes por estado, con contador honesto y sin tiempos futuros', async () => {
  const b = banco();
  for (let i = 0; i < 12; i++) {
    vi.setSystemTime(new Date(Date.parse(t) - (12 - i) * 60_000));
    b.tareas.add('telegram:main:71', `Tarea número ${i}`, '2026-12-17');
  }
  // Fechas por delante del PC no se convierten en hechos ni se enseñan como ocurridas.
  vi.setSystemTime(new Date(Date.parse(t) + 10_000));
  b.tareas.add('telegram:main:71', 'Adelanto de reloj', '2026-12-17');
  vi.setSystemTime(new Date(t));
  await abrirPanel(b);
  const s = JSON.parse((await pedir(ruta)).body);
  expect(s.grupos.espera.total).toBe(13);
  expect(s.grupos.espera.filas.map((f: { titulo: string }) => f.titulo)).toEqual(
    [11, 10, 9, 8, 7, 6, 5, 4].map((i) => `Tarea número ${i}`),
  );
  expect(s.grupos.comprobado.total).toBe(0);
});

it('dos titulares en el mismo fichero: se respeta la cuenta privada y no se descifra el encargo antiguo', async () => {
  const b = banco(72);
  for (const owner of [71, 72]) {
    b.tareas.add(`telegram:second:${owner}`, `Tarea de ${owner}`, '2026-12-17');
    b.goal(`Meta de ${owner}`, `telegram:dm:${owner}#asunto`);
  }
  const ajeno = b.abrir(b.db, 71);
  const r = ajeno.encargos.iniciar({ cuenta: 'dm', owner: 71 }, 'Tele y PC', () => true);
  r?.antes('ajena', 'tv', 'launch', false, 'app');
  r?.despues('ajena', { fallo: false, bloqueado: false, tv: 'confirmado' });
  await abrirPanel(b, 72);
  const propia = await pedir(ruta);
  expect(propia.status).toBe(200);
  expect(propia.body).toContain('Tarea de 72');
  expect(propia.body).toContain('Meta de 72');
  expect(propia.body).not.toMatch(
    /Tarea de 71|Meta de 71|Encargo entre dispositivos|telegram:|asunto/,
  );
});

it('la caída de un registro no borra los estados válidos de las otras fuentes', async () => {
  const b = banco();
  const circuito = await abrirPanel(b);
  b.tareas.add('telegram:main:71', 'Tarea todavía visible', '2026-12-17');
  b.objetivos.complete(b.goal('Objetivo que no es prueba de nada externo').id);
  vi.spyOn(b.objetivos, 'list').mockImplementation(() => {
    throw Error('NO_MOSTRAR_DB_METAS');
  });
  const gestor = b.db.kvGet.bind(b.db);
  vi.spyOn(b.db, 'kvGet').mockImplementation((k) => {
    if (k === 'encargo:v1:dm') throw Error('NO_MOSTRAR_DB_ENCARGOS');
    return gestor(k);
  });
  const resultado = await pedir(ruta);
  expect(resultado.status).toBe(200);
  expect(resultado.body).not.toMatch(/NO_MOSTRAR/);
  const s = JSON.parse(resultado.body);
  expect(s.incompletas).toEqual(['objetivos', 'encargos']);
  expect(s.grupos.espera.filas[0].titulo).toBe('Tarea todavía visible');
  expect(circuito.encargos.paraSeguimiento(71).registros).toEqual([]);
});

function dom() {
  const html = renderPage();
  const { document, Event } = parseHTML(html);
  const trozo = (primero: string, ultimo: string) => {
    const desde = html.indexOf(primero);
    const hasta = html.indexOf(ultimo, desde);
    if (desde < 0 || hasta <= desde) throw Error(primero);
    return html.slice(desde, hasta);
  };
  const globals = {
    document,
    token: panel.token,
    pedir: vi.fn(async (ruta: string) => JSON.parse((await pedir(ruta)).body)),
    devolverFoco: vi.fn(),
    formato: { progresoPlan: () => '', formatearCampo: (_: string, f: unknown) => f },
    botonPanel: () => document.createElement('button'),
    insignia: () => document.createElement('span'),
    enviar: vi.fn(),
  };
  const script = [
    trozo('function nodo(', 'function nombreCampo('),
    trozo('function pintarCarga(', 'function errorSinToken('),
    trozo('async function cargarObjetivos(', 'function renderSelectorModelo('),
    trozo('var consultaSeguimiento = 0;', 'function filaReparto('),
    '({ cargarSeguimiento, cargarTareas, cargarObjetivos })',
  ].join('\n');
  const funciones = runInNewContext(script, globals) as {
    cargarSeguimiento(): Promise<boolean>;
    cargarTareas(): Promise<boolean>;
    cargarObjetivos(): Promise<boolean>;
  };
  const contenido = document.getElementById('panel-seguimiento');
  if (!contenido) throw Error('Falta la bandeja');
  return { contenido, document, Event, funciones, globals };
}

it('DOM alimentado por HTTP: tres secciones, enlaces locales al registro exacto y cero acciones', async () => {
  const b = banco();
  const tarea = b.tareas.add('telegram:main:71', '<img src=x onerror=alert(1)>', '2026-12-17');
  const meta = b.goal('Un objetivo para aprobar');
  const encargo = b.turno();
  encargo.antes('tele', 'tv', 'launch', false, 'app');
  encargo.despues('tele', { fallo: false, bloqueado: false, tv: 'confirmado' });
  await abrirPanel(b);
  const d = dom();
  await Promise.all([
    d.funciones.cargarSeguimiento(),
    d.funciones.cargarTareas(),
    d.funciones.cargarObjetivos(),
  ]);
  expect(Array.from(d.contenido.querySelectorAll('h3')).map((e) => e.textContent)).toEqual([
    'Necesita tu decisión',
    'Esperando',
    'Hecho con evidencia',
  ]);
  expect(d.contenido.querySelector('img, script, form, button')).toBeNull();
  const links = Array.from(d.contenido.querySelectorAll('a'));
  expect(links).toHaveLength(4);
  expect(links.some((a) => a.getAttribute('href') === `#seguimiento-tarea-${tarea.id}`)).toBe(true);
  expect(links.some((a) => a.getAttribute('href') === `#seguimiento-objetivo-${meta.id}`)).toBe(
    true,
  );
  for (const enlace of links) {
    const href = enlace.getAttribute('href');
    if (!href?.startsWith('#seguimiento-')) throw Error('No es un fragmento');
    const destino = d.document.getElementById(href.slice(1));
    expect(destino).not.toBeNull();
    if (!destino) continue;
    const foco = vi.fn();
    Object.defineProperty(destino, 'focus', { value: foco, configurable: true });
    enlace.dispatchEvent(new d.Event('click', { cancelable: true }));
    expect(foco).toHaveBeenCalledOnce();
    if (destino.tagName === 'DETAILS') expect((destino as HTMLDetailsElement).open).toBe(true);
  }
  const borrar = links.find((a) => a.getAttribute('href') === `#seguimiento-tarea-${tarea.id}`);
  d.document.getElementById(`seguimiento-tarea-${tarea.id}`)?.remove();
  borrar?.dispatchEvent(new d.Event('click', { cancelable: true }));
  expect(d.contenido.querySelector('[role=status]')?.textContent).toContain(
    'ya no está a la vista',
  );
  expect(d.globals.enviar).not.toHaveBeenCalled();
  expect(d.globals.pedir.mock.calls).toEqual([
    ['/api/seguimiento'],
    ['/api/tareas'],
    ['/api/goals'],
  ]);
});

it('DOM: no confunde el error ni la respuesta tardía con una bandeja vacía', async () => {
  const b = banco();
  await abrirPanel(b);
  const d = dom();
  await d.funciones.cargarSeguimiento();
  expect(d.contenido.textContent).toContain('No hay elementos en Seguimiento.');
  const lenta = Promise.withResolvers<unknown>();
  d.globals.pedir.mockImplementationOnce(async () => lenta.promise);
  const carrera = d.funciones.cargarSeguimiento();
  d.globals.pedir.mockRejectedValueOnce(Error('Sin conexión'));
  expect(await d.funciones.cargarSeguimiento()).toBe(false);
  lenta.resolve(JSON.parse((await pedir(ruta)).body));
  await carrera;
  expect(d.contenido.textContent).toContain('Sin conexión');
  expect(d.contenido.textContent).not.toContain('No hay elementos');
  expect(d.contenido.getAttribute('aria-busy')).toBeNull();
});

it('vista para voz: reusa el acuse del último encargo sin leer otros orígenes ni emitir permisos', async () => {
  const b = banco();
  const circuito = await abrirPanel(b);
  const api = '/api/seguimiento?vista=ultimo-encargo';
  const vacio = await pedir(api);
  expect(vacio.status).toBe(200);
  expect(JSON.parse(vacio.body)).toEqual({
    text: 'No tengo un estado reciente que pueda mostrarte.',
  });
  const gestor = b.turno();
  gestor.antes('tele', 'tv', 'launch', false, 'contenido');
  gestor.despues('tele', { fallo: false, bloqueado: false, tv: 'confirmado' });
  gestor.antes('telefono', 'iphone_orden', 'whatsapp', false);
  const leerTareas = vi.spyOn(TaskBoard.prototype, 'week').mockImplementation(() => {
    throw Error('No leer tareas');
  });
  const leerMetas = vi.spyOn(b.objetivos, 'list').mockImplementation(() => {
    throw Error('No leer metas');
  });
  const escribir = vi.spyOn(b.db, 'kvSet');
  expect((await pedir(api, 'GET', 'ajeno')).status).toBe(401);
  expect((await pedir(api, 'POST')).status).toBe(405);
  expect((await pedir('/api/seguimiento?vista=otra')).status).toBe(400);
  const r = await pedir(api);
  expect(r.status).toBe(200);
  const texto = circuito.encargos.consulta('/encargo', quien, new AbortController().signal);
  expect(JSON.parse(r.body)).toEqual({ text: texto });
  expect(r.body).toContain('sin confirmar');
  expect(r.body).not.toMatch(/whatsapp|NO_MOSTRAR|referencia|grupos|scope|"ref":/i);
  expect(leerTareas).not.toHaveBeenCalled();
  expect(leerMetas).not.toHaveBeenCalled();
  expect(escribir).not.toHaveBeenCalled();
  vi.spyOn(b.db, 'kvGet').mockImplementation(() => {
    throw Error('Fichero inaccesible');
  });
  const rota = await pedir(api);
  expect(rota.status).toBe(503);
  expect(rota.body).not.toContain('sin confirmar');
});
