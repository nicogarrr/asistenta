import { webcrypto } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { afterEach, expect, it, vi } from 'vitest';
import { pasoMovil } from '../src/core/hecho.js';
import { reciboDelGesto } from '../src/core/pasos-encargo.js';
import { PanelStop } from '../src/daemon/panel-stop.js';
import { Store } from '../src/db.js';
import { RecibosFinalesMovil } from '../src/movil/recibos.js';
import { TTL_CLAVE_FINAL_MS } from '../src/movil/run-guard.js';
import { crearEncargos, type Encargos } from '../src/recuperacion/encargos.js';
import { renderPage } from '../src/webui/page.js';
import { startWebUi } from '../src/webui/server.js';

const panel = { kind: 'start', token: 'solo-para-pruebas' } as const;
const pestana = 'a'.repeat(32);
const otra = 'b'.repeat(32);
const dm = { cuenta: 'dm', owner: 71 } as const;
const orden = 'Tele e iPhone, luego PC';
const confirmar = (ref: string) => ({ ref, tipo: 'recibo-iphone-local', confirmado: true });
const activo = () => true;
const signal = () => new AbortController().signal;
const cerrar: Array<() => void> = [];
afterEach(() => {
  while (cerrar.length) cerrar.pop()?.();
  vi.restoreAllMocks();
});

function local(modo: 'normal' | 'otro' | 'varios' | 'duplicado' | 'cruzado' = 'normal') {
  const dir = mkdtempSync(join(tmpdir(), 'pa-recibo-panel-'));
  const ruta = join(dir, 'registro.db');
  const db = new Store(join(dir, 'kv.db'));
  cerrar.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let ahora = 1_000_000;
  const reloj = () => ahora;
  const fichero = new RecibosFinalesMovil(ruta, 'solo-pruebas', reloj);
  const primer = fichero.reservar('iphone', 'paso anterior').recibo.id;
  fichero.completar(primer, 'hecho');
  // Un recibo ajeno en estado diferente jamás sirve como sustituto.
  expect(fichero.prepararLectura('iphone', primer)?.()).toBe(true);
  const id = fichero.reservar(modo === 'otro' ? 'android' : 'iphone', 'paso actual').recibo.id;
  fichero.completar(id, 'desconocido');
  let registro: RecibosFinalesMovil | undefined = fichero;
  const abrir = (otroPanel = panel) =>
    crearEncargos(db, otroPanel, dm.owner, reloj, () => registro);
  const original = abrir();
  const t = original.iniciar(dm, orden, activo, pestana);
  function paso(gesto: string, recibo: string) {
    t?.antes(gesto, 'movil_control', 'tocar', true);
    const resultado = {
      details: {
        entrega: 'desconocido',
        estado_run: 'needs',
        hito: 'verificacion-pendiente',
        run_id: gesto,
        recibo_final: recibo,
      },
    };
    t?.despues(gesto, {
      bloqueado: false,
      fallo: false,
      movil: pasoMovil('tocar', resultado, 'iphone'),
      reciboFinal: modo === 'cruzado' ? primer : reciboDelGesto(resultado),
    });
  }
  paso('uno', id);
  if (modo === 'varios') paso('dos', fichero.reservar('iphone', 'otra').recibo.id);
  if (modo === 'duplicado') paso('duplicado', id);
  const mirar = vi.spyOn(fichero, 'consultarPasoIphone');
  const comprobar = (e: Encargos, pedido: unknown, desde = pestana) =>
    e.comprobar(dm.owner, desde, pedido, signal());
  const opcion = (e: Encargos) => e.ver(dm.owner, pestana)[0]?.local;
  function pedir(e: Encargos) {
    const o = opcion(e);
    if (!o) throw Error('Falta el botón');
    return confirmar(o.ref);
  }
  return {
    original,
    db,
    ruta,
    id,
    fichero,
    t,
    mirar,
    abrir,
    opcion,
    pedir,
    comprobar,
    avanzar: (n: number) => {
      ahora += n;
    },
    cambiar: (r?: RecibosFinalesMovil) => {
      registro = r;
    },
    rotar: () => {
      registro = new RecibosFinalesMovil(ruta, 'otra-clave', reloj);
    },
  };
}

it('solo su propio paso: sesión, propietario y consentimiento exactos; nunca enumera ni confirma otro recibo', () => {
  const l = local(),
    e = l.abrir();
  expect(l.opcion(l.original)).toBeUndefined();
  expect(e.ver(72, pestana)).toEqual([]);
  expect(e.ver(71, otra)[0]?.local).toBeUndefined();
  expect(e.ver(71)[0]?.local).toBeUndefined();
  const p = l.pedir(e);
  expect(l.pedir(e)).toEqual(p);
  const cancelado = new AbortController();
  cancelado.abort();
  expect(e.comprobar(71, pestana, p, cancelado.signal)).toBeNull();
  expect(e.comprobar(72, pestana, p, signal())).toBeNull();
  expect(l.comprobar(e, p, otra)).toBeNull();
  for (const incorrecto of [
    null,
    {},
    'sí',
    { ...p, confirmado: false },
    { ...p, confirmado: 'sí' },
    { ...p, tipo: 'movil_control' },
    { ...p, accion: 'enviar' },
    { ...p, ref: l.id },
    { ...p, ref: 'f'.repeat(32) },
  ])
    expect(l.comprobar(e, incorrecto)).toBeNull();
  expect(l.mirar).not.toHaveBeenCalled();
  const antes = readFileSync(l.ruta);
  expect(l.comprobar(e, p)).toEqual({ estado: 'pendiente' });
  expect(readFileSync(l.ruta).equals(antes)).toBe(true);
  expect(l.comprobar(e, p)).toBeNull();
  expect(l.mirar).toHaveBeenCalledOnce();
  expect(l.opcion(l.abrir())).toBeUndefined();
  expect(l.fichero.pendientes('iphone').map((r) => r.id)).toEqual([l.id]);
  expect(e.ver(71)[0]?.pasos).toContain('iPhone · gesto · sin confirmar');
});

it('dos instancias compiten; no reaparece el permiso ni con el cierre tardío del turno ni al reiniciar', () => {
  const l = local(),
    a = l.abrir(),
    b = l.abrir();
  const x = l.pedir(a),
    y = l.pedir(b);
  expect(x.ref).not.toBe(y.ref);
  expect(l.comprobar(a, y)).toBeNull();
  expect(l.comprobar(a, x)?.estado).toBe('pendiente');
  expect(l.comprobar(b, y)).toBeNull();
  l.t?.antes('pc', 'browser', 'snapshot', false);
  l.t?.despues('pc', { bloqueado: false, fallo: false, respuesta: true });
  expect(l.opcion(l.abrir())).toBeUndefined();
  expect(l.mirar).toHaveBeenCalledOnce();
});

it('un reinicio o un token caducado nunca validan la referencia anterior', () => {
  const l = local(),
    a = l.abrir(),
    b = l.abrir();
  const p = l.pedir(a);
  expect(l.comprobar(b, p)).toBeNull();
  l.avanzar(120000);
  expect(l.comprobar(a, p)).toBeNull();
  const nuevo = l.pedir(a);
  expect(nuevo.ref).not.toBe(p.ref);
  expect(l.comprobar(a, p)).toBeNull();
  l.avanzar(TTL_CLAVE_FINAL_MS - 120000);
  expect(l.opcion(a)).toBeUndefined();
  expect(l.comprobar(a, nuevo)).toBeNull();
  expect(l.mirar).not.toHaveBeenCalled();
});

it.each([
  'stop',
  'otra orden',
  'otra clave',
  'giro del reloj',
  'alteración',
  'fallo de disco',
] as const)('sin lectura ante %s', (caso) => {
  const l = local(),
    e = l.abrir();
  const pedido = l.pedir(e);
  if (caso === 'stop') {
    const corte = new PanelStop(71);
    corte.alRevocar = e.revocar;
    corte.parar(
      {
        account: 'main',
        channel: 'telegram',
        userId: '71',
        chatId: '71',
        isGroup: false,
        text: '/stop',
        authorised: true,
        messageId: '45',
        receivedAt: new Date().toISOString(),
      },
      71,
    );
    expect(l.opcion(l.abrir())).toBeUndefined();
  }
  if (caso === 'otra orden') e.iniciar(dm, 'Corrige lo anterior', activo, pestana);
  if (caso === 'otra clave')
    expect(
      crearEncargos(
        l.db,
        { kind: 'start', token: 'otra' },
        71,
        () => 1000000,
        () => l.fichero,
      ).ver(71, pestana),
    ).toEqual([]);
  if (caso === 'giro del reloj') l.avanzar(-1000);
  if (caso === 'alteración') l.db.kvSet('encargo:v1:dm', '{}');
  if (caso === 'fallo de disco')
    vi.spyOn(l.db, 'kvReemplazarSi').mockImplementation(() => {
      throw Error('disco lleno');
    });
  if (caso !== 'otra clave') expect(l.comprobar(e, pedido)).toBeNull();
  expect(l.mirar).not.toHaveBeenCalled();
});

it.each([
  'retirado',
  'apagado',
  'token rotado',
  'lectura rota',
  'otro dispositivo',
  'desaparecido',
  'fuera del límite de consulta',
] as const)('sin alternativa ni repetición si el recibo está %s', (caso) => {
  const l = local(caso === 'otro dispositivo' ? 'otro' : 'normal'),
    e = l.abrir();
  const p = l.pedir(e);
  if (caso === 'retirado') l.fichero.completar(l.id, 'no-enviado');
  if (caso === 'apagado') l.cambiar(undefined);
  if (caso === 'token rotado') l.rotar();
  if (caso === 'lectura rota')
    l.mirar.mockImplementation(() => {
      throw Error('no divulgar');
    });
  if (caso === 'desaparecido') rmSync(l.ruta);
  if (caso === 'fuera del límite de consulta')
    for (let i = 0; i < 63; ++i) l.fichero.reservar('iphone', String(i));
  const escritura = vi.spyOn(l.fichero, 'completar');
  const reserva = vi.spyOn(l.fichero, 'reservar');
  const verificar = vi.spyOn(l.fichero, 'prepararLectura');
  for (let i = 0; i < 2; ++i) expect(l.comprobar(e, p)).toBeNull();
  expect(l.opcion(l.abrir())).toBeUndefined();
  expect(escritura).not.toHaveBeenCalled();
  expect(reserva).not.toHaveBeenCalled();
  expect(verificar).not.toHaveBeenCalled();
});

it.each(['varios', 'duplicado', 'cruzado'] as const)('no ofrece una opción ambigua: %s', (modo) => {
  const l = local(modo);
  expect(l.opcion(l.abrir())).toBeUndefined();
  expect(l.mirar).not.toHaveBeenCalled();
});

it('un texto, una lectura o un resultado contradictorio no crean una capacidad', () => {
  const id = `recibo-${'f'.repeat(32)}`;
  for (const details of [
    undefined,
    {},
    { recibo_final: id },
    ...[
      { entrega: 'no-enviado' },
      { duplicada: true },
      { recibo_pendiente_actualizar: true },
      { estado_run: 'verificado' },
      { recibo_final: 'run' },
      { hito: 'otro' },
    ].map((d) => ({
      entrega: 'hecho',
      estado_run: 'needs',
      hito: 'verificacion-pendiente',
      run_id: 'uno',
      recibo_final: id,
      ...d,
    })),
  ])
    expect(reciboDelGesto({ details, content: [{ text: 'Hecho' }] })).toBeUndefined();
});

it.each(['pendiente', 'verificado', 'error'])(
  'el botón solo consulta al pulsar y no cambia el justificante original: %s',
  async (estado) => {
    const l = local(),
      e = l.abrir();
    const html = renderPage();
    const { document } = parseHTML(html);
    const extraer = (a: string, b: string) =>
      html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
    const pedir = vi.fn(async () => ({ tareas: [], atrasadas: [], encargos: e.ver(71, pestana) }));
    const enviar = vi.fn(async () => {
      if (estado === 'error') throw Error('privado');
      return { estado };
    });
    const js = [
      extraer('function nodo(', 'function nombreCampo('),
      extraer('function pintarCarga(', 'function pintarError('),
      extraer('async function cargarTareas(', 'function filaReparto('),
      'cargarTareas()',
    ].join('\n');
    await runInNewContext(js, { document, pedir, enviar });
    const boton = document.querySelector<HTMLButtonElement>('#panel-tareas details button');
    expect(boton?.textContent).toBe('Comprobar el recibo local');
    expect(enviar).not.toHaveBeenCalled();
    expect(document.toString()).not.toContain(l.pedir(e).ref);
    boton?.click();
    boton?.click();
    await new Promise<void>((listo) => setImmediate(listo));
    expect(enviar.mock.calls).toEqual([['/api/encargos/recibo', l.pedir(e), 10000]]);
    const salida = document.querySelector('#panel-tareas details')?.textContent ?? '';
    expect(salida).toContain(
      'No verifica la entrega en Mensajes o WhatsApp ni vuelve a tocar el iPhone.',
    );
    expect(salida).toContain('gesto · sin confirmar');
    expect(salida).not.toMatch(/privado|entregado|gesto · comprobado/);
    expect(salida).toContain(estado === 'error' ? 'No se ha podido comprobar' : estado);
  },
);

// Ejecuta la misma validación HTTP sin abrir sockets ni acceder a un dispositivo.
type Solicitud = (req: Readable, res: EventEmitter) => void;
let atender: Solicitud;
vi.mock('../src/node-http.js', async (real) => {
  const http = await real<typeof import('../src/node-http.js')>();
  return {
    ...http,
    createServer: (fn: Solicitud) => {
      atender = fn;
      const servidor = Object.assign(new EventEmitter(), {
        listen: () => queueMicrotask(() => servidor.emit('listening')),
        address: () => ({ address: '127.0.0.1', port: 1234 }),
      });
      return servidor;
    },
  };
});

async function pedirApi(
  url: string,
  body?: unknown,
  vista = pestana,
  token = panel.token as string,
) {
  const entrada = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
    url,
    method: body ? 'POST' : 'GET',
    headers: { host: '127.0.0.1', authorization: `Bearer ${token}`, 'x-asistenta-vista': vista },
  });
  const fin = Promise.withResolvers<{ status: number; body: string }>();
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

it('ruta protegida: nunca pasa por chat, no distribuye la referencia y solo acepta el POST exacto una vez', async () => {
  const l = local(),
    e = l.abrir();
  const chat = vi.fn(async () => ({ text: 'sin modelo' }));
  const stop = new PanelStop(71);
  const servicio = await startWebUi({
    token: panel.token,
    status: () => ({}),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({}),
    registrarTurno: (c) => stop.registrar(c),
    tareas: (vista) => ({ tareas: [], atrasadas: [], encargos: e.ver(71, vista) }),
    reciboLocal: (vista, p, signal) => e.comprobar(71, vista, p, signal),
    chat,
  });
  try {
    await pedirApi('/api/chat', { text: 'hola' });
    expect(chat).toHaveBeenCalledWith('hola', expect.objectContaining({ pestana }));
    chat.mockClear();
    const ruta = '/api/encargos/recibo';
    const tareas = '/api/tareas';
    const r = await pedirApi(tareas);
    const ref = JSON.parse(r.body).encargos[0].local.ref;
    const p = confirmar(ref);
    expect(r.status).toBe(200);
    expect(r.body).not.toContain(l.id);
    expect((await pedirApi(tareas, undefined, otra)).body).not.toContain('"ref":');
    expect((await pedirApi('/api/tareas?vista=resumen')).body).not.toContain('encargos');
    expect((await pedirApi(ruta)).status).toBe(405);
    expect((await pedirApi(ruta, p, pestana, 'revocado')).status).toBe(401);
    expect((await pedirApi(ruta, p, otra)).status).toBe(409);
    expect((await pedirApi(ruta, p, '')).status).toBe(409);
    expect((await pedirApi(ruta, { ...p, action: 'tocar' })).status).toBe(409);
    expect((await pedirApi(ruta, { ...p, confirmado: false })).status).toBe(409);
    expect((await pedirApi('/api/encargos/recibo?ref=123', p)).status).toBe(409);
    expect(l.mirar).not.toHaveBeenCalled();
    const intentos = await Promise.all([pedirApi(ruta, p), pedirApi(ruta, p)]);
    expect(intentos.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(JSON.parse(intentos.find((x) => x.status === 200)?.body ?? '{}')).toEqual({
      estado: 'pendiente',
    });
    expect(l.mirar).toHaveBeenCalledOnce();
    expect(chat).not.toHaveBeenCalled();
  } finally {
    await servicio.close();
  }
});

it('cada pestaña mantiene su identificador solo en memoria y lo envía a tres rutas', async () => {
  const html = renderPage();
  const fragmento = (a: string, b: string) =>
    html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
  async function pesta() {
    const refs: string[] = [];
    const fetch = vi.fn(async (_url: string, params: { headers: Record<string, string> }) => {
      refs.push(params.headers['X-Asistenta-Vista'] ?? '');
      return { ok: true, status: 200, json: async () => ({}) };
    });
    await runInNewContext(
      [
        fragmento('function nuevaVista()', 'var token = tokenDeUrl;'),
        fragmento('async function llamar(', 'function listaDeSesiones('),
        "Promise.all([enviar('/api/chat',{text:'hola'}),pedir('/api/tareas'),enviar('/api/encargos/recibo',{}),pedir('/api/status')])",
      ].join('\n'),
      {
        window: { crypto: webcrypto },
        token: panel.token,
        fetch,
        setTimeout,
        clearTimeout,
        AbortController,
      },
    );
    expect(refs[0]).toMatch(/^[a-f0-9]{32}$/);
    expect(refs).toEqual([refs[0], refs[0], refs[0], '']);
    return refs[0];
  }
  expect(await pesta()).not.toBe(await pesta());
});
