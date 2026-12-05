import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTools } from '../src/evolve/battery-case.js';
import { escapesRoot } from '../src/path-escape.js';
import { loadProjectContext } from '../src/project-context.js';
import { resolveOcrPath } from '../src/tools/ocr-local.js';
import { recordAfterWrite, recordBeforeWrite, setUndoDir, undoLast } from '../src/undo.js';

// Un nombre que SOLO empieza por puntos («..notas.txt», «..scan.png») está dentro de su
// carpeta, y también en Windows (acepta esos nombres). `startsWith('..')` lo tomaba por
// «salir de la carpeta» y lo rechazaba. La frontera real es «..», «../x», «..\x» o otra unidad.
let base = '';
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'pa-puntos-'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('ficheros y carpetas con nombre que empieza por «..»', () => {
  it('OCR local: ..scan.png dentro de una carpeta permitida se lee', async () => {
    const f = join(base, '..scan.png');
    writeFileSync(f, 'x');
    await expect(resolveOcrPath(f, [base])).resolves.toContain('..scan.png');
  });

  it('OCR local: un fichero fuera de la carpeta sigue rechazado', async () => {
    const otro = mkdtempSync(join(tmpdir(), 'pa-puntos-fuera-'));
    const f = join(otro, 'a.png');
    writeFileSync(f, 'x');
    try {
      await expect(resolveOcrPath(f, [base])).rejects.toThrow(/fuera de las carpetas/);
    } finally {
      rmSync(otro, { recursive: true, force: true });
    }
  });

  it('batería: read de ..nota.txt dentro del espacio de trabajo', async () => {
    writeFileSync(join(base, '..nota.txt'), 'hola');
    const read = workspaceTools(base).find((t) => t.name === 'read');
    // biome-ignore lint/suspicious/noExplicitAny: ejecución directa de la herramienta
    const r = await (read as any).execute('id', { path: '..nota.txt' });
    expect(JSON.stringify(r)).toContain('hola');
  });

  it('batería: «../x» sigue sin poder salir', async () => {
    const read = workspaceTools(base).find((t) => t.name === 'read');
    // biome-ignore lint/suspicious/noExplicitAny: ejecución directa de la herramienta
    await expect((read as any).execute('id', { path: '../x.txt' })).rejects.toThrow(/se sale/);
  });

  it('proyecto: una carpeta ..proy dentro de la raíz carga su ASISTENTA.md', () => {
    const dir = join(base, '..proy');
    mkdirSync(dir);
    writeFileSync(join(dir, 'ASISTENTA.md'), 'Proyecto con punto.');
    const ctx = loadProjectContext(dir, [base]);
    expect(ctx.ok).toBe(true);
  });

  it('deshacer: ..a.txt en el directorio de trabajo se repone', () => {
    const cwd = process.cwd();
    process.chdir(base);
    setUndoDir(join(base, 'undo'));
    try {
      const f = join(base, '..a.txt');
      writeFileSync(f, 'original');
      recordBeforeWrite(f);
      writeFileSync(f, 'estropeado');
      recordAfterWrite('estropeado');
      expect(undoLast()).toContain('He repuesto');
      expect(readFileSync(f, 'utf8')).toBe('original');
    } finally {
      setUndoDir(undefined);
      process.chdir(cwd);
    }
  });
});

describe('escapesRoot', () => {
  it('sale: «..», «../x», «..\\x» (Windows) y ruta absoluta o de otra unidad', () => {
    for (const rel of ['..', '../x', '..\\x', '../../a/b', '/etc/passwd', 'C:\\Windows']) {
      expect(escapesRoot(rel), rel).toBe(rel !== 'C:\\Windows' || process.platform === 'win32');
    }
  });
  it('no sale: nombres que solo empiezan por puntos y rutas internas', () => {
    for (const rel of [
      '',
      'a',
      'a/b',
      'a\\b',
      '..notas.txt',
      '...',
      '..a/b',
      '.hidden',
      'a/../b',
    ]) {
      expect(escapesRoot(rel), rel).toBe(false);
    }
  });
});
