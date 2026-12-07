// A-11a: tarjeta «Programado» del panel (solo lectura): recordatorios, vigilancias,
// disparadores y ojo en una sola vista, del dueño. Las rutinas siguen en su tarjeta.
import { describe, expect, it } from 'vitest';
import type { RoutineTrigger } from '../src/db.js';
import type { PageWatch } from '../src/watch/pages.js';
import { renderPage } from '../src/webui/page.js';
import { type PanelProgramadoInput, panelProgramado } from '../src/webui/programado.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';

const OWNER = 42;
const PRIV = 'telegram:dm:42#main';
const now = new Date('2026-10-30T10:00:00Z');
const en = (min: number) => new Date(now.getTime() + min * 60_000).toISOString();

const rutina = (o: {
  name: string;
  scope?: string;
  enabled?: boolean;
  prompt?: string | null;
  schedule?: string;
}) => ({
  scope: PRIV,
  kind: 'schedule',
  schedule: '0 8 * * *',
  enabled: true,
  prompt: null as string | null,
  ...o,
});
const pagina = (o: Partial<PageWatch> & { id: string }): PageWatch => ({
  scope: PRIV,
  url: 'https://tienda.example/a',
  label: '',
  lastValue: '',
  lastCheckedAt: 0,
  failures: 0,
  createdAt: 0,
  active: true,
  keyword: '',
  targetCents: null,
  dropPct: null,
  lastAlertAt: 0,
  lastAlertCents: null,
  mutedUntil: 0,
  ...o,
});
const disparador = (o: Partial<RoutineTrigger> & { id: string }): RoutineTrigger =>
  ({
    scope: PRIV,
    routine: 'resumen',
    event: 'correo',
    match: '',
    args: null,
    enabled: true,
    lastFiredAt: null,
    ...o,
  }) as RoutineTrigger;

const base = (o: Partial<PanelProgramadoInput> = {}): PanelProgramadoInput => ({
  routines: [],
  scheduled: [],
  pages: [],
  triggers: [],
  ojo: { attention: true, screen: false, downloads: false },
  ownerId: OWNER,
  now,
  ...o,
});

describe('panelProgramado', () => {
  it('lista TODOS los recordatorios del dueño (puntuales y repetidos) por próxima hora, pausados al final', () => {
    const r = panelProgramado(
      base({
        routines: [
          rutina({ name: 'recordatorio-1: tarde @2026-10-30 18:00', prompt: 'llamar al banco' }),
          rutina({
            name: 'recordatorio: pastilla',
            prompt: 'tomar la pastilla',
            schedule: '0 21 * * *',
          }),
          rutina({
            name: 'recordatorio-1: pausado @2026-10-31 09:00',
            prompt: 'pausado',
            enabled: false,
          }),
          rutina({
            name: 'recordatorio-1: ajeno @2026-10-30 12:00',
            prompt: 'no mío',
            scope: 'telegram:dm:7#main',
          }),
          rutina({ name: 'resumen', prompt: 'no es recordatorio' }),
        ],
        scheduled: [
          { scope: PRIV, name: 'recordatorio-1: tarde @2026-10-30 18:00', next: en(180) },
          { scope: PRIV, name: 'recordatorio: pastilla', next: en(60) },
        ],
      }),
    );
    expect(r.recordatorios.map((x) => x.nombre)).toEqual([
      'tomar la pastilla',
      'llamar al banco',
      'pausado',
    ]);
    expect(r.recordatorios[0]?.estado).toMatch(/en 1 h|en 60 min/);
    expect(r.recordatorios[0]?.repite).toBe(true);
    expect(r.recordatorios[1]?.repite).toBe(false);
    expect(r.recordatorios[2]?.estado).toBe('Pausado');
  });

  it('un recordatorio sin próxima vez viva se dice «Sin próxima ejecución»', () => {
    const r = panelProgramado(
      base({ routines: [rutina({ name: 'recordatorio: x', prompt: 'x' })] }),
    );
    expect(r.recordatorios[0]?.estado).toBe('Sin próxima ejecución');
  });

  it('orden: con próxima viva primero; sin próxima antes que pausados; una próxima ya pasada cuenta como sin próxima', () => {
    const r = panelProgramado(
      base({
        routines: [
          rutina({ name: 'recordatorio: a', prompt: 'a pausado', enabled: false }),
          rutina({ name: 'recordatorio: z', prompt: 'z sin proxima' }),
          rutina({ name: 'recordatorio: p', prompt: 'p pasada' }),
          rutina({ name: 'recordatorio: v', prompt: 'v viva' }),
        ],
        scheduled: [
          { scope: PRIV, name: 'recordatorio: p', next: en(-10) },
          { scope: PRIV, name: 'recordatorio: v', next: en(60) },
        ],
      }),
    );
    expect(r.recordatorios.map((x) => [x.nombre, x.estado])).toEqual([
      ['v viva', expect.stringMatching(/en 1 h|en 60 min/)],
      ['p pasada', 'Sin próxima ejecución'],
      ['z sin proxima', 'Sin próxima ejecución'],
      ['a pausado', 'Pausado'],
    ]);
  });

  it('una próxima exactamente ahora todavía cuenta como viva; una rutina de procedimiento no es recordatorio', () => {
    const r = panelProgramado(
      base({
        routines: [
          rutina({ name: 'recordatorio: ya', prompt: 'ya' }),
          { ...rutina({ name: 'recordatorio: proc', prompt: 'proc' }), kind: 'procedure' },
        ],
        scheduled: [{ scope: PRIV, name: 'recordatorio: ya', next: now.toISOString() }],
      }),
    );
    expect(r.recordatorios).toHaveLength(1);
    expect(r.recordatorios[0]?.estado).toMatch(/^.+ \(en menos de 1 min\)$/);
  });

  it('vigilancias: las activas van antes que las pausadas aunque su nombre sea posterior', () => {
    const r = panelProgramado(
      base({
        pages: [
          pagina({ id: '1', label: 'A pausada', active: false }),
          pagina({ id: '2', label: 'B activa' }),
          pagina({ id: '3', label: 'C pausada', active: false }),
          pagina({ id: '4', label: 'Z activa' }),
        ],
      }),
    );
    expect(r.vigilancias.map((x) => x.nombre)).toEqual([
      'B activa',
      'Z activa',
      'A pausada',
      'C pausada',
    ]);
  });

  it('páginas y precios vigilados: etiqueta, objetivo, pausa y fallos', () => {
    const r = panelProgramado(
      base({
        pages: [
          pagina({ id: 'p1', label: 'Zapatillas', targetCents: 4990 }),
          pagina({ id: 'p2', url: 'https://web.example/x', keyword: 'oferta', active: false }),
          pagina({ id: 'p3', scope: 'telegram:group:9#main' }),
        ],
      }),
    );
    expect(r.vigilancias.map((x) => x.nombre)).toEqual(['Zapatillas', 'https://web.example/x']);
    expect(r.vigilancias[0]?.detalle).toBe('objetivo ≤ 49,90 €');
    expect(r.vigilancias[0]?.tipo).toBe('precio');
    expect(r.vigilancias[1]?.estado).toBe('Pausada');
    expect(r.vigilancias[1]?.tipo).toBe('pagina');
  });

  it('disparadores del dueño con su evento y filtro; los de otro chat no salen', () => {
    const r = panelProgramado(
      base({
        triggers: [
          disparador({ id: 't1', event: 'correo', match: 'factura' }),
          disparador({ id: 't2', scope: 'telegram:dm:7#main' }),
          disparador({ id: 't3', event: 'archivo', enabled: false, routine: 'ordenar' }),
        ],
      }),
    );
    expect(r.disparadores).toHaveLength(2);
    expect(r.disparadores[0]).toMatchObject({
      nombre: 'resumen',
      detalle: 'correo: si contiene «factura»',
    });
    expect(r.disparadores[1]).toMatchObject({
      nombre: 'ordenar',
      estado: 'Pausado',
      detalle: 'archivo',
    });
  });

  it('el ojo: general encendido, pantalla y descargas apagadas', () => {
    const r = panelProgramado(base());
    expect(r.ojo.map((x) => [x.nombre, x.estado])).toEqual([
      ['Atención general', 'Activo'],
      ['Pantalla', 'Pausado'],
      ['Descargas', 'Pausado'],
    ]);
  });

  it('sin dueño configurado solo enseña lo local o global', () => {
    const r = panelProgramado(
      base({
        ownerId: undefined,
        routines: [
          rutina({ name: 'recordatorio: x', prompt: 'x' }),
          rutina({ name: 'recordatorio: l', prompt: 'local', scope: 'local' }),
        ],
        pages: [
          pagina({ id: 'a', scope: '', label: 'global' }),
          pagina({ id: 'b', label: 'privada' }),
        ],
      }),
    );
    expect(r.recordatorios.map((x) => x.nombre)).toEqual(['local']);
    expect(r.vigilancias.map((x) => x.nombre)).toEqual(['global']);
  });

  it('tope de 50 filas por grupo', () => {
    const muchas = Array.from({ length: 60 }, (_, i) => pagina({ id: `p${i}`, label: `w${i}` }));
    expect(panelProgramado(base({ pages: muchas })).vigilancias).toHaveLength(50);
  });

  it('tope de 50 recordatorios', () => {
    const muchos = Array.from({ length: 60 }, (_, i) =>
      rutina({ name: `recordatorio: r${String(i).padStart(2, '0')}`, prompt: `r${i}` }),
    );
    expect(panelProgramado(base({ routines: muchos })).recordatorios).toHaveLength(50);
  });

  it('solo lectura: no hay función de cambio en el resultado', () => {
    const r = panelProgramado(
      base({ routines: [rutina({ name: 'recordatorio: x', prompt: 'x' })] }),
    );
    expect(JSON.stringify(r)).not.toMatch(/function|pausar|borrar/);
  });
});

describe('GET /api/programado y la tarjeta', () => {
  const baseDeps: WebUiDeps = {
    token: 'test-only',
    status: () => ({}),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({}),
  };
  const headers = { Authorization: 'Bearer test-only' };

  it('503 sin dependencia o antes de arrancar, luego los datos; pide token', async () => {
    let datos: unknown = null;
    const sin = await startWebUi(baseDeps);
    try {
      expect((await fetch(`${sin.url}/api/programado`, { headers })).status).toBe(503);
    } finally {
      await sin.close();
    }
    const ui = await startWebUi({ ...baseDeps, programado: () => datos });
    try {
      expect((await fetch(`${ui.url}/api/programado`)).status).toBe(401);
      const early = await fetch(`${ui.url}/api/programado`, { headers });
      expect(early.status).toBe(503);
      expect(await early.json()).toEqual({ error: 'Lo programado aún no está disponible' });
      datos = { recordatorios: [] };
      const ok = await fetch(`${ui.url}/api/programado`, { headers });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ recordatorios: [] });
    } finally {
      await ui.close();
    }
  });

  it('no admite POST (solo lectura)', async () => {
    const ui = await startWebUi({ ...baseDeps, programado: () => ({}) });
    try {
      const r = await fetch(`${ui.url}/api/programado`, { method: 'POST', headers, body: '{}' });
      expect([404, 405]).toContain(r.status);
    } finally {
      await ui.close();
    }
  });

  it('la página tiene la tarjeta Programado y la carga al refrescar', () => {
    const html = renderPage();
    expect(html).toContain('id="panel-programado"');
    expect(html).toContain('data-refrescar="programado"');
    expect(html).toContain("pedir('/api/programado')");
    expect(html).toMatch(/programado: cargarProgramado/);
  });
});

type Nodo = { texto: string; hijos: Nodo[]; appendChild(n: Nodo): void };
const nodoFalso = (_t: string, _c: string | null, texto?: string): Nodo => {
  const n: Nodo = {
    texto: texto ?? '',
    hijos: [],
    appendChild(h) {
      n.hijos.push(h);
    },
  };
  return n;
};
const textosDe = (n: Nodo): string[] => [n.texto, ...n.hijos.flatMap(textosDe)];

describe('tarjeta Programado en el navegador', () => {
  function montar(respuesta: () => Promise<unknown>) {
    const html = renderPage();
    const inicio = html.indexOf('async function cargarProgramado(');
    expect(inicio).toBeGreaterThan(-1);
    const fuente = `${html.slice(inicio, html.indexOf('\n      }\n', inicio) + 8)}\nreturn cargarProgramado;`;
    let hijos: Nodo[] = [];
    const llamadas = { carga: 0, error: 0 };
    const contenedor = {
      replaceChildren: (...n: Nodo[]) => {
        hijos = n;
      },
      appendChild: (n: Nodo) => hijos.push(n),
    };
    const cargar = new Function(
      'document',
      'pedir',
      'nodo',
      'insignia',
      'pintarCarga',
      'finCarga',
      'pintarError',
      fuente,
    )(
      { getElementById: () => contenedor },
      respuesta,
      nodoFalso,
      (_c: string, t: string) => nodoFalso('span', null, t),
      () => {
        llamadas.carga += 1;
      },
      () => {},
      () => {
        llamadas.error += 1;
      },
    ) as (silencio?: boolean) => Promise<boolean>;
    return { cargar, llamadas, textos: () => hijos.flatMap(textosDe) };
  }

  it('pinta los cuatro grupos, la marca «se repite» y la nota de solo lectura', async () => {
    const m = montar(async () => ({
      recordatorios: [
        { nombre: 'tomar la pastilla', estado: 'en 1 h', detalle: null, repite: true },
      ],
      vigilancias: [
        { nombre: 'Zapatillas', estado: 'Activa', detalle: 'objetivo ≤ 49,90 €', tipo: 'precio' },
      ],
      disparadores: [],
      ojo: [{ nombre: 'Atención general', estado: 'Activo', detalle: null }],
    }));
    expect(await m.cargar()).toBe(true);
    const t = m.textos();
    expect(t).toContain('Recordatorios');
    expect(t).toContain('tomar la pastilla · en 1 h');
    expect(t).toContain('se repite');
    expect(t).toContain('Zapatillas · Activa');
    expect(t).toContain('objetivo ≤ 49,90 €');
    expect(t).toContain('No hay disparadores.');
    expect(t).toContain('Atención general · Activo');
    expect(t.join(' ')).toMatch(/Solo lectura/);
  });

  it('si falla, error con Reintentar; en silencio no toca nada', async () => {
    const falla = async (): Promise<unknown> => {
      throw new Error('caído');
    };
    const a = montar(falla);
    expect(await a.cargar()).toBe(false);
    expect(a.llamadas).toEqual({ carga: 1, error: 1 });
    const b = montar(falla);
    expect(await b.cargar(true)).toBe(false);
    expect(b.llamadas).toEqual({ carga: 0, error: 0 });
  });
});
