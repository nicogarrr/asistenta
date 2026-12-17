import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type MemoryEntry, MemoryStore, serializeEntry, serializeMemory } from '../src/memory.js';

const A = 'telegram:main:42#main';
const B = 'local';
const C = 'telegram:main:-24#main';
const day = '2026-12-13';
const note = (id: string, text: string, date = day): MemoryEntry => ({
  id,
  text,
  date,
  tags: [],
  supersedes: [],
  supersededBy: null,
});
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-mem-batch-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe.each([true, false])('memoria con varios ámbitos, porTema=%s', (porTema) => {
  it('conserva el orden por ámbito, desduplica ámbitos y excluye cualquier otro chat', () => {
    const memory = new MemoryStore(dir, { porTema });
    memory.remember(A, 'Café en el jardín', { tema: 'casa' });
    memory.remember(B, 'Café en el despacho', { tema: 'trabajo' });
    memory.remember(C, 'Café en el grupo', { tema: 'casa' });
    memory.remember(A, 'Café en la oficina', { tema: 'trabajo' });
    expect(memory.allIn([A, B, A])).toEqual([...memory.all(A), ...memory.all(B)]);
    expect(memory.allIn([B, A, B])).toEqual([...memory.all(B), ...memory.all(A)]);
    expect(memory.allIn([])).toEqual([]);
    expect(memory.recallIn([], 'café')).toEqual([]);
    expect(memory.recallIn([A, B, A], 'cafe').map((e) => e.text)).toEqual([
      'Café en la oficina',
      'Café en el jardín',
      'Café en el despacho',
    ]);
    expect(memory.recallIn([B, A], 'cafe', 1)).toEqual(memory.all(B));
    expect(memory.recallIn([B, A], 'cafe jardín', 1)[0]?.text).toBe('Café en el jardín');
  });

  it('filtra vencimientos y sustituciones antes de ordenar y aplicar el límite', () => {
    const memory = new MemoryStore(dir, { porTema });
    const old = memory.remember(A, 'DNI anterior');
    memory.supersede(A, old.id, 'Documento actual');
    memory.remember(B, 'DNI temporal', { caduca: '2026-12-12' });
    const current = memory.remember(B, 'DNI actual', { caduca: day });
    expect(memory.recallIn([A, B], 'DNI', 10, { today: day }).map((e) => e.id)).toEqual([
      current.id,
    ]);
    expect(memory.recallIn([B, A], 'DNI', 10, { today: day, includeExpired: true })).toHaveLength(
      2,
    );
  });
});

it('lee temas, notas manuales y ficheros pendientes de migración sin conservar copias obsoletas', () => {
  const memory = new MemoryStore(dir, { porTema: true, ambitoSinChat: A });
  const file = join(dir, 'general.md');
  const write = (value: string) =>
    writeFileSync(
      file,
      [
        '---',
        serializeEntry(note('meta', 'No es un hecho'), A),
        '---',
        serializeEntry(note('m1', value)),
        serializeEntry(note('m1', 'Otro chat con el mismo identificador'), B),
        serializeEntry(note('m1', 'Solo para el grupo'), C),
      ].join('\n'),
    );
  write('Escrito a mano');
  writeFileSync(
    memory.fileFor(A),
    serializeMemory({
      scope: A,
      notes: [],
      entries: [note('m1', 'Versión vieja'), note('m2', 'Sin migrar', '2026-01-05')],
    }),
  );
  const read = () => memory.allIn([B, A]).map((e) => e.text);
  expect(read()).toEqual(['Otro chat con el mismo identificador', 'Sin migrar', 'Escrito a mano']);
  write('Edición posterior');
  expect(read()).toEqual([
    'Otro chat con el mismo identificador',
    'Sin migrar',
    'Edición posterior',
  ]);
  expect(memory.allIn([C, 'vacio']).map((e) => e.text)).toEqual(['Solo para el grupo']);
});
