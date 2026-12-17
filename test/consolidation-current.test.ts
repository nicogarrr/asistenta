import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  consolidateProfile,
  consolidateScope,
  linkEntitiesInScopes,
  runConsolidation,
} from '../src/memory/consolidate.js';
import { list } from '../src/memory/review.js';
import type { Embedder } from '../src/memory/semantic.js';
import { MemorySnapshot } from '../src/memory/snapshot.js';
import { type MemoryEntry, MemoryStore } from '../src/memory.js';

const scope = 'telegram:prueba:53#main';
const old = '2032-06-09',
  today = '2032-06-10',
  tomorrow = '2032-06-11';
const short = 'Prefiero los trenes directos';
const long = `${short} desde el andén cuatro`;
let dir: string;
let snapshot: MemorySnapshot;
let reviewQueuePath: string;
let backupDir: string;

beforeEach(() => {
  vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2032-06-10T21:59:59Z'));
  dir = mkdtempSync(join(tmpdir(), 'pa-consol-current-'));
  snapshot = new MemorySnapshot({ dir: join(dir, 'perfil') });
  reviewQueuePath = join(dir, 'pendientes.json');
  backupDir = join(dir, 'copias');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function during(change: (texts: readonly string[]) => void): Embedder {
  return {
    embed: async (texts) => {
      await Promise.resolve();
      change(texts);
      return texts.map(() => []);
    },
  };
}

describe.each([false, true])('consolidación sin resucitar hechos (porTema=%s)', (porTema) => {
  let store: MemoryStore;
  beforeEach(() => {
    store = new MemoryStore(join(dir, 'memoria'), { porTema });
  });
  function pair(caduca?: string) {
    const a = store.remember(scope, short, { caduca, tema: 'viajes', tags: ['uno'] });
    const b = store.remember(scope, long, { caduca, tema: 'viajes', tags: ['dos'] });
    return { a, b };
  }
  it('una nota vencida no pasa al modelo ni absorbe una permanente', async () => {
    store.remember(scope, short, { tema: 'viajes' });
    store.remember(scope, long, { caduca: old, tema: 'viajes' });
    store.remember(scope, 'Me gustan los libros de poesía', { tema: 'ocio' });
    const seen: string[] = [];
    const report = await runConsolidation({
      store,
      snapshot,
      backupDir,
      embedder: during((texts) => seen.push(...texts)),
    });
    expect(seen).toContain(short);
    expect(seen).not.toContain(long);
    expect(report.scopes).toEqual([]);
    expect(store.recall(scope, 'trenes').map((e) => e.text)).toEqual([short]);
  });
  it.each([
    [today, tomorrow],
    [undefined, today],
  ] as const)('no mezcla plazos %s y %s', async (first, second) => {
    store.remember(scope, short, { caduca: first, tema: 'viajes' });
    store.remember(scope, long, { caduca: second, tema: 'viajes' });
    expect((await consolidateScope(store, scope)).created).toBe(0);
    expect(store.all(scope)).toHaveLength(2);
  });
  it('mismo plazo aún válido: conserva tema, etiquetas y las dos referencias', async () => {
    const { a, b } = pair(today);
    expect((await consolidateScope(store, scope)).created).toBe(1);
    const merged = store.all(scope).filter((e) => e.supersededBy === null);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      text: long,
      caduca: today,
      tags: expect.arrayContaining(['uno', 'dos', 'consolidada']),
      supersedes: expect.arrayContaining([a.id, b.id]),
    });
    if (porTema) expect(merged[0]?.tema).toBe('viajes');
  });
  it('no convierte una nota ordinaria en regla aprendida por copiar etiquetas', async () => {
    store.remember(scope, short, { tags: ['aprendido', 'tema:estilo'], stampTime: true });
    store.remember(scope, long);
    const before = store.all(scope);
    expect((await consolidateScope(store, scope)).created).toBe(0);
    expect(store.all(scope)).toEqual(before);
  });
  it.each(['borrar', 'corregir', 'sustituir', 'etiquetar', 'cambiar plazo', 'medianoche'])(
    'respeta cambios durante el cálculo: %s',
    async (action) => {
      const { a, b } = pair(today);
      let latest: MemoryEntry[] = [];
      const embedder = during(() => {
        if (action === 'borrar') store.forget(scope, b.id);
        else if (action === 'corregir') store.remember(scope, 'Prefiero ir en barco', { id: b.id });
        else if (action === 'sustituir') store.supersede(scope, a.id, 'Saldré desde el puerto');
        else if (action === 'etiquetar')
          store.remember(scope, b.text, { id: b.id, tags: ['reservado'] });
        else if (action === 'cambiar plazo')
          store.remember(scope, b.text, { id: b.id, tags: b.tags, caduca: tomorrow });
        else vi.setSystemTime(new Date('2032-06-10T22:00:01Z'));
        latest = store.all(scope);
      });
      const result = await consolidateScope(store, scope, { embedder });
      expect(latest.length).toBeGreaterThan(0);
      expect(result).toEqual({ scope, merged: 0, created: 0 });
      expect(store.all(scope)).toEqual(latest);
    },
  );
  it('no bloquea ni pisa otro escritor: difiere solo la fusión', async () => {
    pair();
    const file = porTema ? join(store.dir, '.temas.lock') : `${store.fileFor(scope)}.lock`;
    writeFileSync(file, String(process.pid), { flag: 'wx' });
    // Si la implementación antigua espera, avanza el reloj sin bloquear la prueba.
    let n = statSync(file).mtimeMs;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      n += 3_000;
      return n;
    });
    expect((await consolidateScope(store, scope)).created).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(String(process.pid));
    expect(store.all(scope)).toHaveLength(2);
  });
  it('el cálculo nunca espera al modelo con el candado tomado', async () => {
    pair();
    const file = porTema ? join(store.dir, '.temas.lock') : `${store.fileFor(scope)}.lock`;
    let held: boolean | undefined;
    await consolidateScope(store, scope, {
      embedder: during(() => {
        held = existsSync(file);
      }),
    });
    expect(held).toBe(false);
  });
  it('respeta la medianoche real incluso si el mantenimiento comenzó ayer', async () => {
    pair(today);
    const now = new Date();
    const report = await runConsolidation({
      store,
      snapshot,
      backupDir,
      now,
      embedder: during(() => vi.setSystemTime(new Date('2032-06-10T22:00:01Z'))),
    });
    expect(report.scopes).toEqual([]);
    expect(store.all(scope)).toHaveLength(2);
  });
  it('revalida también el primer chat tras esperar al perfil', async () => {
    store.remember(scope, 'Viajo los martes', { tema: 'viajes' });
    const b = store.remember(scope, 'No viajo los martes', { tema: 'viajes' });
    snapshot.appendEntry(short);
    snapshot.appendEntry(long);
    const report = await runConsolidation({
      store,
      snapshot,
      backupDir,
      reviewQueuePath,
      embedder: during((texts) => {
        if (texts.includes(long)) store.forget(scope, b.id);
      }),
    });
    expect(report.profile.appended).toBe(1);
    expect(list(reviewQueuePath)).toEqual([]);
  });
  it('revalida en lote el grafo: incluso si solo cambiaron las etiquetas', async () => {
    const { a, b } = pair();
    const get = vi.spyOn(store, 'get');
    const read = vi.spyOn(store, 'allByScope');
    const link = vi.fn();
    const graph = { upsert: () => 1, link } as unknown as Parameters<
      typeof linkEntitiesInScopes
    >[2]['graph'];
    const count = await linkEntitiesInScopes(
      store,
      [scope],
      {
        graph,
        extract: async (texts) => {
          store.remember(scope, b.text, { id: b.id, tags: ['corregida'] });
          return texts.map(() => [{ kind: 'persona' as const, name: 'Ada' }]);
        },
      },
      Date.now(),
    );
    expect(count).toBe(1);
    expect(link.mock.calls[0]?.[2]).toBe(`${scope}:${a.id}`);
    expect(get).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('un grupo obsoleto no impide unir otros duplicados válidos del mismo chat', async () => {
    const { b } = pair();
    store.remember(scope, 'Mi color favorito es el azul', { tema: 'ocio' });
    store.remember(scope, 'MI COLOR FAVORITO ES EL AZUL', { tema: 'ocio' });
    const result = await consolidateScope(store, scope, {
      embedder: during(() => store.forget(scope, b.id)),
    });
    expect(result.created).toBe(1);
    expect(
      store
        .all(scope)
        .filter((e) => !e.supersededBy)
        .map((e) => e.text)
        .sort(),
    ).toEqual(['Mi color favorito es el azul', short].sort());
  });
  it('no encola contradicciones con texto ya borrado durante el cálculo', async () => {
    store.remember(scope, 'Viajo los martes', { tema: 'viajes' });
    const b = store.remember(scope, 'No viajo los martes', { tema: 'viajes' });
    const report = await runConsolidation({
      store,
      snapshot,
      backupDir,
      reviewQueuePath,
      embedder: during(() => store.forget(scope, b.id)),
    });
    expect(report.contradictionsQueued).toBe(0);
    expect(list(reviewQueuePath)).toEqual([]);
  });
  it('una tercera frase cercana no fusiona dos preferencias opuestas por transitividad', async () => {
    store.remember(scope, 'Viajo los martes', { tema: 'viajes' });
    store.remember(scope, 'No viajo los martes', { tema: 'viajes' });
    store.remember(scope, 'Los desplazamientos son semanales', { tema: 'viajes' });
    const report = await runConsolidation({
      store,
      snapshot,
      backupDir,
      reviewQueuePath,
      embedder: { embed: async (texts) => texts.map(() => [1, 0]) },
    });
    expect(report.scopes).toHaveLength(0);
    expect(report.contradictionsQueued).toBe(1);
  });
  it('mantiene tanto un añadido sin relación como la fusión válida', async () => {
    pair();
    const result = await consolidateScope(store, scope, {
      embedder: during(() => store.remember(scope, 'Voy al museo', { tema: 'ocio' })),
    });
    expect(result.created).toBe(1);
    expect(
      store
        .all(scope)
        .filter((e) => !e.supersededBy)
        .map((e) => e.text)
        .sort(),
    ).toEqual(['Voy al museo', long].sort());
  });
  it('una contradicción caducada no llega a la cola', async () => {
    store.remember(scope, 'Viajo los martes', { tema: 'viajes' });
    store.remember(scope, 'No viajo los martes', { tema: 'viajes', caduca: old });
    const report = await runConsolidation({ store, snapshot, backupDir, reviewQueuePath });
    expect(report.contradictionsQueued).toBe(0);
    expect(existsSync(reviewQueuePath)).toBe(false);
  });
});

it('el perfil editado mientras esperaba no se reemplaza por la foto anterior', async () => {
  snapshot.appendEntry(short);
  snapshot.appendEntry(long);
  const embedder = during(() => {
    snapshot.removeEntries('trenes');
    snapshot.appendEntry('He cambiado a autobús');
  });
  expect(await consolidateProfile(snapshot, { embedder })).toEqual({ removed: 0, appended: 0 });
  expect(snapshot.load()).toBe('He cambiado a autobús');
});

it('tampoco encola una contradicción que el dueño quitó del perfil', async () => {
  const store = new MemoryStore(join(dir, 'memoria'));
  snapshot.appendEntry('Viajo los martes');
  snapshot.appendEntry('No viajo los martes');
  const report = await runConsolidation({
    store,
    snapshot,
    backupDir,
    reviewQueuePath,
    embedder: during(() => snapshot.removeEntries('martes')),
  });
  expect(report.contradictionsQueued).toBe(0);
  expect(list(reviewQueuePath)).toEqual([]);
});

it('en notas por tema, no pisa una edición manual al leer bajo el candado', async () => {
  const root = join(dir, 'memoria');
  let edit = false;
  const path = join(root, 'viajes.md');
  const store = new MemoryStore(root, {
    porTema: true,
    trasLeer: () => {
      if (!edit) return;
      edit = false;
      writeFileSync(path, readFileSync(path, 'utf8').replace(long, 'Ya no hago ese trayecto'));
    },
  });
  store.remember(scope, short, { tema: 'viajes' });
  store.remember(scope, long, { tema: 'viajes' });
  const result = await consolidateScope(store, scope, {
    embedder: during(() => {
      edit = true;
    }),
  });
  expect(result.created).toBe(0);
  expect(store.all(scope).map((e) => e.text)).toEqual([short, 'Ya no hago ese trayecto']);
});

it('dos notas en temas distintos no se absorben por una coincidencia textual', async () => {
  const store = new MemoryStore(join(dir, 'memoria'), { porTema: true });
  store.remember(scope, short, { tema: 'ocio' });
  store.remember(scope, short, { tema: 'viajes' });
  expect((await consolidateScope(store, scope)).created).toBe(0);
  expect(
    store
      .all(scope)
      .map((e) => e.tema)
      .sort(),
  ).toEqual(['ocio', 'viajes']);
});

it.each(['editar', 'borrar', 'ocupado'])('reclasificar no pisa una nota ajena al %s', (action) => {
  const root = join(dir, 'memoria');
  const file = join(root, 'general.md');
  let once = true;
  const store = new MemoryStore(root, {
    porTema: true,
    trasLeer: () => {
      if (!once || action === 'ocupado') return;
      once = false;
      const updated =
        action === 'borrar' ? '' : `- [uno] (2032-06-10, chat: ${scope}) Ya cambié de plan\n`;
      writeFileSync(file, `# Notas: general\n\n${updated}`);
    },
  });
  writeFileSync(
    file,
    `# Notas: general\n\n- [uno] (2032-06-10, chat: ${scope}) Renovar la ITV del coche\n`,
  );
  if (action === 'ocupado') {
    const lock = join(root, '.temas.lock');
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
    let n = statSync(lock).mtimeMs;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      n += 3_000;
      return n;
    });
  }
  expect(store.reclasificar()).toBe(0);
  expect(existsSync(join(root, 'coches.md'))).toBe(false);
  if (action === 'editar') expect(readFileSync(file, 'utf8')).toContain('Ya cambié de plan');
  if (action === 'borrar') expect(store.all(scope)).toHaveLength(0);
});

it('un id duplicado durante la espera no modifica ningún original', async () => {
  const root = join(dir, 'memoria');
  const store = new MemoryStore(root, { porTema: true });
  store.remember(scope, short, { tema: 'viajes' });
  const b = store.remember(scope, long, { tema: 'viajes' });
  const path = join(root, 'viajes.md');
  let edited = '';
  const result = await consolidateScope(store, scope, {
    embedder: during(() => {
      edited = `${readFileSync(path, 'utf8')}- [${b.id}] (2032-06-10, chat: ${scope}) Un texto distinto\n`;
      writeFileSync(path, edited);
    }),
  });
  expect(result.created).toBe(0);
  expect(readFileSync(path, 'utf8')).toBe(edited);
});

it('respeta el corte del extractor aunque sea posterior al reloj local', async () => {
  const store = new MemoryStore(join(dir, 'memoria'));
  store.remember(scope, short, { caduca: today });
  const extract = vi.fn(async () => []);
  const graph = {} as Parameters<typeof linkEntitiesInScopes>[2]['graph'];
  expect(
    await linkEntitiesInScopes(
      store,
      [scope],
      { graph, extract },
      Date.parse('2032-06-11T08:13:00Z'),
    ),
  ).toBe(0);
  expect(extract).not.toHaveBeenCalled();
});
