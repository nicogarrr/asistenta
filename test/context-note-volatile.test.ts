import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { buildContextNote, splitContextNote } from '../src/daemon/context-note.js';
import { otherThreadsNote, type ThreadSummary } from '../src/daemon/other-threads.js';
import { Store } from '../src/db.js';
import { notaEpisodiosRecientes, registrarEpisodio } from '../src/memory/carpeta.js';
import { formatInstinctsNote } from '../src/memory/instincts.js';
import { LEARN_HINT } from '../src/memory/learned-rules.js';
import { WorkstreamStore } from '../src/memory/workstreams.js';
import { MemoryStore } from '../src/memory.js';

// El prefijo estable (messages[0]) solo cachea si NADA volátil se cuela en él.
// Estos tests fijan los dos escapes que rompían la caché cada turno: el bloque
// de episodios (antes solo se movía su primera línea) y los tags con atributos
// (<apuntes tema="…">), que el regex antiguo no reconocía.

const dirs: string[] = [];

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pa-volatil-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('splitContextNote: bloques volátiles por turno', () => {
  it('mueve el bloque de episodios ENTERO (cabecera y líneas "- fecha") a la mitad volátil', () => {
    const dir = tmp();
    registrarEpisodio(dir, {
      fecha: new Date(2026, 11, 9, 10, 15),
      chat: 'tg:1',
      pedido: 'hola',
      respuesta: 'buenas',
    });
    const episodios = notaEpisodiosRecientes(dir, 'tg:1', new Date(2026, 11, 9, 11));
    expect(episodios).toContain('<episodios>');

    const note = ['<perfil>\nNico\n</perfil>', episodios, '<skills>\n- tdd\n</skills>'].join('\n');
    const { stable, dynamic } = splitContextNote(note);

    expect(stable).toContain('<perfil>');
    expect(stable).toContain('<skills>');
    expect(stable).not.toContain('<episodios>');
    expect(stable).not.toContain('Episodios recientes de este chat');
    expect(stable).not.toContain('- 2026-12-09');

    expect(dynamic).toContain('<episodios>');
    expect(dynamic).toContain('Episodios recientes de este chat');
    expect(dynamic).toContain('- 2026-12-09');
  });

  it('mueve <apuntes> con atributos (tema="…") a la mitad volátil', () => {
    const note = [
      '<perfil>\nNico\n</perfil>',
      '<apuntes tema="derecho">\nPasajes: la cosa juzgada\n</apuntes>',
    ].join('\n');
    const { stable, dynamic } = splitContextNote(note);

    expect(stable).toContain('<perfil>');
    expect(stable).not.toContain('<apuntes');
    expect(stable).not.toContain('la cosa juzgada');

    expect(dynamic).toContain('<apuntes tema="derecho">');
    expect(dynamic).toContain('la cosa juzgada');
  });
});

// Ronda 2: el índice de frentes de trabajo y las notas que cambian solas
// (corrección/instintos/otras conversaciones) también salían en el prefijo
// estable y rompían la caché en cuanto había trabajo activo o un hábito nuevo.
describe('splitContextNote: más bloques volátiles por turno', () => {
  const SCOPE = 'vol:test#main';

  it('mueve <workstreams> y <anticipation> a la mitad volátil para no mutar messages[0]', () => {
    const dir = tmp();
    const store = new Store(join(dir, 'db.sqlite'));
    const memory = new MemoryStore(join(dir, 'memory'));
    const wsDb = new DatabaseSync(join(dir, 'ws.db'));
    const workstreams = new WorkstreamStore({ db: wsDb });
    try {
      workstreams.create(SCOPE, 'plan de la mudanza', 'objetivo con detalle');
      const note = buildContextNote(
        { key: SCOPE, name: 'main' },
        store,
        memory,
        undefined,
        workstreams,
      );
      const { stable, dynamic } = splitContextNote(note);

      expect(stable).not.toContain('<workstreams>');
      expect(stable).not.toContain('plan de la mudanza');
      expect(stable).not.toContain('objetivo con detalle');
      expect(dynamic).toContain('<workstreams>');
      expect(dynamic).toContain('plan de la mudanza');
      // <anticipation> solo aparece cuando hay frentes abiertos: moverlo a dynamic
      // evita mutar messages[0] al abrir o cerrar frentes.
      expect(stable).not.toContain('<anticipation>');
      expect(dynamic).toContain('<anticipation>');
    } finally {
      wsDb.close();
      store.close();
    }
  });

  it('acota objetivo y siguiente del índice a una línea de 160 chars', () => {
    const dir = tmp();
    const wsDb = new DatabaseSync(join(dir, 'ws.db'));
    const workstreams = new WorkstreamStore({ db: wsDb });
    try {
      const id = workstreams.create(SCOPE, 'plan', `objetivo ${'x'.repeat(400)}`);
      workstreams.update(id, { nextSteps: `siguiente ${'y'.repeat(400)}` });
      const index = workstreams.index(SCOPE);
      expect(index).toContain('…');
      const line = index.split('\n').find((l) => l.startsWith('- ')) ?? '';
      // El recorte de 160 se aplica a cada campo, no a la línea entera.
      expect(line.length).toBeLessThan(400);
      expect(line).not.toContain('x'.repeat(161));
      expect(line).not.toContain('y'.repeat(161));
    } finally {
      wsDb.close();
    }
  });

  it('mueve <correccion> (la pista de aprendizaje cambia con el mensaje) a la volátil', () => {
    const note = ['<perfil>\nNico\n</perfil>', LEARN_HINT].join('\n');
    const { stable, dynamic } = splitContextNote(note);

    expect(stable).toContain('<perfil>');
    expect(stable).not.toContain('<correccion>');
    expect(dynamic).toContain('<correccion>');
    expect(dynamic).toContain('[[aprendido:');
  });

  it('mueve <instintos> (los contadores "(N veces)" cambian) a la volátil', () => {
    const instintos = formatInstinctsNote(
      [
        {
          id: 'i1',
          pattern: 'respuestas cortas',
          category: 'pref' as const,
          scope: SCOPE,
          confidence: 10,
          lastSeen: 1,
        },
      ],
      [],
    );
    expect(instintos).toContain('<instintos>');

    const note = ['<skills>\n- tdd\n</skills>', instintos].join('\n');
    const { stable, dynamic } = splitContextNote(note);

    expect(stable).toContain('<skills>');
    expect(stable).not.toContain('<instintos>');
    expect(stable).not.toContain('(10 veces)');
    expect(dynamic).toContain('<instintos>');
    expect(dynamic).toContain('(10 veces)');
  });

  it('mueve <otras_conversaciones> (el estado de los hilos cambia) a la volátil', () => {
    const chatKey = 'chat:vol';
    const now = Date.now();
    const other: ThreadSummary = {
      key: `${chatKey}#m7`,
      chatKey,
      name: 'm7',
      label: 'vuelo a Bilbao',
      active: true,
      createdAt: now - 60_000,
    };
    const otherNote = otherThreadsNote({ key: `${chatKey}#main`, chatKey }, [other], now);
    expect(otherNote).toContain('<otras_conversaciones>');

    const note = ['<perfil>\nNico\n</perfil>', otherNote].join('\n');
    const { stable, dynamic } = splitContextNote(note);

    expect(stable).toContain('<perfil>');
    expect(stable).not.toContain('<otras_conversaciones>');
    expect(dynamic).toContain('<otras_conversaciones>');
    expect(dynamic).toContain('vuelo a Bilbao');
  });
});
