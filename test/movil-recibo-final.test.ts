import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { pasoMovil, unverifiedDone } from '../src/core/hecho.js';
import { type PuenteFetch, PuenteMovil } from '../src/movil/puente.js';
import { RecibosFinalesMovil } from '../src/movil/recibos.js';
import { GuardiaRunMovil, TTL_CLAVE_FINAL_MS } from '../src/movil/run-guard.js';
import { Gate } from '../src/permissions.js';
import { loadDatabaseSync } from '../src/sqlite.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

const llave = 'llave-ficticia-de-recibos';
const leer = { plataforma: 'iphone', action: 'leer' } as const;
const gesto = {
  plataforma: 'iphone',
  action: 'tocar',
  finalidad: 'enviar',
  etiqueta: 'Enviar',
  objetivo: 'orden ficticia concurrente',
  run_id: 'texto-privado-del-run',
  x: 10,
  y: 20,
} as const;
let dir: string;
let archivo: string;
let ahora: number;
const hijos: ChildProcess[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'asistenta-recibos-test-'));
  archivo = join(dir, 'recibos.sqlite3');
  ahora = 10_000;
});
afterEach(async () => {
  await Promise.all(
    hijos.splice(0).map(async (hijo) => {
      if (hijo.exitCode !== null || hijo.signalCode !== null) return;
      const salio = once(hijo, 'exit');
      hijo.kill('SIGKILL');
      await salio;
    }),
  );
  rmSync(dir, { recursive: true, force: true });
});

function simular(opts: { token?: string; guardia?: GuardiaRunMovil; cuentaAtrasMs?: number } = {}) {
  const recibos = new RecibosFinalesMovil(archivo, opts.token ?? llave, () => ahora);
  const guardia = opts.guardia ?? new GuardiaRunMovil({ ahora: () => ahora });
  const peticiones: string[] = [];
  let entrega = 'hecho';
  let pantalla = 'Vista ficticia: acción observada.';
  const fetcher: PuenteFetch = async (_, init) => {
    const { accion } = JSON.parse(init?.body ?? '{}');
    peticiones.push(accion);
    if (accion === 'tocar' && entrega === 'perdida') throw new Error('Se pierde la respuesta');
    const body =
      accion === 'tocar' && entrega === 'no-enviado'
        ? { ok: false, entrega, texto: 'Rechazo inequívoco simulado.' }
        : { ok: true, texto: pantalla };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const puente = new PuenteMovil('http://127.0.0.1', 'token-ficticio', fetcher);
  const tool = createMovilControlTool(() => puente, {
    recibos,
    guardia,
    cuentaAtrasMs: opts.cuentaAtrasMs ?? 0,
  });
  return {
    tool,
    peticiones,
    recibos,
    ponerEntrega: (valor: string) => {
      entrega = valor;
    },
    ponerPantalla: (valor: string) => {
      pantalla = valor;
    },
  };
}

function valor(r: { details: unknown }, nombre: string): string {
  const dato = (r.details as Record<string, unknown>)[nombre];
  expect(typeof dato).toBe('string');
  return dato as string;
}

it.each(['iphone', 'android'] as const)(
  'pérdida de respuesta + guardia nueva en %s: no repite y exige lectura válida',
  async (plataforma) => {
    const anterior = simular();
    anterior.ponerEntrega('perdida');
    const primero = await anterior.tool.execute('m', { ...gesto, plataforma });
    expect(primero.details).toMatchObject({ entrega: 'desconocido', estado_run: 'needs' });
    const recibo = valor(primero, 'recibo_final');
    expect(recibo).toMatch(/^recibo-[a-f0-9]{32}$/);
    const nueva = simular();
    const duplicada = await nueva.tool.execute('m2', { ...gesto, plataforma, run_id: 'nuevo' });
    expect(duplicada.details).toMatchObject({
      entrega: 'no-enviado',
      duplicada: true,
      run_id: recibo,
    });
    const pedir = { ...leer, plataforma, run_id: recibo, verificacion: 'cambio' } as const;
    expect((await nueva.tool.execute('antes', pedir)).details).not.toHaveProperty('verificado');
    ahora += 90_000;
    expect(
      (await nueva.tool.execute('estado', { ...pedir, action: 'estado' })).details,
    ).not.toHaveProperty('verificado');
    expect(
      (
        await nueva.tool.execute('otro', {
          ...pedir,
          plataforma: plataforma === 'iphone' ? 'android' : 'iphone',
        })
      ).details,
    ).not.toHaveProperty('verificado');
    nueva.ponerPantalla('Sin elementos. Prueba pantalla.');
    expect((await nueva.tool.execute('sin-evidencia', pedir)).details).not.toHaveProperty(
      'verificado',
    );
    nueva.ponerPantalla('Vista ficticia afectada');
    expect(
      (await nueva.tool.execute('sin-cambio', { ...pedir, verificacion: 'sin-cambio' })).details,
    ).not.toHaveProperty('verificado');
    const lectura = await nueva.tool.execute('comprobar', pedir);
    expect(lectura.details).toMatchObject({ verificado: recibo, recibo_final: recibo });
    const gestoTrazado = pasoMovil('tocar', primero);
    const lecturaTrazada = pasoMovil('leer', lectura);
    expect(gestoTrazado?.id).toBe(lecturaTrazada?.id);
    expect(
      unverifiedDone('He enviado el mensaje ficticio', [
        { tool: 'movil_control', action: 'tocar', ok: true, movil: gestoTrazado },
        { tool: 'movil_control', action: 'leer', ok: true, movil: lecturaTrazada },
      ]),
    ).toBeNull();
    expect(
      (await nueva.tool.execute('m3', { ...gesto, plataforma, run_id: 'otro' })).details,
    ).toMatchObject({ duplicada: true, estado_run: 'verificado' });
    expect(anterior.peticiones).toEqual(['tocar']);
    expect(nueva.peticiones.filter((accion) => accion === 'tocar')).toHaveLength(0);
  },
);

it.each(['iphone', 'android'] as const)(
  'un filtro sin resultados no cierra un recibo recuperado en %s',
  async (plataforma) => {
    const origen = simular();
    const r = await origen.tool.execute('m', { ...gesto, plataforma });
    const id = valor(r, 'recibo_final');
    const nueva = simular();
    const pedir = {
      ...leer,
      plataforma,
      run_id: id,
      verificacion: 'cambio',
      buscar: 'envio',
    } as const;
    const sinCoincidencia = await nueva.tool.execute('sin', pedir);
    expect(sinCoincidencia.details).not.toHaveProperty('verificado');
    expect(nueva.recibos.pendientes(plataforma).map((x) => x.id)).toEqual([id]);
    nueva.ponerPantalla('«Envío» centro (12, 28)');
    const visible = await nueva.tool.execute('con', pedir);
    expect(visible.details).toMatchObject({ verificado: id, recibo_final: id });
    expect(nueva.recibos.pendientes(plataforma)).toEqual([]);
    expect(nueva.peticiones).toEqual(['leer', 'leer']);
  },
);

it.each(['iphone', 'android'] as const)(
  'una coordenada o una transición no cierran el recibo tras reiniciar en %s',
  async (plataforma) => {
    const origen = simular();
    const r = await origen.tool.execute('m', { ...gesto, plataforma });
    const id = valor(r, 'recibo_final');
    const nueva = simular();
    const pedir = { ...leer, plataforma, run_id: id, verificacion: 'cambio' } as const;
    for (const [texto, buscar] of [
      ['«Otro» centro (144, 30)', '144'],
      ['«Loading…» centro (18, 30)', undefined],
    ] as const) {
      nueva.ponerPantalla(texto);
      const sin = await nueva.tool.execute('sin', { ...pedir, buscar });
      expect(sin.details).not.toHaveProperty('verificado');
      expect(nueva.recibos.pendientes(plataforma).map((x) => x.id)).toEqual([id]);
    }
    nueva.ponerPantalla('«144» centro (12, 28)');
    const visible = await nueva.tool.execute('con', { ...pedir, buscar: '144' });
    expect(visible.details).toMatchObject({ verificado: id, recibo_final: id });
    expect(nueva.peticiones).toEqual(['leer', 'leer', 'leer']);
    expect(origen.peticiones).toEqual(['tocar']);
  },
);

it('un recibo cerrado no reaparece; localiza el run vivo sin exponer texto al almacén', async () => {
  const s = simular();
  const r = await s.tool.execute('envio', gesto);
  const recibo = valor(r, 'recibo_final');
  const bytes = readFileSync(archivo);
  for (const privado of [llave, gesto.objetivo, gesto.etiqueta, gesto.run_id, 'Vista ficticia']) {
    expect(bytes.includes(Buffer.from(privado))).toBe(false);
  }
  expect(
    pasoMovil('leer', { details: { entrega: 'hecho', recibo_final: recibo } }),
  ).toBeUndefined();
  const ver = await s.tool.execute('lectura', { ...leer, run_id: recibo, verificacion: 'cambio' });
  expect(ver.details).toMatchObject({ verificado: gesto.run_id, recibo_final: recibo });
  expect(simular().recibos.pendientes('iphone')).toEqual([]);
  expect((await s.tool.execute('mueve', { ...gesto, run_id: recibo })).details).toMatchObject({
    entrega: 'no-enviado',
  });
  expect(s.peticiones).toEqual(['tocar', 'leer']);
});

it('cambiar run_id sin objetivo no abre otro intento; TTL -1 bloquea y al vencer solo una orden explícita inicia otro', async () => {
  const anterior = simular();
  await anterior.tool.execute('m', { ...gesto, objetivo: undefined });
  const nueva = simular();
  ahora += TTL_CLAVE_FINAL_MS - 1;
  expect(
    (await nueva.tool.execute('m2', { ...gesto, objetivo: undefined, run_id: 'otro' })).details,
  ).toMatchObject({ duplicada: true });
  expect(nueva.peticiones).toEqual([]);
  ahora++;
  expect(nueva.recibos.pendientes('iphone')).toEqual([]);
  expect(
    (
      await nueva.tool.execute('pedido-explicito', {
        ...gesto,
        objetivo: undefined,
        run_id: 'otro',
      })
    ).details,
  ).toMatchObject({ entrega: 'hecho' });
  expect(nueva.peticiones).toEqual(['tocar']);
});

it.each(['vencido', 'verificado por el otro proceso'] as const)(
  'un recibo %s no atasca la verificación nueva de un run que sigue vivo',
  async (caso) => {
    const s = simular();
    const accion = await s.tool.execute('m', gesto);
    const id = valor(accion, 'recibo_final');
    if (caso === 'vencido') ahora += TTL_CLAVE_FINAL_MS;
    else {
      const comprobacion = await simular().tool.execute('proceso-b', {
        ...leer,
        run_id: id,
        verificacion: 'cambio',
      });
      expect(comprobacion.details).toMatchObject({ verificado: id });
    }
    s.ponerPantalla('Sin elementos. Prueba pantalla.');
    const args = { ...leer, run_id: gesto.run_id, verificacion: 'cambio' } as const;
    expect((await s.tool.execute('sin-evidencia', args)).details).not.toHaveProperty('verificado');
    s.ponerPantalla('Evidencia ficticia fresca');
    expect((await s.tool.execute('con-evidencia', args)).details).toMatchObject({
      verificado: gesto.run_id,
      recibo_final: id,
    });
    expect(s.peticiones).toEqual(['tocar', 'leer', 'leer']);
  },
);

it('otro proceso con token rotado no puede reenviar en el TTL aunque cambie la huella', async () => {
  await simular().tool.execute('primero', gesto);
  const nueva = simular({ token: 'llave-rotada-de-prueba' });
  const bloqueo = await nueva.tool.execute('repetir', { ...gesto, run_id: 'otro' });
  expect(bloqueo.details).toMatchObject({ entrega: 'no-enviado', recibo_no_disponible: true });
  expect(nueva.peticiones).toEqual([]);
  ahora += TTL_CLAVE_FINAL_MS;
  expect(
    (await nueva.tool.execute('pedido-explicito', { ...gesto, run_id: 'otro' })).details,
  ).toMatchObject({ entrega: 'hecho' });
});

it('solo no-enviado inequívoco elimina la reserva', async () => {
  const anterior = simular();
  anterior.ponerEntrega('no-enviado');
  expect((await anterior.tool.execute('rechazado', gesto)).details).toMatchObject({
    entrega: 'no-enviado',
  });
  const nueva = simular();
  expect(nueva.recibos.pendientes('iphone')).toEqual([]);
  expect((await nueva.tool.execute('pedido-explicito', gesto)).details).toMatchObject({
    entrega: 'hecho',
  });
  expect(nueva.peticiones).toEqual(['tocar']);
});

it('mirar, cancelar en la cuenta atrás y vista incorrecta no escriben recibos ni mandan gestos', async () => {
  const s = simular({ cuentaAtrasMs: 15 });
  await s.tool.execute('leer', leer);
  expect(existsSync(archivo)).toBe(false);
  const abort = new AbortController();
  const pendiente = s.tool.execute('cancelar', gesto, abort.signal);
  abort.abort();
  expect((await pendiente).details).toMatchObject({ entrega: 'no-enviado' });
  expect(existsSync(archivo)).toBe(false);
  expect(
    (await s.tool.execute('vista-antigua', { ...gesto, vista: '0'.repeat(20) })).details,
  ).toMatchObject({ entrega: 'no-enviado', vistaInvalida: true });
  expect(s.peticiones).toEqual(['leer', 'leer']);
  expect(existsSync(archivo)).toBe(false);
});

it.each(['corrupta', 'bloqueada'] as const)(
  'base %s: no envía y sigue dejando leer',
  async (fallo) => {
    const s = simular();
    const Db = loadDatabaseSync();
    let db: InstanceType<typeof Db> | undefined;
    try {
      if (fallo === 'corrupta') writeFileSync(archivo, 'no es SQLite');
      else {
        s.recibos.reservar('iphone', 'otra-huella');
        db = new Db(archivo);
        db.exec('BEGIN IMMEDIATE');
      }
      const r = await s.tool.execute('m', gesto);
      expect(r.details).toMatchObject({ entrega: 'no-enviado', recibo_no_disponible: true });
      expect(s.peticiones).toEqual([]);
      expect((await s.tool.execute('mirar', leer)).details).toMatchObject({ entrega: 'hecho' });
      expect(s.peticiones).toEqual(['leer']);
    } finally {
      db?.close();
    }
  },
);

it.each(['iphone', 'android'] as const)(
  'recibo en %s no da aprobación de otro gesto',
  async (plataforma) => {
    const s = simular();
    let consultas = 0;
    const gate = new Gate({ fullControl: true, approver: () => ++consultas === 1 });
    gate.setScope('s', 'movil_control', 'always');
    const args = { ...gesto, plataforma };
    const call = { tool: 'movil_control', args, actor: 'local' };
    const primero = await gate.check('s', call);
    expect(primero.verdict).toBe('allow');
    if (primero.verdict === 'allow') await s.tool.execute('con-aprobacion', args);
    expect(
      (await gate.check('s', { ...call, args: { ...args, objetivo: 'otra acción real' } })).verdict,
    ).toBe('deny');
    expect((await new Gate({ fullControl: true }).check('s', call)).verdict).toBe('deny');
    expect(consultas).toBe(2);
    expect(s.peticiones).toEqual(['tocar']);
  },
);

function hijo(modo: 'carrera' | 'caida') {
  const proc = fork(
    fileURLToPath(new URL('./fixtures/movil-recibo-child.ts', import.meta.url)),
    [archivo, modo],
    {
      execArgv: ['--import', 'tsx'],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
  hijos.push(proc);
  const mensajes: unknown[] = [];
  proc.on('message', (m) => mensajes.push(m));
  return { proc, mensajes };
}

it('dos procesos de verdad compiten por un solo RPC ficticio', async () => {
  const a = hijo('carrera');
  const b = hijo('carrera');
  await Promise.all([once(a.proc, 'message'), once(b.proc, 'message')]);
  const salieron = Promise.all([once(a.proc, 'exit'), once(b.proc, 'exit')]);
  a.proc.send('ejecutar');
  b.proc.send('ejecutar');
  await salieron;
  expect([...a.mensajes, ...b.mensajes].filter((m) => m === 'tocados')).toHaveLength(1);
  expect(simular().recibos.pendientes('iphone')).toHaveLength(1);
}, 10_000);

it('matar el proceso tras el despacho y antes de responder no abre otro RPC', async () => {
  const a = hijo('caida');
  expect((await once(a.proc, 'message'))[0]).toBe('listo');
  const despacho = once(a.proc, 'message');
  a.proc.send('ejecutar');
  expect((await despacho)[0]).toBe('tocados');
  const salio = once(a.proc, 'exit');
  a.proc.kill('SIGKILL');
  await salio;
  const s = simular();
  expect(
    (await s.tool.execute('posreinicio', { ...gesto, run_id: 'otra-sesion' })).details,
  ).toMatchObject({ entrega: 'no-enviado', duplicada: true, estado_run: 'needs' });
  expect(s.peticiones).toEqual([]);
  expect(s.recibos.pendientes('iphone')).toHaveLength(1);
}, 10_000);
