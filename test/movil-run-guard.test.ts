import { describe, expect, it } from 'vitest';
import { type PuenteFetch, PuenteMovil } from '../src/movil/puente.js';
import {
  clasificarAccionMovil,
  esCodigoProhibido,
  GuardiaRunMovil,
} from '../src/movil/run-guard.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

// Contrato de run del móvil (ideas de Manina reimplementadas): lock por
// dispositivo, idempotencia de la acción final, estado needs con
// verificación, corrección que revoca y OTP prohibido. Puente simulado:
// sin teléfono real no se afirma que funcione en un iPhone/Android.

function puenteFalso(opts: { entrega?: string; demoraMs?: number } = {}) {
  const llamadas: Record<string, unknown>[] = [];
  let entrega = opts.entrega ?? 'hecho';
  const f: PuenteFetch = async (_url, init) => {
    llamadas.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
    const accion = llamadas.at(-1)?.accion as string;
    // La demora es del toque en vuelo; mirar responde al momento.
    if (opts.demoraMs && accion !== 'leer' && accion !== 'estado' && accion !== 'pantalla') {
      await new Promise((r) => setTimeout(r, opts.demoraMs));
    }
    const cuerpo =
      accion === 'leer'
        ? { ok: true, entrega: 'hecho', texto: '«Enviar» centro (100, 200) [pulsable]' }
        : entrega === 'hecho'
          ? { ok: true, entrega, texto: 'Hecho.' }
          : { ok: false, entrega, texto: 'El puente no confirmó.' };
    return { ok: true, status: 200, text: async () => JSON.stringify(cuerpo) };
  };
  return {
    puente: new PuenteMovil('http://127.0.0.1:8790', 'token-prueba', f),
    llamadas,
    setEntrega: (e: string) => {
      entrega = e;
    },
  };
}

const textoDe = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;
const detallesDe = (r: { details: unknown }) => r.details as Record<string, unknown>;

describe('clasificación estructurada y OTP', () => {
  it('la finalidad declarada manda; la etiqueta solo escala a final', () => {
    const base = { recurso: 'iphone', accion: 'tocar' };
    expect(clasificarAccionMovil({ ...base, accion: 'leer' })).toBe('mirar');
    expect(clasificarAccionMovil({ ...base, etiqueta: 'Aceptar', finalidad: 'pagar' })).toBe(
      'final',
    );
    expect(clasificarAccionMovil({ ...base, etiqueta: 'Enviar', finalidad: 'otra' })).toBe('final');
    expect(clasificarAccionMovil({ ...base, etiqueta: 'Aceptar' })).toBe('mover');
  });

  it('código de un solo uso prohibido por campo y por contexto', () => {
    const base = { recurso: 'iphone', accion: 'escribir' };
    expect(esCodigoProhibido({ ...base, texto: '123456', campo: 'codigo' })).toBe(true);
    expect(
      esCodigoProhibido({ ...base, texto: '123 456', etiqueta: 'Código de verificación' }),
    ).toBe(true);
    expect(esCodigoProhibido({ ...base, texto: 'hola Ana' })).toBe(false);
    expect(esCodigoProhibido({ ...base, texto: '2026', etiqueta: 'Año' })).toBe(false);
  });

  it('escribir un OTP no toca el puente y queda en needs', async () => {
    const { puente, llamadas } = puenteFalso();
    const tool = createMovilControlTool(() => puente, { guardia: new GuardiaRunMovil() });
    const r = await tool.execute('t', {
      plataforma: 'iphone',
      action: 'escribir',
      texto: '123456',
      campo: 'codigo',
    } as never);
    expect(textoDe(r)).toContain('No escribo códigos');
    expect(detallesDe(r).estado_run).toBe('needs');
    expect(llamadas).toEqual([]);
  });
});

describe('lock por dispositivo', () => {
  it('segundo run en el mismo móvil: busy con id y objetivo, sin tocar', async () => {
    const { puente, llamadas } = puenteFalso({ demoraMs: 40 });
    const guardia = new GuardiaRunMovil();
    const uno = createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
    const dos = createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
    const primero = uno.execute('t', {
      plataforma: 'iphone',
      action: 'tocar',
      x: 1,
      y: 2,
      etiqueta: 'Aceptar',
      objetivo: 'abrir el correo',
    } as never);
    const segundo = await dos.execute('t', {
      plataforma: 'iphone',
      action: 'tocar',
      x: 3,
      y: 4,
      etiqueta: 'Aceptar',
      objetivo: 'otro run cruzado',
    } as never);
    expect(textoDe(segundo)).toContain('busy');
    expect(textoDe(segundo)).toContain('abrir el correo');
    expect(detallesDe(segundo).estado_run).toBe('busy');
    expect(detallesDe(segundo).run_id).toBeTruthy();
    await primero;
    expect(llamadas).toHaveLength(1);
    // Otro dispositivo no comparte lock.
    const otro = await dos.execute('t', {
      plataforma: 'android',
      action: 'tocar',
      x: 3,
      y: 4,
      etiqueta: 'Aceptar',
    } as never);
    expect(textoDe(otro)).toContain('Hecho');
  });

  it('mirar nunca se bloquea: leer durante un toque en vuelo', async () => {
    const { puente } = puenteFalso({ demoraMs: 40 });
    const guardia = new GuardiaRunMovil();
    const tool = createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
    const toque = tool.execute('t', {
      plataforma: 'iphone',
      action: 'tocar',
      x: 1,
      y: 2,
      etiqueta: 'Aceptar',
      objetivo: 'moviendo',
    } as never);
    const lectura = await tool.execute('t', {
      plataforma: 'iphone',
      action: 'leer',
    } as never);
    expect(textoDe(lectura)).toContain('Enviar');
    expect(textoDe(lectura)).toContain('busy');
    await toque;
  });
});

describe('idempotencia de la acción final y needs', () => {
  const enviar = {
    plataforma: 'iphone',
    action: 'tocar',
    x: 100,
    y: 200,
    etiqueta: 'Enviar',
    finalidad: 'enviar',
    objetivo: 'mandar el mensaje a Ana',
  };

  it('el toque final se hace una vez; repetir queda en needs sin tocar', async () => {
    const { puente, llamadas } = puenteFalso();
    const guardia = new GuardiaRunMovil();
    const tool = createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
    const r1 = await tool.execute('t', enviar as never);
    expect(detallesDe(r1).estado_run).toBe('needs');
    expect(detallesDe(r1).hito).toBe('verificacion-pendiente');
    expect(textoDe(r1)).toContain('una sola vez');
    const r2 = await tool.execute('t', enviar as never);
    expect(textoDe(r2)).toContain('No repito la acción final');
    expect(detallesDe(r2).duplicada).toBe(true);
    expect(llamadas).toHaveLength(1);
    // Sin cambio en pantalla sigue en needs; con cambio se verifica,
    // pero la clave sigue bloqueando el doble envío.
    await tool.execute('t', {
      plataforma: 'iphone',
      action: 'leer',
      verificacion: 'sin-cambio',
    } as never);
    expect(guardia.estado('iphone').needs).toHaveLength(1);
    const r3 = await tool.execute('t', enviar as never);
    expect(detallesDe(r3).duplicada).toBe(true);
    await tool.execute('t', {
      plataforma: 'iphone',
      action: 'leer',
      verificacion: 'cambio',
    } as never);
    expect(guardia.estado('iphone').needs).toHaveLength(0);
    const r4 = await tool.execute('t', enviar as never);
    expect(detallesDe(r4).duplicada).toBe(true);
    expect(llamadas.filter((l) => l.accion === 'tocar')).toHaveLength(1);
    // Otro objetivo es otra acción: pasa (la Gate vuelve a preguntar).
    const r5 = await tool.execute('t', {
      ...enviar,
      objetivo: 'mandar otro mensaje distinto',
    } as never);
    expect(detallesDe(r5).estado_run).toBe('needs');
    expect(llamadas.filter((l) => l.accion === 'tocar')).toHaveLength(2);
  });

  it('entrega desconocida: needs y no se reintenta el toque final', async () => {
    const { puente, llamadas } = puenteFalso({ entrega: 'desconocido' });
    const tool = createMovilControlTool(() => puente, {
      guardia: new GuardiaRunMovil(),
      cuentaAtrasMs: 0,
    });
    const r1 = await tool.execute('t', enviar as never);
    expect(textoDe(r1)).toContain('needs');
    expect(detallesDe(r1).estado_run).toBe('needs');
    const r2 = await tool.execute('t', enviar as never);
    expect(detallesDe(r2).duplicada).toBe(true);
    expect(llamadas).toHaveLength(1);
  });

  it('no-enviado libera la clave: reintentar es seguro', async () => {
    const falso = puenteFalso({ entrega: 'no-enviado' });
    const tool = createMovilControlTool(() => falso.puente, {
      guardia: new GuardiaRunMovil(),
      cuentaAtrasMs: 0,
    });
    const r1 = await tool.execute('t', enviar as never);
    expect(detallesDe(r1).estado_run).toBe('sin-enviar');
    falso.setEntrega('hecho');
    const r2 = await tool.execute('t', enviar as never);
    expect(detallesDe(r2).estado_run).toBe('needs');
    expect(falso.llamadas).toHaveLength(2);
  });

  it('cancelar en la cuenta atrás no gasta la clave', async () => {
    const { puente, llamadas } = puenteFalso();
    const tool = createMovilControlTool(() => puente, {
      guardia: new GuardiaRunMovil(),
      cuentaAtrasMs: 50,
    });
    const ctl = new AbortController();
    const promesa = tool.execute('t', enviar as never, ctl.signal);
    ctl.abort();
    expect(textoDe(await promesa)).toContain('Cancelado');
    const r = await tool.execute('t', enviar as never);
    expect(detallesDe(r).estado_run).toBe('needs');
    expect(llamadas).toHaveLength(1);
  });
});

describe('corrección del usuario revoca el run', () => {
  it('el run_id viejo no sigue; la clave final no se borra al corregir', async () => {
    const { puente, llamadas } = puenteFalso();
    const guardia = new GuardiaRunMovil();
    const tool = createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
    const enviar = {
      plataforma: 'iphone',
      action: 'tocar',
      x: 100,
      y: 200,
      etiqueta: 'Enviar',
      finalidad: 'enviar',
      objetivo: 'mandar el mensaje a Ana',
      run_id: 'run-viejo',
    };
    await tool.execute('t', enviar as never);
    // Nico corrige: parar y mirar revoca el run en needs.
    await tool.execute('t', {
      plataforma: 'iphone',
      action: 'leer',
      correccion: true,
    } as never);
    expect(guardia.estado('iphone').needs).toHaveLength(0);
    const viejo = await tool.execute('t', {
      plataforma: 'iphone',
      action: 'tocar',
      x: 1,
      y: 2,
      etiqueta: 'Aceptar',
      run_id: 'run-viejo',
    } as never);
    expect(detallesDe(viejo).estado_run).toBe('revocado');
    // Corregir no abre la puerta al doble envío de lo ya hecho.
    const repetido = await tool.execute('t', { ...enviar, run_id: undefined } as never);
    expect(detallesDe(repetido).duplicada).toBe(true);
    // Rumbo nuevo, run nuevo: pasa.
    const nuevo = await tool.execute('t', {
      plataforma: 'iphone',
      action: 'tocar',
      x: 1,
      y: 2,
      etiqueta: 'Aceptar',
      objetivo: 'rumbo corregido',
      correccion: true,
    } as never);
    expect(detallesDe(nuevo).estado_run).toBe('hecho');
    expect(llamadas.filter((l) => l.accion === 'tocar')).toHaveLength(2);
  });

  it('la clave final caduca con el TTL de la guardia', () => {
    let ahora = 1_000;
    const guardia = new GuardiaRunMovil({ ahora: () => ahora, ttlClaveMs: 60_000 });
    const desc = {
      recurso: 'iphone',
      accion: 'tocar',
      etiqueta: 'Aceptar',
      finalidad: 'pagar' as const,
      objetivo: 'pagar la compra',
    };
    const intento = guardia.intentar(desc);
    expect(intento.tipo).toBe('ok');
    if (intento.tipo === 'ok') guardia.completar(intento.run.runId, 'hecho');
    expect(guardia.consultarDuplicada(desc)).not.toBeNull();
    ahora += 61_000;
    expect(guardia.consultarDuplicada(desc)).toBeNull();
  });
});

describe('aislamiento de verificaciones y correcciones', () => {
  const final = {
    plataforma: 'iphone',
    action: 'tocar',
    x: 5,
    y: 5,
    etiqueta: 'Enviar',
    finalidad: 'enviar',
  } as const;
  it('una lectura ambigua, un estado o una captura fallida no cierran verificaciones', async () => {
    const f = puenteFalso();
    const guardia = new GuardiaRunMovil();
    const tool = createMovilControlTool(() => f.puente, { guardia, cuentaAtrasMs: 0 });
    for (const id of ['a', 'b']) await tool.execute(id, { ...final, objetivo: id, run_id: id });
    const leer = { plataforma: 'iphone', action: 'leer', verificacion: 'cambio' } as const;
    await tool.execute('1', leer);
    await tool.execute('2', { ...leer, action: 'estado', run_id: 'a' });
    f.setEntrega('desconocido');
    await tool.execute('3', { ...leer, action: 'pantalla', run_id: 'a' });
    expect(guardia.estado('iphone').needs).toHaveLength(2);
    await tool.execute('4', { ...leer, run_id: 'a' });
    expect(guardia.estado('iphone').needs.map((r) => r.runId)).toEqual(['b']);
  });
  it('una corrección durante la cuenta atrás impide el toque incluso sin run_id', async () => {
    const f = puenteFalso();
    const guardia = new GuardiaRunMovil();
    const tool = createMovilControlTool(() => f.puente, { guardia, cuentaAtrasMs: 15 });
    const pending = tool.execute('1', final);
    guardia.revocarPorCorreccion('iphone');
    expect(detallesDe(await pending).entrega).toBe('no-enviado');
    expect(f.llamadas).toHaveLength(0);
  });
  it('un id compartido por dos dispositivos no sobrescribe el bloqueo original', () => {
    const g = new GuardiaRunMovil();
    const d = { recurso: 'android', accion: 'inicio', runId: 'igual' };
    expect(g.intentar(d).tipo).toBe('ok');
    expect(g.intentar({ ...d, recurso: 'iphone' }).tipo).not.toBe('ok');
    g.completar('igual', 'hecho');
    expect(g.estado('android').titular).toBeNull();
  });
});

it('el giro y el cambio de etiqueta no duplican un envío al mismo objetivo', async () => {
  const f = puenteFalso();
  const tool = createMovilControlTool(() => f.puente, {
    guardia: new GuardiaRunMovil(),
    cuentaAtrasMs: 0,
  });
  const args = {
    plataforma: 'iphone',
    action: 'tocar',
    x: 3,
    y: 9,
    objetivo: 'Enviar a Ana',
    finalidad: 'enviar',
  } as const;
  await tool.execute('a', args);
  const second = await tool.execute('b', { ...args, x: 9, y: 3, etiqueta: 'Send' });
  expect(detallesDe(second).duplicada).toBe(true);
  expect(f.llamadas).toHaveLength(1);
});
it('buscar acota la lectura y la vista protege también los controles que no se muestran', async () => {
  let content = 'Teléfono centro (2, 4)\nOtro';
  const calls: string[] = [];
  const fetcher: PuenteFetch = async (_url, init) => {
    calls.push(JSON.parse(init?.body ?? '{}').accion);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, texto: content }),
    };
  };
  const bridge = new PuenteMovil('http://127.0.0.1', 'test', fetcher);
  const tool = createMovilControlTool(() => bridge, { guardia: new GuardiaRunMovil() });
  const res = await tool.execute('a', {
    plataforma: 'android',
    action: 'leer',
    buscar: 'telefono',
  });
  expect(textoDe(res)).toContain('Teléfono');
  expect(textoDe(res)).not.toContain('Otro');
  content += ' diálogo';
  const m = await tool.execute('b', {
    plataforma: 'android',
    action: 'tocar',
    x: 2,
    y: 4,
    vista: String(detallesDe(res).vista),
  });
  expect(detallesDe(m).entrega).toBe('no-enviado');
  expect(calls).toEqual(['leer', 'leer']);
});
it('una lectura posterior fallida no convierte el gesto en fallo ni reintenta', async () => {
  const calls: string[] = [];
  const fetcher: PuenteFetch = async (_url, init) => {
    const action = JSON.parse(init?.body ?? '{}').accion;
    calls.push(action);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: action !== 'leer', texto: 'Resultado' }),
    };
  };
  const bridge = new PuenteMovil('http://127.0.0.1', 'test', fetcher);
  const tool = createMovilControlTool(() => bridge, { guardia: new GuardiaRunMovil() });
  const r = await tool.execute('a', { plataforma: 'android', action: 'inicio', look: true });
  expect(detallesDe(r)).toMatchObject({ entrega: 'hecho', lecturaFallida: true });
  expect(calls).toEqual(['inicio', 'leer']);
});

it('una operación lenta conserva la clave tras la entrega e ignora cierres duplicados', () => {
  let now = 0;
  const g = new GuardiaRunMovil({ ahora: () => now, ttlClaveMs: 1000 });
  const d = {
    recurso: 'android',
    accion: 'tocar',
    etiqueta: 'Enviar',
    objetivo: 'enviar nota',
    runId: 'lenta',
  };
  expect(g.intentar(d).tipo).toBe('ok');
  now = 5000;
  expect(g.completar('lenta', 'hecho')?.estado).toBe('needs');
  expect(g.completar('lenta', 'no-enviado')).toBeNull();
  expect(g.consultarDuplicada(d)?.estado).toBe('needs');
  now += 1001;
  expect(g.consultarDuplicada(d)).toBeNull();
});

it.each([-1, Infinity, NaN, 65536])('rechaza destino inválido %s antes de reservar', async (x2) => {
  const f = puenteFalso();
  const tool = createMovilControlTool(() => f.puente);
  const res = await tool.execute('m', {
    plataforma: 'android',
    action: 'deslizar',
    x: 10,
    y: 15,
    x2,
    y2: 100,
  });
  expect(detallesDe(res).entrega).toBe('no-enviado');
  expect(f.llamadas).toHaveLength(0);
});
