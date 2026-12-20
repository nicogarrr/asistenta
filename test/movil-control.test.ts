import { describe, expect, it } from 'vitest';
import { encodePng } from '../src/entregables/png.js';
import { type PuenteFetch, PuenteMovil, puenteActivo } from '../src/movil/puente.js';
import { Gate } from '../src/permissions.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

// Puente Stardive-Windows (iPhone iCTRL / Android ADB) con puente simulado.
// Sin teléfono real: no se afirma que funcione en un iPhone/Android.

function puenteFalso(opts: { rechaza?: boolean } = {}) {
  const llamadas: { headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const f: PuenteFetch = async (_url, init) => {
    llamadas.push({
      headers: init?.headers ?? {},
      body: JSON.parse(init?.body ?? '{}') as Record<string, unknown>,
    });
    if (opts.rechaza)
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const accion = (llamadas.at(-1)?.body.accion as string) ?? '';
    const cuerpo =
      accion === 'pantalla'
        ? {
            ok: true,
            entrega: 'hecho',
            texto: 'Pantalla.',
            imagen_png_base64: encodePng(1, 1, new Uint8Array([0x3e, 0x8d, 0xaf])).toString(
              'base64',
            ),
          }
        : accion === 'leer'
          ? { ok: true, entrega: 'hecho', texto: '«Enviar» centro (100, 200) [pulsable]' }
          : { ok: true, entrega: 'hecho', texto: 'Hecho.' };
    return { ok: true, status: 200, text: async () => JSON.stringify(cuerpo) };
  };
  return { puente: new PuenteMovil('http://127.0.0.1:8790', 'token-prueba', f), llamadas };
}

describe('puente móvil: doble llave', () => {
  it('solo con PA_MOVIL_PUENTE=1 exacto y token', () => {
    expect(puenteActivo({})).toBe(false);
    expect(puenteActivo({ PA_MOVIL_PUENTE: '1' })).toBe(false);
    expect(puenteActivo({ PA_MOVIL_PUENTE: 'true', PA_MOVIL_PUENTE_TOKEN: 'x' })).toBe(false);
    expect(puenteActivo({ PA_MOVIL_PUENTE: '1', PA_MOVIL_PUENTE_TOKEN: 'x' })).toBe(true);
  });
});

describe('diagnóstico del estado de Stardive', () => {
  const estado = { plataforma: 'iphone', action: 'estado' } as const;

  it('un puente configurado que no responde da una comprobación de Python, no un diagnóstico de instalación', async () => {
    expect(puenteActivo({ PA_MOVIL_PUENTE: '1', PA_MOVIL_PUENTE_TOKEN: 'ficticio' })).toBe(true);
    const { puente, llamadas } = puenteFalso({ rechaza: true });
    const r = await createMovilControlTool(() => puente).execute('estado', estado);
    const mensaje = (r.content[0] as { text: string }).text;
    expect(r.details).toMatchObject({ entrega: 'no-enviado' });
    expect(mensaje).toContain('no responde');
    expect(mensaje).toContain('python --version');
    expect(mensaje).toContain('3.10');
    expect(mensaje).not.toMatch(/falta Python|iPhone conectado/i);
    expect(llamadas.map((l) => l.body.accion)).toEqual(['estado']);
    expect(llamadas[0]?.headers['X-Stardive-Confirmado']).toBeUndefined();
  });

  it.each([
    [200, { ok: true, texto: 'iPhone ficticio conectado' }, 'hecho'],
    [401, { ok: false, texto: 'Autenticación rechazada' }, 'no-enviado'],
  ])(
    'cuando el puente responde HTTP %s, no recomienda comprobar Python',
    async (status, body, entrega) => {
      const puente = new PuenteMovil('http://127.0.0.1:8790', 'ficticio', async () => ({
        status,
        ok: status === 200,
        text: async () => JSON.stringify(body),
      }));
      const r = await createMovilControlTool(() => puente).execute('estado', estado);
      expect(r.details).toMatchObject({ entrega });
      const mensaje = (r.content[0] as { text: string }).text;
      expect(mensaje).toContain(body.texto);
      expect(mensaje).not.toContain('python --version');
    },
  );
});

describe('herramienta movil_control', () => {
  it('leer y pantalla; tocar manda confirmación al puente', async () => {
    const { puente, llamadas } = puenteFalso();
    const tool = createMovilControlTool(() => puente);
    const l = await tool.execute('t', { plataforma: 'android', action: 'leer' } as never);
    expect((l.content[0] as { text: string }).text).toContain('Enviar');
    expect(llamadas[0]?.headers['X-Stardive-Confirmado']).toBeUndefined();
    const p = await tool.execute('t', { plataforma: 'iphone', action: 'pantalla' } as never);
    expect(p.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    await tool.execute('t', {
      plataforma: 'iphone',
      action: 'tocar',
      x: 100,
      y: 200,
      etiqueta: 'Aceptar',
    } as never);
    expect(llamadas.at(-1)?.headers['X-Stardive-Confirmado']).toBe('1');
    expect(llamadas.at(-1)?.headers.Authorization).toBe('Bearer token-prueba');
  });

  it('puente caído: no-enviado y dice cómo arrancarlo', async () => {
    const tool = createMovilControlTool(() => puenteFalso({ rechaza: true }).puente);
    const r = await tool.execute('t', {
      plataforma: 'android',
      action: 'tocar',
      x: 1,
      y: 2,
    } as never);
    expect((r.content[0] as { text: string }).text).toMatch(/^No se ha hecho/);
    expect((r.content[0] as { text: string }).text).toContain('npm run movil');
  });

  it('valida antes de llamar; atras no existe en iPhone', async () => {
    const { puente, llamadas } = puenteFalso();
    const tool = createMovilControlTool(() => puente);
    await tool.execute('t', { plataforma: 'iphone', action: 'tocar' } as never);
    await tool.execute('t', { plataforma: 'iphone', action: 'atras' } as never);
    await tool.execute('t', { plataforma: 'android', action: 'escribir' } as never);
    expect(llamadas).toEqual([]);
  });

  it('cuenta atrás de riesgo: cancelar no toca nada (español e inglés)', async () => {
    const { puente, llamadas } = puenteFalso();
    const tool = createMovilControlTool(() => puente, { cuentaAtrasMs: 50 });
    const ctl = new AbortController();
    const promesa = tool.execute(
      't',
      { plataforma: 'iphone', action: 'tocar', x: 1, y: 2, etiqueta: 'Enviar' } as never,
      ctl.signal,
    );
    ctl.abort();
    const r = await promesa;
    expect((r.content[0] as { text: string }).text).toContain('Cancelado');
    expect(llamadas).toEqual([]);
    // Sin cancelar, pasado el plazo sí toca.
    await tool.execute('t', {
      plataforma: 'android',
      action: 'tocar',
      x: 1,
      y: 2,
      etiqueta: 'Pay now',
    } as never);
    expect(llamadas).toHaveLength(1);
  });
});

describe('Gate: el móvil pregunta cada vez, sin «Siempre»', () => {
  it('classifyEffect: mirar lee, mover es opaco (movil_control e iphone_*)', () => {
    const gate = new Gate();
    const c = (tool: string, action: string) =>
      gate.classifyEffect({ tool, args: { action }, actor: 'test' });
    for (const a of ['estado', 'pantalla', 'leer']) expect(c('movil_control', a), a).toBe('lee');
    for (const a of ['tocar', 'escribir', 'deslizar', 'abrir', 'inicio', 'atras'])
      expect(c('movil_control', a), a).toBeNull();
  });

  it.each(['always', 'session', 'fullControl', 'memo'])(
    '%s no cubre un toque en el móvil por el puente',
    async (mode) => {
      let asked = 0;
      const gate = new Gate({
        fullControl: mode === 'fullControl',
        approver: () => {
          asked += 1;
          return true;
        },
      });
      if (mode === 'always' || mode === 'session') gate.setScope('s', 'movil_control', mode);
      const call = {
        tool: 'movil_control',
        args: { plataforma: 'iphone', action: 'tocar', x: 1, y: 2 },
        actor: 'local',
      };
      expect((await gate.check('s', call)).verdict).toBe('allow');
      expect((await gate.check('s', call)).verdict).toBe('allow');
      expect(asked).toBe(2);
    },
  );
});

it.each(['iphone', 'android'])(
  '%s: un sí no autoriza el siguiente gesto aunque haya control total',
  async (plataforma) => {
    let consultas = 0;
    const llamada = {
      tool: 'movil_control',
      args: { plataforma, action: 'deslizar', x: 1, y: 10, x2: 1, y2: 2 },
      actor: 'local',
    };
    const gate = new Gate({ fullControl: true, approver: () => ++consultas === 1 });
    expect((await gate.check('s', llamada)).verdict).toBe('allow');
    expect((await gate.check('s', llamada)).verdict).toBe('deny');
    expect(consultas).toBe(2);
    const desatendido = new Gate({ fullControl: true });
    expect((await desatendido.check('s', llamada)).verdict).toBe('deny');
  },
);

it('turbo permite navegar con control total y mantiene las confirmaciones sensibles', async () => {
  const gate = new Gate({ fullControl: true, turboIphone: true });
  const check = async (args: Record<string, unknown>, g = gate) =>
    (await g.check('turbo', { tool: 'movil_control', actor: 'local',
      args: { plataforma: 'iphone', x: 100, y: 500, x2: 100, y2: 200, ...args } })).verdict;
  const scroll = { action: 'deslizar' };
  expect(await check(scroll)).toBe('allow');
  expect(await check(scroll)).toBe('allow');
  expect(await check({ action: 'tocar', etiqueta: 'Inicio' })).toBe('allow');
  expect(await check(scroll, new Gate({ turboIphone: true }))).toBe('deny');
  expect(await check({ ...scroll, plataforma: 'android' })).toBe('deny');
  expect(await check({ ...scroll, finalidad: 'borrar' })).toBe('deny');
  expect(await check({ action: 'tocar', etiqueta: 'Enviar' })).toBe('deny');
  expect(await check({ action: 'escribir', texto: 'hola' })).toBe('deny');
});
