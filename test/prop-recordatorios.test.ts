/**
 * Propiedad hecha a mano (semilla fija, sin dependencias) de los recordatorios puntuales:
 * secuencias al azar de crear / cancelar / listar / reiniciar contra un modelo simple.
 *
 *  - crear lo mismo (mismo texto y hora) dos veces no duplica;
 *  - cancelar con la hora quita exactamente ese; cancelar otra vez no hace nada ni rompe;
 *  - cancelar solo por texto quita solo si hay una coincidencia, y con varias no toca nada;
 *  - reiniciar (otra Store sobre el mismo fichero y otra herramienta) no pierde ni duplica;
 *  - lo que lista la herramienta es siempre lo que hay guardado.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../src/db.js';
import { createReminderTool } from '../src/tools/reminder.js';

const SEMILLA = 0x2e41d;
function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const elige = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;

const TEXTOS = ['pastilla', 'basura', 'llamar a mama'];
// Con minutos distintos de 00: un test solo con horas en punto no distingue 09:00 de 09:30.
const HORAS = ['09:00', '09:30', '10:15', '10:30', '11:45'];
const SCOPE = 'tg:1:2';

function mananaMadrid(): string {
  const d = new Date(Date.now() + 30 * 3_600_000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(d);
}

describe('propiedad: recordatorios puntuales contra un modelo', () => {
  const saved = { tz: process.env.TZ, pa: process.env.PA_TIMEZONE };
  let dir = '';
  let store: Store;
  beforeEach(() => {
    process.env.TZ = 'UTC';
    process.env.PA_TIMEZONE = 'Europe/Madrid';
    dir = mkdtempSync(join(tmpdir(), 'pa-prop-rec-'));
    store = new Store(join(dir, 'db.sqlite'));
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
    if (saved.tz === undefined) delete process.env.TZ;
    else process.env.TZ = saved.tz;
    if (saved.pa === undefined) delete process.env.PA_TIMEZONE;
    else process.env.PA_TIMEZONE = saved.pa;
  });

  let syncs = 0;
  const herramienta = (nextOf?: (r: unknown) => Date | null) =>
    createReminderTool({
      store,
      scopeOf: () => SCOPE,
      sync: () => {
        syncs++;
      },
      now: () => Date.now(),
      ...(nextOf ? { nextOf: nextOf as never } : {}),
    });
  const ejecuta = async (tool: ReturnType<typeof herramienta>, args: Record<string, unknown>) => {
    const res = await tool.execute('id', args as never);
    const f = res.content[0];
    return f && f.type === 'text' ? f.text : '';
  };
  /** Lo guardado, como «texto@hora». */
  const guardado = (): string[] =>
    store
      .listRoutines(SCOPE)
      .map((r) => {
        const m = /^recordatorio-\d+: (.*) @\d{4}-\d{2}-\d{2} (\d{2}:\d{2})$/.exec(r.name);
        return m ? `${m[1]}@${m[2]}` : `?${r.name}`;
      })
      .sort();

  it('120 secuencias de hasta 12 operaciones: el estado guardado sigue al modelo', async () => {
    const r = mulberry32(SEMILLA);
    const dia = mananaMadrid();
    let operaciones = 0;
    let duplicadosIntentados = 0;
    let cancelacionesVacias = 0;
    let reinicios = 0;
    let vacias = 0;
    for (let seq = 0; seq < 120; seq++) {
      for (const x of store.listRoutines(SCOPE)) store.deleteRoutine(SCOPE, x.name);
      const modelo = new Set<string>();
      let tool = herramienta();
      const n = 3 + Math.floor(r() * 10);
      for (let k = 0; k < n; k++) {
        const texto = elige(r, TEXTOS);
        const hora = elige(r, HORAS);
        const clave = `${texto}@${hora}`;
        const op = elige(r, [
          'crear',
          'crear',
          'cancelar-hora',
          'cancelar-texto',
          'listar',
          'reiniciar',
        ]);
        operaciones++;
        if (op === 'crear') {
          if (modelo.has(clave)) duplicadosIntentados++;
          await ejecuta(tool, { action: 'create', text: texto, at: `${dia} ${hora}` });
          modelo.add(clave);
        } else if (op === 'cancelar-hora') {
          if (!modelo.has(clave)) cancelacionesVacias++;
          const s0 = syncs;
          await ejecuta(tool, { action: 'cancel', text: texto, at: hora });
          expect(syncs - s0, `sync tras cancelar ${clave} (había=${modelo.has(clave)})`).toBe(
            modelo.has(clave) ? 1 : 0,
          );
          modelo.delete(clave);
        } else if (op === 'cancelar-texto') {
          const coinciden = [...modelo].filter((c) => c.startsWith(`${texto}@`));
          if (coinciden.length === 0) cancelacionesVacias++;
          const s0 = syncs;
          await ejecuta(tool, { action: 'cancel', text: texto });
          expect(syncs - s0, `sync tras cancelar por texto ${texto}`).toBe(
            coinciden.length === 1 ? 1 : 0,
          );
          if (coinciden.length === 1) modelo.delete(coinciden[0] as string);
        } else if (op === 'listar') {
          const salida = await ejecuta(tool, { action: 'list' });
          if (modelo.size === 0) {
            vacias++;
            expect(salida).toBe('No hay recordatorios programados.');
          } else {
            expect(salida).not.toContain('No hay recordatorios');
            expect(salida.split('\n'), 'una línea por recordatorio').toHaveLength(modelo.size);
          }
          for (const c of modelo) {
            const [t, h] = c.split('@');
            expect(salida, `${c} falta en list`).toContain(`${t} | una vez`);
            expect(salida).toContain(`${h}`);
          }
        } else {
          store.close();
          store = new Store(join(dir, 'db.sqlite'));
          tool = herramienta();
          reinicios++;
        }
        expect(guardado(), `seq ${seq} paso ${k} (${op} ${clave})`).toEqual([...modelo].sort());
      }
    }
    expect(operaciones).toBeGreaterThan(300);
    expect(duplicadosIntentados).toBeGreaterThan(10);
    expect(cancelacionesVacias).toBeGreaterThan(10);
    expect(reinicios).toBeGreaterThan(10);
    expect(vacias, 'el listado vacío se probó').toBeGreaterThan(5);
  });

  it('cancelar con hora no toca un recordatorio sin próxima vez, y no avisa al planificador', async () => {
    const dia = mananaMadrid();
    for (const hora of HORAS) {
      for (const r of store.listRoutines(SCOPE)) store.deleteRoutine(SCOPE, r.name);
      await ejecuta(herramienta(), { action: 'create', text: 'pastilla', at: `${dia} ${hora}` });
      expect(guardado()).toEqual([`pastilla@${hora}`]);
      const s0 = syncs;
      const salida = await ejecuta(
        herramienta(() => null),
        {
          action: 'cancel',
          text: 'pastilla',
          at: hora,
        },
      );
      expect(salida, hora).toContain('No encuentro');
      expect(guardado(), `se borró uno sin próxima vez a las ${hora}`).toEqual([
        `pastilla@${hora}`,
      ]);
      expect(syncs).toBe(s0);
    }
  });

  it('cancelar con hora distingue misma hora y distinto minuto, y distinta hora y mismo minuto', async () => {
    const dia = mananaMadrid();
    const pares: [string, string][] = [
      ['09:00', '09:30'], // misma hora, distinto minuto
      ['09:30', '10:30'], // distinta hora, mismo minuto
    ];
    for (const [a, b] of pares) {
      for (const [quita, queda] of [
        [a, b],
        [b, a],
      ] as const) {
        for (const x of store.listRoutines(SCOPE)) store.deleteRoutine(SCOPE, x.name);
        await ejecuta(herramienta(), { action: 'create', text: 'pastilla', at: `${dia} ${a}` });
        await ejecuta(herramienta(), { action: 'create', text: 'pastilla', at: `${dia} ${b}` });
        const salida = await ejecuta(herramienta(), {
          action: 'cancel',
          text: 'pastilla',
          at: quita,
        });
        expect(salida, `quitar ${quita} con ${queda}`).toContain('Cancelado');
        expect(guardado(), `quitar ${quita} dejando ${queda}`).toEqual([`pastilla@${queda}`]);
      }
    }
  });
});
