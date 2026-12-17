import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildContextNote, splitContextNote } from '../src/daemon/context-note.js';
import { Store } from '../src/db.js';
import { MEMORY_RELEVANT_CAP } from '../src/memory/context.js';
import { MemoryStore } from '../src/memory.js';
import { createMemoryTool } from '../src/tools/memory.js';

const scope = 'telegram:principal:718#main';
const hint = 'Cobertura literal parcial';
const es = 'Licencia de Cineteca Haya';
const en = 'License of Birch Archive';
const cases = [
  {
    label: 'mismo nombre ES',
    query: es,
    text: 'La visita a Cineteca Haya acaba a las cinco.',
    partial: true,
  },
  {
    label: 'mismo nombre EN',
    query: en,
    text: 'The tour at Birch Archive ends at five.',
    partial: true,
  },
  { label: 'explícita ES', query: es, text: 'Cineteca Haya: licencia MIT.', partial: false },
  {
    label: 'explícita EN',
    query: en,
    text: 'MIT is the license for Birch Archive.',
    partial: false,
  },
  {
    label: 'implícita ES',
    query: es,
    text: 'El código de Cineteca Haya se publica bajo CERN-OHL-S-2.0.',
    partial: true,
  },
  {
    label: 'implícita EN',
    query: en,
    text: 'Birch Archive is distributed under Apache-2.0.',
    partial: true,
  },
  {
    label: 'sinónimo ES',
    query: 'Teléfono de Ana Otero',
    text: 'El móvil de Ana Otero es el 000 000 000.',
    partial: true,
  },
  {
    label: 'sinónimo EN',
    query: 'Address of Birch Archive',
    text: 'Birch Archive is located at 12 Copper Lane.',
    partial: true,
  },
  {
    label: 'tildes y repeticiones',
    query: 'LICENCIA de taller NACAR nacar',
    text: 'Taller Nácar: licencia MIT.',
    partial: false,
  },
];

describe.each([false, true])('cobertura sin filtrar recuerdos (porTema=%s)', (porTema) => {
  let db: Store;
  let memory: MemoryStore;
  beforeEach(() => {
    vi.stubEnv('PA_MEMORIA_SELECTIVA', '1');
    const dir = mkdtempSync(join(tmpdir(), 'mem-literal-'));
    db = new Store(join(dir, 'test.sqlite'));
    memory = new MemoryStore(join(dir, 'memory'), { porTema });
  });
  afterEach(() => {
    db.close();
    vi.unstubAllEnvs();
  });

  function note(query: string) {
    return splitContextNote(
      buildContextNote(
        { key: scope, name: 'main' },
        db,
        memory,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        query,
      ),
    );
  }
  async function recall(query: string) {
    const result = await createMemoryTool(memory, () => scope).execute('case', {
      action: 'recall',
      query,
    });
    return {
      text: result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n'),
      details: result.details,
    };
  }
  function age() {
    memory.remember(scope, 'El tren sale desde el andén sur.');
    memory.remember(scope, 'La mochila es roja.');
  }

  it.each(cases)(
    '$label: conserva texto y cita, sin modificar el prefijo',
    async ({ query, text, partial }) => {
      const entry = memory.remember(scope, text, { tema: 'ensayo' });
      const row = `- [${entry.id}] (${entry.date}) ${text}`;
      const tool = await recall(query);
      expect(tool.details).toEqual({ count: 1, ids: [entry.id] });
      expect(tool.text.split('\n')).toContain(row);
      const recent = note(query);
      expect(recent.stable).toContain(text);
      expect(recent.stable).toBe(note('otro asunto').stable);
      expect(recent.dynamic).not.toContain(text);
      age();
      const indexed = note(query);
      expect(indexed.stable).toBe(note('otro asunto').stable);
      // El deduplicador omite la línea repetida cuando el índice ya contiene el texto completo.
      expect(indexed.stable + indexed.dynamic).toContain(text);
      expect(indexed.stable + indexed.dynamic).toContain(entry.id);
      for (const seen of [tool.text, recent.dynamic, indexed.dynamic]) {
        expect(seen.includes(hint)).toBe(partial);
      }
    },
  );

  it('no acredita etiquetas como si fueran texto y no repite el aviso ni reordena', async () => {
    const first = memory.remember(scope, 'Cineteca Haya cierra el viernes.', {
      tags: ['licencia'],
    });
    expect((await recall(es)).text).toContain(hint);
    expect(note(es).dynamic).toContain(hint);
    const second = memory.remember(scope, 'La subvención de Cineteca Haya se renovó.');
    const third = memory.remember(scope, 'Licencia de Cineteca Haya: Apache-2.0.');
    const result = await recall(es);
    expect(result.details).toEqual({ count: 3, ids: [third.id, first.id, second.id] });
    expect(result.text.split(hint)).toHaveLength(2);
    expect(note(es).dynamic.split(hint)).toHaveLength(2);
    expect((await recall('')).text).not.toContain(hint);
    expect((await recall('Cineteca')).text).not.toContain(hint);
  });

  it('no usa notas caducadas, sustituidas, ajenas ni simples coincidencias de una palabra', async () => {
    memory.remember('telegram:principal:-49#main', 'Cineteca Haya en el norte.');
    memory.remember(scope, 'Cineteca Haya de viaje.', { caduca: '2000-01-01' });
    const old = memory.remember(scope, 'Cineteca Haya tiene cafetería.');
    memory.remember(scope, 'La cafetería cerró.', { supersedes: [old.id] });
    memory.remember(scope, 'La licencia de otro proyecto no se prorroga.');
    expect((await recall(es)).details).toEqual({ count: 0 });
    expect(note(es).dynamic).not.toContain(hint);
  });

  it('el aviso no desplaza citas ni supera el límite volátil', () => {
    const entry = memory.remember(scope, `Cineteca Haya ${'p'.repeat(1600)}`, {
      caduca: '2099-12-31',
    });
    age();
    const body =
      note(es).dynamic.split('<memoria_relevante>\n')[1]?.split('\n</memoria_relevante>')[0] ?? '';
    expect(body).toContain(`[${entry.id}] (${entry.date})`);
    expect(body).toContain('… (vale hasta 2099-12-31)');
    expect(body.length).toBeLessThanOrEqual(MEMORY_RELEVANT_CAP);
  });
});
