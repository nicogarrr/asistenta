import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeDailyBriefing } from '../src/briefing-daily.js';
import { type BriefingDepsInput, createBriefingDeps } from '../src/daemon/briefing-deps.js';
import { buildContextNote } from '../src/daemon/context-note.js';
import { Store } from '../src/db.js';
import { MemorySnapshot } from '../src/memory/snapshot.js';
import { MemoryStore } from '../src/memory.js';

const CHAT = 'telegram:prueba:71';
const MAIN = `${CHAT}#main`;
// 00:05 del 2 de marzo en Madrid, todavía día 1 en UTC.
const NOW = new Date('2032-03-01T23:05:00Z');
const YESTERDAY = '2032-03-01';
const TODAY = '2032-03-02';

describe('fechas derivadas de la memoria del dueño', () => {
  let dir: string;
  let memory: MemoryStore;
  let snapshot: MemorySnapshot;
  let db: Store;

  beforeEach(() => {
    vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    dir = mkdtempSync(join(tmpdir(), 'pa-fechas-vigentes-'));
    memory = new MemoryStore(join(dir, 'memoria'), { porTema: true });
    snapshot = new MemorySnapshot({ dir: join(dir, 'perfil') });
    db = new Store(join(dir, 'db.sqlite'));
  });

  afterEach(() => {
    db.close();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  // Solo se invoca la función dates: sin envío, herramientas, red o canales.
  function dates(keys = [CHAT], owner: number | null = 71) {
    const deps = createBriefingDeps({
      threadChatKeys: () => keys,
      vigilanteOwnerId: owner,
      memory,
      snapshot,
    } as BriefingDepsInput).briefingDeps;
    if (!deps.dates) throw new Error('Falta dates en el resumen');
    return deps.dates;
  }

  it('una fecha caducada no reaparece en <fechas> aunque el índice la oculte', () => {
    memory.remember(MAIN, 'El cumple de Vega es el 2 de marzo', { caduca: YESTERDAY });
    memory.remember(MAIN, 'El cumple de Sol es el 3 de marzo', { caduca: TODAY });
    const text = buildContextNote(
      { key: MAIN, name: 'main' },
      db,
      memory,
      snapshot,
      undefined,
      undefined,
      undefined,
      undefined,
      'buenos días',
      true,
      undefined,
      { ownerId: 71 },
    );
    expect(text).toContain('cumple de sol');
    expect(text.toLowerCase()).not.toContain('vega');
  });

  it('el resumen encuentra #main y el formato antiguo, nunca grupos ni otros DMs', async () => {
    memory.remember(MAIN, 'El cumple de Gala es el 2 de marzo', { caduca: TODAY });
    memory.remember(CHAT, 'El cumple de Abril es el 3 de marzo');
    memory.remember('telegram:prueba:-7#main', 'El cumple de Vida es el 3 de marzo');
    memory.remember('telegram:prueba:711#main', 'El cumple de Lara es el 3 de marzo');
    const old = memory.remember(MAIN, 'El cumple de Vera es el 2 de marzo');
    memory.supersede(MAIN, old.id, 'El cumple de Vera es el 28 de septiembre');
    const entries = await dates()();
    expect(entries?.map((d) => [d.label, d.inDays])).toEqual([
      ['cumple de gala', 0],
      ['cumple de abril', 1],
    ]);
  });

  it('lo caducado no convierte un resumen vacío en un motivo para escribir', async () => {
    memory.remember(CHAT, 'El cumple de Lea es el 2 de marzo', { caduca: YESTERDAY });
    const result = await composeDailyBriefing({
      enabled: () => true,
      now: () => NOW,
      lastSent: () => 0,
      markSent: vi.fn(),
      owner: () => '71',
      send: vi.fn(),
      dates: dates(),
    });
    expect(result.empty).toBe(true);
    expect(result.text).not.toContain('cumple de lea');
  });

  it.each([
    [[], 71],
    [[CHAT], null],
    [['telegram:group:71'], 71],
    [['telegram:prueba:711'], 71],
  ] as const)('no consulta el perfil sin un DM propio verificado (%j, %s)', async (keys, owner) => {
    const load = vi.spyOn(snapshot, 'load').mockReturnValue('El cumple de Eva es el 2 de marzo');
    expect(await dates([...keys], owner)()).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });

  it('conserva las fechas del perfil del dueño en su DM', async () => {
    snapshot.appendEntry('El cumple de Emma es el 2 de marzo');
    expect(await dates()()).toMatchObject([{ label: 'cumple de emma', inDays: 0 }]);
  });
});
