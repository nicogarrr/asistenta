import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { splitContextNote } from '../src/daemon/context-note.js';
import { notaEpisodiosRecientes, registrarEpisodio } from '../src/memory/carpeta.js';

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
