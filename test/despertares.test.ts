// biome-ignore assist/source/organizeImports: orden de carga exigido - fija PA_STATE_DIR antes de que paths.ts lo capture
import { FACTORY_TEST_STATE_DIR } from './factory-test-env.js';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { formatWakes, recordWake, wakeOutcomeOfDelivery, wakesReport } from '../src/despertares.js';
import { COMMAND_PROMPT_PREFIX } from '../src/command-routine.js';
import { createRoutineFire } from '../src/daemon/routine-fire.js';
import { Latidos } from '../src/daemon/latido.js';
import type { Routine, Store } from '../src/db.js';

const tmp = (p: string) => mkdtempSync(join(FACTORY_TEST_STATE_DIR, p));
const NOW = new Date(2026, 11, 8, 12, 0, 0);

describe('contador de despertares', () => {
  it('apunta y suma por fuente y resultado, solo del periodo pedido', () => {
    const dir = tmp('desp-');
    recordWake('rutina', 'trabajo', { dir, now: NOW });
    recordWake('rutina', 'sin-cambios', { dir, now: NOW });
    recordWake('rutina', 'sin-cambios', { dir, now: NOW });
    recordWake('latido', 'fallo', { dir, now: NOW });
    recordWake('latido', 'trabajo', { dir, now: new Date(2026, 11, 6, 12) });
    const hoy = wakesReport(1, { dir, now: NOW });
    expect(hoy.total.rutina).toEqual({ trabajo: 1, 'sin-cambios': 2, fallo: 0 });
    expect(hoy.total.latido).toEqual({ trabajo: 0, 'sin-cambios': 0, fallo: 1 });
    const tres = wakesReport(3, { dir, now: NOW });
    expect(tres.total.latido.trabajo).toBe(1);
    expect(wakesReport(2, { dir, now: NOW }).total.latido.trabajo).toBe(0);
  });

  it('no guarda texto ni nombres: solo hora, fuente y resultado', () => {
    const dir = tmp('desp-priv-');
    recordWake('latido', 'trabajo', { dir, now: NOW });
    const file = readdirSync(dir).find((f) => f.startsWith('despertares-')) as string;
    const row = JSON.parse(readFileSync(join(dir, file), 'utf8').trim());
    expect(Object.keys(row).sort()).toEqual(['at', 'outcome', 'source']);
  });

  it('líneas rotas o con valores raros se saltan', () => {
    const dir = tmp('desp-bad-');
    recordWake('rutina', 'trabajo', { dir, now: NOW });
    const file = join(dir, readdirSync(dir)[0] as string);
    writeFileSync(
      file,
      `${readFileSync(file, 'utf8')}basura\n{"source":"otra","outcome":"trabajo"}\n{"source":"rutina","outcome":"x"}\n`,
    );
    expect(wakesReport(1, { dir, now: NOW }).total.rutina.trabajo).toBe(1);
  });

  it('un directorio imposible no lanza', () => {
    const base = tmp('desp-file-');
    const archivo = join(base, 'es-un-fichero');
    writeFileSync(archivo, 'x');
    expect(() => recordWake('rutina', 'trabajo', { dir: join(archivo, 'sub') })).not.toThrow();
  });

  it('mapa de entrega: chat/fichero cuentan como trabajo; parada no cuenta', () => {
    expect(wakeOutcomeOfDelivery('chat')).toBe('trabajo');
    expect(wakeOutcomeOfDelivery('pendiente')).toBe('trabajo');
    expect(wakeOutcomeOfDelivery('reenviada')).toBe('trabajo');
    expect(wakeOutcomeOfDelivery('fichero')).toBe('trabajo');
    expect(wakeOutcomeOfDelivery('sin-cambios')).toBe('sin-cambios');
    expect(wakeOutcomeOfDelivery('ninguno')).toBe('sin-cambios');
    expect(wakeOutcomeOfDelivery('reintento')).toBe('fallo');
    expect(wakeOutcomeOfDelivery('parada')).toBeNull();
  });

  it('formato: vacío sin despertares; con datos dice cuántos con trabajo y sin cambios', () => {
    const dir = tmp('desp-fmt-');
    expect(formatWakes(wakesReport(1, { dir, now: NOW }))).toBe('');
    for (let i = 0; i < 4; i++) recordWake('latido', 'sin-cambios', { dir, now: NOW });
    recordWake('latido', 'trabajo', { dir, now: NOW });
    recordWake('latido', 'fallo', { dir, now: NOW });
    const text = formatWakes(wakesReport(1, { dir, now: NOW }));
    expect(text).toContain('hoy');
    expect(text).toContain('latidos: 6 despertares, 1 con trabajo, 4 sin cambios, 1 con fallo');
    expect(text).not.toContain('rutinas');
    expect(formatWakes(wakesReport(7, { dir, now: NOW }))).toContain('últimos 7 días');
  });
});

const routine = (over: Partial<Routine>): Routine => ({
  id: 'r1',
  scope: 'telegram:dm:42',
  name: 'informe',
  kind: 'schedule',
  params: null,
  steps: null,
  prompt: 'resume el correo',
  schedule: '0 9 * * *',
  enabled: true,
  createdAt: '2026-10-30T08:00:00.000Z',
  updatedAt: '2026-10-30T08:00:00.000Z',
  lastRunAt: null,
  ...over,
});
function fireDeps(onWake: (o: string) => void, over: Record<string, unknown> = {}) {
  return {
    store: {} as Store,
    tickGoal: vi.fn(async () => {}),
    runTask: vi.fn(async () => 'hecho'),
    send: vi.fn(async () => ({})),
    delivery: {
      get: () => ({ target: 'chat' as const, soloSiCambia: false }),
      commit: vi.fn(),
    } as never,
    outputDir: '/nonexistent/salidas',
    sync: vi.fn(),
    droppedRemindersPath: '/nonexistent/dropped.jsonl',
    outageDelaysMs: [],
    onWake: onWake as never,
    ...over,
  };
}

describe('despertares: enganche en rutinas', () => {
  it('una rutina con modelo que entrega cuenta como trabajo', async () => {
    const got: string[] = [];
    const r = routine({});
    await createRoutineFire(fireDeps((o) => got.push(o)))('', { scope: r.scope, routine: r });
    expect(got).toEqual(['trabajo']);
  });

  it('«solo si cambia» con la misma salida cuenta como sin-cambios', async () => {
    const got: string[] = [];
    const r = routine({});
    const d = fireDeps((o) => got.push(o), {
      delivery: {
        get: () => ({ target: 'chat', soloSiCambia: true, lastHash: undefined }),
        commit: vi.fn(),
      },
    });
    // misma salida que la última: huella igual
    const { outputHash } = await import('../src/routine-delivery.js');
    (d.delivery as unknown as { get: () => unknown }).get = () => ({
      target: 'chat',
      soloSiCambia: true,
      lastHash: outputHash('hecho'),
    });
    await createRoutineFire(d)('', { scope: r.scope, routine: r });
    expect(got).toEqual(['sin-cambios']);
  });

  it('un fallo del modelo cuenta como fallo, aunque el aviso de fallo llegue al chat', async () => {
    const got: string[] = [];
    const r = routine({});
    const d = fireDeps((o) => got.push(o), {
      runTask: vi.fn(async () => {
        throw new Error('modelo caído');
      }),
    });
    await createRoutineFire(d)('', { scope: r.scope, routine: r });
    expect(got).toEqual(['fallo']);
  });

  it('recordatorios y rutinas de comando NO son despertares con modelo', async () => {
    const got: string[] = [];
    const rem = routine({ name: 'recordatorio: agua', prompt: 'agua' });
    await createRoutineFire(fireDeps((o) => got.push(o)))('', { scope: rem.scope, routine: rem });
    const cmd = routine({ name: 'backup', prompt: `${COMMAND_PROMPT_PREFIX}echo hola` });
    await createRoutineFire(
      fireDeps((o) => got.push(o), { fireCommand: async () => ({ body: 'ok', failed: false }) }),
    )('', { scope: cmd.scope, routine: cmd });
    expect(got).toEqual([]);
  });

  it('un onWake que lanza no rompe la entrega', async () => {
    const r = routine({});
    const d = fireDeps(() => {
      throw new Error('disco lleno');
    });
    await createRoutineFire(d)('', { scope: r.scope, routine: r });
    expect(d.send).toHaveBeenCalled();
  });
});

describe('despertares: enganche en latidos', () => {
  const mk = (replies: Array<string | Error>, got: string[]) => {
    const dir = tmp('desp-lat-');
    let i = 0;
    const l = new Latidos({
      run: async () => {
        const r = replies[i++] ?? 'SIN_CAMBIOS';
        if (r instanceof Error) throw r;
        return r;
      },
      send: async () => {},
      isBusy: () => false,
      onWake: (o) => got.push(o),
      file: join(dir, 'latidos.json'),
      later: () => ({ cancel: () => {} }),
    });
    const item = l.start('telegram:1', '1', 'mira internet');
    if (typeof item === 'string') throw new Error(item);
    return { l, id: item.id };
  };

  it('sin novedad, con novedad, fallo y HECHO', async () => {
    const got: string[] = [];
    const { l, id } = mk(['SIN_CAMBIOS', 'ya hay red', new Error('x'), 'HECHO: ya'], got);
    await l.tick(id);
    await l.tick(id);
    await l.tick(id);
    await l.tick(id);
    expect(got).toEqual(['sin-cambios', 'trabajo', 'fallo', 'trabajo']);
  });
});
