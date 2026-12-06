import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  recordAfterWrite,
  recordBeforeWrite,
  setUndoDir,
  undoCommand,
  withCheckpoint,
} from '../src/undo.js';

let work = '';
let cwd = '';
beforeEach(() => {
  cwd = process.cwd();
  work = mkdtempSync(join(tmpdir(), 'undo-turno-'));
  process.chdir(work);
  setUndoDir(join(work, 'undo'));
});
afterEach(() => {
  setUndoDir(undefined);
  process.chdir(cwd);
});

function escribe(f: string, contenido: string): void {
  const e = recordBeforeWrite(f);
  writeFileSync(f, contenido);
  recordAfterWrite(contenido, e);
}

describe('/deshacer por turno', () => {
  it('turno repone todo lo del último turno y no toca el anterior', () => {
    const a = join(work, 'a.txt');
    const b = join(work, 'b.txt');
    writeFileSync(a, 'a0');
    withCheckpoint('turno viejo', () => escribe(a, 'a1'));
    withCheckpoint('turno nuevo', () => {
      escribe(a, 'a2');
      escribe(b, 'b1');
    });
    const r = undoCommand('turno');
    expect(r).toContain('He deshecho 2');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(existsSync(b)).toBe(false);
  });

  it('turno para en la primera que cambió después y no sigue', () => {
    const a = join(work, 'a.txt');
    const b = join(work, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    withCheckpoint('t', () => {
      escribe(a, 'a1');
      escribe(b, 'b1');
    });
    writeFileSync(b, 'tocado a mano');
    const r = undoCommand('turno');
    expect(r).toContain('ha cambiado');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(readFileSync(b, 'utf8')).toBe('tocado a mano');
  });

  it('N deshace las N más recientes', () => {
    const a = join(work, 'a.txt');
    writeFileSync(a, 'v0');
    escribe(a, 'v1');
    escribe(a, 'v2');
    escribe(a, 'v3');
    expect(undoCommand('2')).toContain('He deshecho 2');
    expect(readFileSync(a, 'utf8')).toBe('v1');
  });

  it('lista enseña ruta, turno y estado; sin args sigue siendo la última', () => {
    const a = join(work, 'a.txt');
    writeFileSync(a, 'v0');
    withCheckpoint('arregla el README', () => escribe(a, 'v1'));
    const l = undoCommand('lista');
    expect(l).toContain(a);
    expect(l).toContain('arregla el README');
    expect(l).toContain('modificado');
    expect(l).toContain('se puede deshacer');
    expect(undoCommand('')).toContain('He repuesto');
    expect(readFileSync(a, 'utf8')).toBe('v0');
    expect(undoCommand('lista')).toContain('No tengo ninguna');
  });

  it('dos turnos a la vez no mezclan sus puntos de control', async () => {
    const a = join(work, 'a.txt');
    const b = join(work, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const tick = () => new Promise((r) => setTimeout(r, 5));
    await Promise.all([
      withCheckpoint('A', async () => {
        await tick();
        escribe(a, 'a1');
      }),
      withCheckpoint('B', async () => {
        escribe(b, 'b1');
        await tick();
      }),
    ]);
    const l = undoCommand('lista');
    expect(l).toMatch(/a\.txt[^\n]*turno «A»/);
    expect(l).toMatch(/b\.txt[^\n]*turno «B»/);
  });

  it('argumento raro o número fuera de rango: uso, sin deshacer nada', () => {
    const a = join(work, 'a.txt');
    writeFileSync(a, 'v0');
    escribe(a, 'v1');
    expect(undoCommand('todo')).toContain('Uso:');
    expect(undoCommand('0')).toContain('1 a 30');
    expect(undoCommand('999')).toContain('1 a 30');
    expect(readFileSync(a, 'utf8')).toBe('v1');
  });
});

describe('fichero borrado después de escribir', () => {
  it('no se resucita: /deshacer se niega y el fichero sigue borrado', () => {
    const a = join(work, 'a.txt');
    writeFileSync(a, 'v0');
    escribe(a, 'v1');
    rmSync(a);
    const r = undoCommand('');
    expect(r).toContain('No toco');
    expect(existsSync(a)).toBe(false);
  });
  it('en un turno, el borrado también para y no recrea nada', () => {
    const a = join(work, 'a.txt');
    writeFileSync(a, 'v0');
    withCheckpoint('t', () => escribe(a, 'v1'));
    rmSync(a);
    expect(undoCommand('turno')).toContain('No toco');
    expect(existsSync(a)).toBe(false);
  });
});

describe('cableado en cli.ts', () => {
  // runTurn y la tabla de comandos no se pueden arrancar sin Telegram: se comprueba el cableado en el fuente.
  const cli = readFileSync(join(cwd0(), 'src/cli.ts'), 'utf8');
  it('cada turno corre dentro de un punto de control', () => {
    expect(cli).toMatch(
      /const runTurn: typeof runTurnInner =[\s\S]{0,120}withCheckpoint\(text, \(\) => runTurnInner\(/,
    );
  });
  it('/deshacer pasa sus argumentos', () => {
    expect(cli).toMatch(
      /names: \['deshacer', 'undo'\],\s*run: \(inbound, args\) =>[^\n]*undoCommand\(args\)/,
    );
  });
});

function cwd0(): string {
  return join(import.meta.dirname, '..');
}
