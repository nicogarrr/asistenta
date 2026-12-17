import { expect, it } from 'vitest';
import { pasoMovil, unverifiedDone } from '../src/core/hecho.js';
import { type PuenteFetch, PuenteMovil } from '../src/movil/puente.js';
import { GuardiaRunMovil } from '../src/movil/run-guard.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

// Dos hilos comparten guardia. Retenemos la primera lectura sin depender de
// timers, del orden de red ni de que el reloj avance entre gestos.
function escenario() {
  const espera = Promise.withResolvers<void>();
  const inicio = Promise.withResolvers<void>();
  let retener = true;
  let toques = 0;
  const fetcher: PuenteFetch = async (_, init) => {
    const { accion } = JSON.parse(init?.body ?? '{}');
    if (accion === 'tocar') {
      if (++toques === 2) throw new Error('Respuesta perdida tras el segundo gesto');
    } else if (retener) {
      retener = false;
      inicio.resolve();
      await espera.promise;
    }
    const body = {
      ok: true,
      texto: 'Resultado simulado',
      imagen_png_base64: accion === 'pantalla' ? 'aG9sYQ==' : undefined,
    };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const puente = new PuenteMovil('http://127.0.0.1', 'prueba', fetcher);
  const guardia = new GuardiaRunMovil({ ahora: () => 0 });
  const hilo = () => createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
  const uno = hilo();
  const dos = hilo();
  const tocar = (objetivo: string, run_id = 'run') =>
    uno.execute('t', {
      plataforma: 'iphone',
      action: 'tocar',
      x: 1,
      y: 2,
      finalidad: 'confirmar',
      objetivo,
      run_id,
    });
  const verificar = (action: 'leer' | 'pantalla', run_id?: string) =>
    dos.execute('v', { plataforma: 'iphone', action, verificacion: 'cambio', run_id });
  const pendientes = () => guardia.estado('iphone').needs.map((r) => r.objetivo);
  return { tocar, verificar, pendientes, inicio: inicio.promise, soltar: espera.resolve };
}

it.each(['leer', 'pantalla'] as const)(
  'una respuesta tardía de %s no da por hecho otro gesto del mismo run_id',
  async (accion) => {
    const s = escenario();
    await s.tocar('primero');
    const tardia = s.verificar(accion, 'run');
    await s.inicio;
    expect((await s.verificar('leer', 'run')).details).toMatchObject({ verificado: 'run' });
    const segundo = await s.tocar('segundo');
    expect(segundo.details).toMatchObject({ entrega: 'desconocido', estado_run: 'needs' });
    s.soltar();
    const anterior = await tardia;
    expect(anterior.details).not.toHaveProperty('verificado');
    expect(s.pendientes()).toEqual(['segundo']);
    const paso = (action: string, result: unknown) => ({
      tool: 'movil_control',
      action,
      ok: true,
      movil: pasoMovil(action, result),
    });
    const gesto = paso('tocar', segundo);
    expect(unverifiedDone('Hecho', [gesto, paso(accion, anterior)])).toContain('pendiente');
    const actual = await s.verificar('leer', 'run');
    expect(unverifiedDone('Hecho', [gesto, paso('leer', actual)])).toBeNull();
    expect(s.pendientes()).toEqual([]);
  },
);

it('si aparece otro pendiente durante una lectura sin id, se exige elegir operación', async () => {
  const s = escenario();
  await s.tocar('primero');
  const tardia = s.verificar('leer');
  await s.inicio;
  await s.tocar('segundo', 'otro');
  s.soltar();
  expect((await tardia).details).not.toHaveProperty('verificado');
  expect(s.pendientes()).toEqual(['primero', 'segundo']);
  await s.verificar('leer', 'otro');
  expect(s.pendientes()).toEqual(['primero']);
});

it.each(['', '  '])('run_id vacío %j no mueve el dispositivo ni crea locks', async (run_id) => {
  const s = escenario();
  const r = await s.tocar('primero', run_id);
  expect(r.details).toMatchObject({ entrega: 'no-enviado' });
  expect(s.pendientes()).toEqual([]);
  // El simulador pierde la segunda respuesta. No se ha gastado la primera.
  expect((await s.tocar('siguiente', 'valido')).details).toMatchObject({ entrega: 'hecho' });
});

it('dos ids generados iguales no pisan la reserva del otro dispositivo', async () => {
  const guardia = new GuardiaRunMovil({ nuevoId: () => 'igual' });
  const puente = new PuenteMovil('http://127.0.0.1', 'prueba', async () => ({
    ok: true,
    status: 200,
    text: async () => '{"ok":true,"texto":"Inicio simulado"}',
  }));
  const tool = createMovilControlTool(() => puente, { guardia });
  const mover = (plataforma: 'iphone' | 'android') =>
    tool.execute(plataforma, { plataforma, action: 'inicio' });
  const [a, b] = await Promise.all([mover('iphone'), mover('android')]);
  expect(a.details).toMatchObject({ estado_run: 'hecho' });
  expect(b.details).toMatchObject({ estado_run: 'hecho' });
  expect((a.details as { run_id: string }).run_id).not.toBe(
    (b.details as { run_id: string }).run_id,
  );
  expect(guardia.estado('iphone').titular).toBeNull();
  expect(guardia.estado('android').titular).toBeNull();
  expect((await mover('iphone')).details).toMatchObject({ estado_run: 'hecho' });
});

it('una colisión con un pendiente no borra la barrera de reintento ni confirma sin lectura', async () => {
  const guardia = new GuardiaRunMovil({ nuevoId: () => 'ocupado' });
  let toques = 0;
  const puente = new PuenteMovil('http://127.0.0.1', 'prueba', async (_, init) => {
    const { accion } = JSON.parse(init?.body ?? '{}');
    if (accion === 'tocar') {
      toques++;
      throw new Error('Respuesta perdida');
    }
    return { ok: true, status: 200, text: async () => '{"ok":true,"texto":"Resultado simulado"}' };
  });
  const tool = createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
  const final = {
    plataforma: 'iphone',
    action: 'tocar',
    x: 3,
    y: 4,
    finalidad: 'confirmar',
    objetivo: 'prueba',
  } as const;
  expect((await tool.execute('a', final)).details).toMatchObject({
    estado_run: 'needs',
    run_id: 'ocupado',
  });
  await tool.execute('b', { plataforma: 'android', action: 'inicio' });
  expect(guardia.estado('iphone').needs.map((r) => r.runId)).toEqual(['ocupado']);
  expect((await tool.execute('c', { ...final, run_id: 'otro' })).details).toMatchObject({
    duplicada: true,
  });
  expect(toques).toBe(1);
  const leer = { plataforma: 'iphone', action: 'leer', run_id: 'ocupado' } as const;
  expect((await tool.execute('d', leer)).details).not.toHaveProperty('verificado');
  expect((await tool.execute('e', { ...leer, verificacion: 'cambio' })).details).toMatchObject({
    verificado: 'ocupado',
  });
});
