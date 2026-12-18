import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendCallAudit } from '../src/audit/calls.js';
import type { ActionEntry } from '../src/audit/log.js';
import { EVENTOS_PANEL, panelActividad } from '../src/webui/actividad.js';
import { renderPage } from '../src/webui/page.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';

function ledger(): string {
  const f = join(mkdtempSync(join(tmpdir(), 'pa-actividad-')), 'calls.jsonl');
  const base = { argsHash: 'h'.repeat(64) };
  appendCallAudit({ callId: 'secreto-1', tool: 'read', verdict: 'allow', ...base }, f);
  appendCallAudit(
    { callId: 'c2', tool: 'read', verdict: 'allow', isError: false, ms: 12, ...base },
    f,
  );
  appendCallAudit(
    { callId: 'c3', tool: 'shell', verdict: 'deny', reason: 'comando peligroso', ...base },
    f,
  );
  appendCallAudit(
    { callId: 'c4', tool: 'write', verdict: 'allow', isError: true, ms: 3, ...base },
    f,
  );
  return f;
}

describe('panel: actividad del agente (solo lectura)', () => {
  it('registro inexistente: vacío y ok, no un error', () => {
    const r = panelActividad(join(tmpdir(), 'no-existe-actividad.jsonl'));
    expect(r).toMatchObject({ ok: true, total: 0, coinciden: 0, llamadas: [] });
  });

  it('lista de más reciente a más antigua, con veredicto, motivo y fallo', () => {
    const r = panelActividad(ledger());
    if (!r.ok) throw new Error('debía ser ok');
    expect(r.llamadas.map((l) => l.herramienta)).toEqual(['write', 'shell', 'read', 'read']);
    expect(r.llamadas[0]).toMatchObject({ veredicto: 'permitida', fallo: true, ms: 3 });
    expect(r.llamadas[1]).toMatchObject({ veredicto: 'denegada', motivo: 'comando peligroso' });
    expect(r).toMatchObject({ total: 4, denegadas: 1, fallos: 1, coinciden: 4 });
    expect(r.herramientas[0]).toEqual({ nombre: 'read', n: 2 });
  });

  it('no enseña ni el hash de argumentos ni el id de la llamada', () => {
    const txt = JSON.stringify(panelActividad(ledger()));
    expect(txt).not.toMatch(/secreto-1|argsHash|hhhhhhhh|callId|"h"|"prev"/);
  });

  it('filtra por veredicto y por herramienta', () => {
    const f = ledger();
    const d = panelActividad(f, { verdict: 'deny' });
    if (!d.ok) throw new Error('ok');
    expect(d.llamadas).toHaveLength(1);
    expect(d.coinciden).toBe(1);
    const t = panelActividad(f, { tool: 'read' });
    if (!t.ok) throw new Error('ok');
    expect(t.llamadas.map((l) => l.herramienta)).toEqual(['read', 'read']);
  });

  it('el límite recorta a las más recientes y dice cuántas coinciden', () => {
    const r = panelActividad(ledger(), { limit: 2 });
    if (!r.ok) throw new Error('ok');
    expect(r.llamadas.map((l) => l.herramienta)).toEqual(['write', 'shell']);
    expect(r.coinciden).toBe(4);
    const raro = panelActividad(ledger(), { limit: 0 });
    if (!raro.ok) throw new Error('ok');
    expect(raro.llamadas.length).toBeGreaterThan(0);
    const enorme = panelActividad(ledger(), { limit: 99999 });
    if (!enorme.ok) throw new Error('ok');
    expect(enorme.limite).toBe(200);
  });

  it('últimas 24 h: lo anterior no cuenta', () => {
    const f = ledger();
    const dentro = panelActividad(f, { now: Date.now() });
    const fuera = panelActividad(f, { now: Date.now() + 2 * 24 * 3600 * 1000 });
    if (!dentro.ok || !fuera.ok) throw new Error('ok');
    expect(dentro.ultimas24h).toEqual({ total: 4, denegadas: 1, fallos: 1 });
    expect(fuera.ultimas24h).toEqual({ total: 0, denegadas: 0, fallos: 0 });
    expect(fuera.total).toBe(4);
  });

  it('una cadena rota no se enseña como cierta: dice en qué línea', () => {
    const f = ledger();
    const lineas = readFileSync(f, 'utf8').split('\n');
    lineas[1] = (lineas[1] ?? '').replace('"read"', '"shell"');
    writeFileSync(f, lineas.join('\n'));
    const r = panelActividad(f);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/línea 2/);
  });

  it('GET /api/actividad: token, 503 sin lector, filtros validados, solo GET', async () => {
    const base: WebUiDeps = {
      token: 'test-only',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
    };
    const headers = { Authorization: 'Bearer test-only' };
    const sin = await startWebUi(base);
    try {
      expect((await fetch(`${sin.url}/api/actividad`, { headers })).status).toBe(503);
    } finally {
      await sin.close();
    }
    const f = ledger();
    const vistos: unknown[] = [];
    const ui = await startWebUi({
      ...base,
      actividad: (q) => {
        vistos.push(q);
        return panelActividad(f, q);
      },
    });
    try {
      expect((await fetch(`${ui.url}/api/actividad`)).status).toBe(401);
      const ok = await fetch(`${ui.url}/api/actividad?verdict=deny&tool=shell&limit=5`, {
        headers,
      });
      expect(ok.status).toBe(200);
      expect(vistos[0]).toEqual({ verdict: 'deny', tool: 'shell', limit: 5 });
      expect(((await ok.json()) as { llamadas: unknown[] }).llamadas).toHaveLength(1);
      expect((await fetch(`${ui.url}/api/actividad?verdict=todo`, { headers })).status).toBe(400);
      expect((await fetch(`${ui.url}/api/actividad?tool=a%20b`, { headers })).status).toBe(400);
      expect((await fetch(`${ui.url}/api/actividad?limit=-1`, { headers })).status).toBe(400);
      expect(vistos).toHaveLength(1);
      const post = await fetch(`${ui.url}/api/actividad`, { method: 'POST', headers, body: '{}' });
      expect(post.status).not.toBe(200);
    } finally {
      await ui.close();
    }
  });

  it('la tarjeta es solo lectura y está cableada', () => {
    const html = renderPage();
    const i = html.indexOf('id="titulo-actividad"');
    expect(i).toBeGreaterThan(-1);
    const tarjeta = html.slice(i, html.indexOf('</article>', i));
    expect(tarjeta.match(/<button/g)).toHaveLength(1);
    expect(tarjeta).toContain('data-refrescar="actividad"');
    expect(html).toContain("pedir('/api/actividad'");
    expect(html).toContain('actividad: cargarActividad');
    expect(html).toContain('cargarActividad(),');
    expect(html).toContain("getElementById('filtro-actividad').addEventListener('change'");
    expect(html).not.toMatch(/enviar\('\/api\/actividad/);
  });

  it('el script del panel sigue siendo JavaScript válido', () => {
    const html = renderPage();
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(m).not.toBeNull();
    expect(() => new Function(m?.[1] ?? '')).not.toThrow();
  });

  it('cargarActividad pinta frenadas y fallos, y avisa si el registro no es fiable', async () => {
    const html = renderPage();
    const ini = html.indexOf('async function cargarActividad(');
    const fin = html.indexOf('\n      }\n', ini);
    const fuente = html.slice(ini, fin + 8);
    type N = { clase?: string; texto: string; hijos: N[]; appendChild(n: N): void };
    const nodo = (_t?: string, clase?: string, texto?: string): N => {
      const n: N = {
        ...(clase ? { clase } : {}),
        texto: texto ?? '',
        hijos: [],
        appendChild(h: N) {
          n.hijos.push(h);
        },
      };
      return n;
    };
    const caja = Object.assign(nodo(), {
      replaceChildren() {
        caja.hijos = [];
      },
    });
    const run = async (datos: unknown, filtro: string) => {
      caja.hijos = [];
      const llamadas: string[] = [];
      const doc = {
        getElementById: (id: string) => (id === 'panel-actividad' ? caja : { value: filtro }),
      };
      const dentro = new Function(
        'document',
        'nodo',
        'insignia',
        'pedir',
        'pintarCarga',
        'finCarga',
        'pintarError',
        `var consultaActividad = 0;\n${fuente}\nreturn cargarActividad;`,
      )(
        doc,
        nodo,
        (c: string, t: string) => nodo('span', c, t),
        async (ruta: string) => {
          llamadas.push(ruta);
          return datos;
        },
        () => {},
        () => {},
        (_c: unknown, e: Error) => {
          caja.hijos.push(nodo('p', 'error', e.message));
        },
      ) as () => Promise<boolean>;
      await dentro();
      return {
        llamadas,
        texto: JSON.stringify(caja.hijos, (k, v) => (k === 'appendChild' ? undefined : v)),
      };
    };
    const buena = {
      ok: true,
      total: 3,
      permitidas: 2,
      denegadas: 1,
      fallos: 1,
      ultimas24h: { total: 3, denegadas: 1, fallos: 1 },
      herramientas: [],
      coinciden: 3,
      limite: 50,
      llamadas: [
        { ts: '2026-12-06T10:00:00Z', herramienta: 'shell', veredicto: 'denegada', motivo: 'no' },
        { ts: '2026-12-06T09:00:00Z', herramienta: 'write', veredicto: 'permitida', fallo: true },
        { ts: '2026-12-06T08:00:00Z', herramienta: 'read', veredicto: 'permitida' },
      ],
    };
    const a = await run(buena, 'deny');
    expect(a.llamadas).toEqual(['/api/actividad?verdict=deny']);
    expect(a.texto).toContain('frenada');
    expect(a.texto).toContain('falló');
    expect(a.texto).toContain('hecha');
    expect((await run(buena, '')).llamadas).toEqual(['/api/actividad']);
    const rota = await run({ ok: false, error: 'cadena rota en la línea 2' }, '');
    expect(rota.texto).toContain('no es fiable');
    expect(rota.texto).toContain('línea 2');
  });

  it('cli.ts guarda cada disparo en el registro de acciones (guard textual, declarado: cli.ts no se arranca en tests)', () => {
    const cli = readFileSync(join(import.meta.dirname, '..', 'src/cli.ts'), 'utf8');
    expect(cli).toContain('if (accion) actions.record(accion);');
  });

  it('cli.ts conecta el lector al panel', () => {
    // El panel real no se arranca sin Telegram: se comprueba el cableado en el fuente.
    const cli = readFileSync(join(import.meta.dirname, '..', 'src/cli.ts'), 'utf8');
    expect(cli).toMatch(
      /actividad: \(q\) =>\s+panelActividadAsync\(undefined, \{ \.\.\.q, acciones: actions\.recent\(2000\) \}\)/,
    );
  });
});

describe('panel: eventos automáticos en Actividad (A-18)', () => {
  const acc = (action: string, over: Partial<ActionEntry> = {}): ActionEntry => ({
    ts: '2026-12-07T10:00:00.000Z',
    actor: 'asistenta',
    action,
    result: 'ok',
    ...over,
  });
  const eventos = (a: ActionEntry[]) => {
    const r = panelActividad(join(tmpdir(), 'no-existe-ev.jsonl'), { acciones: a });
    if (!r.ok) throw new Error('ok');
    return r.eventos;
  };

  it('sin registro de acciones: lista vacía', () => {
    expect(eventos([])).toEqual([]);
    const r = panelActividad(join(tmpdir(), 'no-existe-ev.jsonl'));
    if (!r.ok) throw new Error('ok');
    expect(r.eventos).toEqual([]);
  });

  it('saca recordatorios, rutinas, vigilancias y correo ignorado, con su texto en español', () => {
    const r = eventos([
      acc('recordatorio_enviado', { target: 'regar' }),
      acc('rutina_ejecutada', { target: 'informe' }),
      acc('vigila_cambio', { target: 'web' }),
      acc('correo.ignorado'),
    ]);
    expect(r.map((e) => e.evento).reverse()).toEqual([
      'Recordatorio enviado',
      'Rutina ejecutada',
      'Cambio en lo vigilado',
      'Correo ignorado',
    ]);
    expect(r.find((e) => e.evento === 'Correo ignorado')).toEqual({
      ts: '2026-12-07T10:00:00.000Z',
      evento: 'Correo ignorado',
      resultado: 'ok',
    });
    expect(r[3]).toMatchObject({ sobre: 'regar', resultado: 'ok' });
  });

  it('no repite las llamadas a herramientas ni enseña acciones desconocidas ni «prototype»', () => {
    const r = eventos([
      acc('shell'),
      acc('read'),
      acc('toString'),
      acc('constructor'),
      acc('descarga', { target: 'host' }),
      acc('objetivo-tick', { target: 'hilo-de-grupo' }),
      acc('recordatorio_enviado'),
    ]);
    expect(r).toHaveLength(1);
  });

  it('lista cerrada: exactamente estas 4 acciones', () => {
    expect(Object.keys(EVENTOS_PANEL)).toEqual([
      'recordatorio_enviado',
      'rutina_ejecutada',
      'vigila_cambio',
      'correo.ignorado',
    ]);
  });

  it('más recientes primero, tope de 30 y fallo visible', () => {
    const muchas = Array.from({ length: 40 }, (_, i) =>
      acc('recordatorio_enviado', {
        target: `r${i}`,
        ...(i === 39 ? { result: 'error' as const } : {}),
      }),
    );
    const r = eventos(muchas);
    expect(r).toHaveLength(30);
    expect(r[0]).toMatchObject({ sobre: 'r39', resultado: 'error' });
    expect(r[29]?.sobre).toBe('r10');
  });

  it('recorta el objeto a 120 caracteres y no saca el actor ni el detalle', () => {
    const r = eventos([
      acc('vigila_cambio', {
        target: 'x'.repeat(300),
        detail: 'secreto-detalle',
        actor: 'quien-sea',
      }),
    ]);
    expect(r[0]?.sobre).toHaveLength(120);
    expect(JSON.stringify(r)).not.toMatch(/secreto-detalle|quien-sea|actor|detail/);
  });

  it('un disparo real deja su línea: recordatorio con su texto, rutina fallida como error, sin la salida', async () => {
    const { accionDeDisparo, createRoutineFire } = await import('../src/daemon/routine-fire.js');
    const hechos: Array<Parameters<typeof accionDeDisparo>[0]> = [];
    const base = {
      store: {} as never,
      tickGoal: async () => {},
      runTask: async () => 'SALIDA-PRIVADA',
      send: async () => ({}),
      delivery: { get: () => ({ target: 'chat', soloSiCambia: false }), commit: () => {} } as never,
      outputDir: '/nonexistent/salidas',
      sync: () => {},
      droppedRemindersPath: '/nonexistent/dropped.jsonl',
      onDone: (d: (typeof hechos)[number]) => {
        hechos.push(d);
      },
    };
    const rut = {
      id: 'r1',
      scope: 'telegram:dm:42',
      kind: 'schedule',
      params: null,
      steps: null,
      schedule: '0 9 * * *',
      enabled: true,
      createdAt: '2026-10-30T08:00:00.000Z',
      updatedAt: '2026-10-30T08:00:00.000Z',
      lastRunAt: null,
    };
    const fire = createRoutineFire(base);
    const recordatorio = {
      ...rut,
      name: 'recordatorio: regar',
      prompt: 'regar las plantas',
    } as never;
    await fire('regar las plantas', { scope: rut.scope, routine: recordatorio });
    const informe = { ...rut, name: 'informe', prompt: 'resume' } as never;
    await fire('resume', { scope: rut.scope, routine: informe });
    expect(hechos).toHaveLength(2);
    const lineas = hechos.map((h) => accionDeDisparo(h, 42));
    expect(lineas[0]).toEqual({
      actor: 'asistenta',
      action: 'recordatorio_enviado',
      target: 'regar las plantas',
      result: 'ok',
    });
    expect(lineas[1]).toMatchObject({
      action: 'rutina_ejecutada',
      target: 'informe',
      result: 'ok',
    });
    expect(JSON.stringify(lineas)).not.toContain('SALIDA-PRIVADA');
  });

  it('accionDeDisparo: fallo = error y el texto se corta a 80', () => {
    return import('../src/daemon/routine-fire.js').then(({ accionDeDisparo }) => {
      const l = accionDeDisparo({
        scope: 'local',
        name: 'n',
        reminder: false,
        text: 'y'.repeat(200),
        ok: false,
        salida: 'x',
      });
      if (!l) throw new Error('local debía grabarse');
      expect(l.result).toBe('error');
      expect(l.target).toHaveLength(80);
    });
  });

  it('ámbito: grupo y privado ajeno NO dejan línea; privado del dueño (con hilo) y local/global SÍ', async () => {
    const { accionDeDisparo } = await import('../src/daemon/routine-fire.js');
    const d = (scope: string) => ({
      scope,
      name: 'recordatorio: x',
      reminder: true,
      text: 'texto-privado',
      ok: true,
      salida: '',
    });
    expect(accionDeDisparo(d('telegram:group:-100123'), 42)).toBeNull();
    expect(accionDeDisparo(d('telegram:dm:99'), 42)).toBeNull();
    expect(accionDeDisparo(d('telegram:dm:420'), 42)).toBeNull();
    expect(accionDeDisparo(d('telegram:dm:42'), 42)?.target).toBe('texto-privado');
    expect(accionDeDisparo(d('telegram:dm:42#viaje'), 42)?.target).toBe('texto-privado');
    expect(accionDeDisparo(d('local'), 42)).not.toBeNull();
    expect(accionDeDisparo(d(''), 42)).not.toBeNull();
    // Sin dueño conocido: solo lo local (falla cerrado).
    expect(accionDeDisparo(d('telegram:dm:42'), undefined)).toBeNull();
    expect(accionDeDisparo(d('local'), undefined)).not.toBeNull();
  });

  it('cli.ts filtra por ámbito al grabar disparos y vigilancias (guard textual declarado)', () => {
    const cli = readFileSync(join(import.meta.dirname, '..', 'src/cli.ts'), 'utf8');
    const comandosVigilaSrc = readFileSync(
      join(import.meta.dirname, '..', 'src', 'daemon', 'comandos-vigila.ts'),
      'utf8',
    );
    expect(cli).toContain('accionDeDisparo(d, getOwnerIdActividad())');
    // Declarada antes del disparo (sin TDZ) y asignada justo tras resolver el dueño.
    const decl = cli.indexOf('getOwnerIdActividad,');
    const uso = cli.indexOf('accionDeDisparo(d, getOwnerIdActividad())');
    const asig = cli.indexOf('setOwnerIdActividad(vigilanteOwnerId ?? undefined);');
    expect(decl).toBeGreaterThan(0);
    expect(decl).toBeLessThan(uso);
    expect(asig).toBeGreaterThan(uso);
    expect(cli).not.toMatch(/const accion = accionDeDisparo\(d, vigilanteOwnerId/);
    expect(comandosVigilaSrc).toContain(
      'panelScopeVisible(w.scope, vigilanteOwnerId ?? undefined)',
    );
  });

  it('el panel pinta los eventos (y no con el filtro «solo lo frenado»)', async () => {
    const html = renderPage();
    const ini = html.indexOf('async function cargarActividad(');
    const fin = html.indexOf('\n      }\n', ini);
    const fuente = html.slice(ini, fin + 8);
    type N = { clase?: string; texto: string; hijos: N[]; appendChild(n: N): void };
    const nodo = (_t?: string, clase?: string, texto?: string): N => {
      const n: N = {
        ...(clase ? { clase } : {}),
        texto: texto ?? '',
        hijos: [],
        appendChild(h: N) {
          n.hijos.push(h);
        },
      };
      return n;
    };
    const caja = Object.assign(nodo(), {
      replaceChildren() {
        caja.hijos = [];
      },
    });
    const run = async (filtro: string) => {
      caja.hijos = [];
      const doc = {
        getElementById: (id: string) => (id === 'panel-actividad' ? caja : { value: filtro }),
      };
      const f = new Function(
        'document',
        'nodo',
        'insignia',
        'pedir',
        'pintarCarga',
        'finCarga',
        'pintarError',
        `var consultaActividad = 0;\n${fuente}\nreturn cargarActividad;`,
      )(
        doc,
        nodo,
        (c: string, t: string) => nodo('span', c, t),
        async () => ({
          ok: true,
          total: 1,
          permitidas: 1,
          denegadas: 0,
          fallos: 0,
          ultimas24h: { total: 1, denegadas: 0, fallos: 0 },
          herramientas: [],
          coinciden: 1,
          limite: 50,
          llamadas: [{ ts: '2026-12-06T08:00:00Z', herramienta: 'read', veredicto: 'permitida' }],
          eventos: [
            {
              ts: '2026-12-07T10:00:00Z',
              evento: 'Recordatorio enviado',
              sobre: 'regar',
              resultado: 'ok',
            },
            {
              ts: '2026-12-07T09:00:00Z',
              evento: 'Rutina ejecutada',
              sobre: 'informe',
              resultado: 'error',
            },
          ],
        }),
        () => {},
        () => {},
        () => {},
      ) as () => Promise<boolean>;
      await f();
      return JSON.stringify(caja.hijos, (k, v) => (k === 'appendChild' ? undefined : v));
    };
    const todo = await run('');
    expect(todo).toContain('Recordatorio enviado · regar');
    expect(todo).toContain('Rutina ejecutada · informe');
    expect(todo).toContain('hecho');
    expect(todo).toContain('falló');
    expect(todo).toContain('"clase":"mal","texto":"falló"');
    expect(todo).toContain('"clase":"ok","texto":"hecho"');
    expect(await run('deny')).not.toContain('Recordatorio enviado');
  });
});
