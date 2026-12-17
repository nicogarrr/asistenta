import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runBackup } from '../src/backup.js';
import { restoreBackup } from '../src/backup-restore.js';
import { verifyBackup } from '../src/backup-verify.js';

function stateWithData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bkv-'));
  const db = new DatabaseSync(join(dir, 'memory.db'));
  db.exec('CREATE TABLE t (v TEXT)');
  db.prepare('INSERT INTO t VALUES (?)').run('hola');
  db.close();
  mkdirSync(join(dir, 'memory'));
  writeFileSync(join(dir, 'memory', 'a.md'), 'dato');
  writeFileSync(join(dir, 'ajustes.json'), '{"voz":true}');
  return dir;
}

const NOW = new Date(2026, 9, 5, 3, 10);

describe('verificación de copias', () => {
  it('la copia recién hecha verifica: manifiesto, hashes y bases sanas', () => {
    const dir = stateWithData();
    const r = runBackup({ stateDir: dir, now: NOW });
    expect(r.verified.databases).toContain('memory.db');
    expect(r.verified.files).toBeGreaterThanOrEqual(3);
    expect(existsSync(join(r.dir, 'manifiesto.json'))).toBe(true);
    const v = verifyBackup(r.dir);
    expect(v.ok).toBe(true);
    expect(v.problems).toEqual([]);
  });

  it('un byte cambiado tras la copia se detecta', () => {
    const dir = stateWithData();
    const r = runBackup({ stateDir: dir, now: NOW });
    writeFileSync(join(r.dir, 'memory', 'a.md'), 'dato alterado');
    const v = verifyBackup(r.dir);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('memory/a.md');
  });

  it('un fichero borrado de la copia se detecta', () => {
    const dir = stateWithData();
    const r = runBackup({ stateDir: dir, now: NOW });
    rmSync(join(r.dir, 'ajustes.json'));
    const v = verifyBackup(r.dir);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('falta ajustes.json');
  });

  it('una base corrupta no pasa integrity_check aunque el manifiesto cuadre', () => {
    const dir = stateWithData();
    const r = runBackup({ stateDir: dir, now: NOW });
    // Corromper y rehacer el manifiesto a mano: el hash cuadraría, la base no.
    writeFileSync(join(r.dir, 'memory.db'), Buffer.alloc(4096, 7));
    const manifest = JSON.parse(readFileSync(join(r.dir, 'manifiesto.json'), 'utf8'));
    for (const f of manifest.files)
      if (f.path === 'memory.db') {
        const bytes = readFileSync(join(r.dir, 'memory.db'));
        f.size = bytes.length;
        f.sha256 = createHash('sha256').update(bytes).digest('hex');
      }
    writeFileSync(join(r.dir, 'manifiesto.json'), JSON.stringify(manifest));
    const v = verifyBackup(r.dir);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('memory.db');
  });

  it('restaurar una copia que no verifica se niega sin tocar el estado', () => {
    const dir = stateWithData();
    const r = runBackup({ stateDir: dir, now: NOW });
    writeFileSync(join(r.dir, 'memory', 'a.md'), 'alterado');
    writeFileSync(join(dir, 'memory', 'a.md'), 'original intacto');
    expect(() => restoreBackup({ stateDir: dir, date: 'ultima' })).toThrow(/no verifica/);
    expect(readFileSync(join(dir, 'memory', 'a.md'), 'utf8')).toBe('original intacto');
  });

  it('el manifiesto no se restaura al estado', () => {
    const dir = stateWithData();
    runBackup({ stateDir: dir, now: NOW });
    const r = restoreBackup({ stateDir: dir, date: 'ultima' });
    expect(r.restored).not.toContain('manifiesto.json');
    expect(existsSync(join(dir, 'manifiesto.json'))).toBe(false);
  });

  it('cifrada: manifiesto hermano solo con copia.enc; con clave mira dentro, sin clave no finge', () => {
    const dir = stateWithData();
    const passphrase = 'frase-larga-de-prueba-1234';
    const r = runBackup({ stateDir: dir, now: NOW, passphrase });
    expect(r.encrypted).toBe(true);
    expect(r.verified.databases).toContain('memory.db');
    const sibling = `${r.dir}.manifiesto.json`;
    expect(existsSync(sibling)).toBe(true);
    const manifest = JSON.parse(readFileSync(sibling, 'utf8'));
    expect(manifest.files.map((f: { path: string }) => f.path)).toEqual(['copia.enc']);
    const sinClave = verifyBackup(r.dir);
    expect(sinClave.ok).toBe(true);
    expect(sinClave.databasesChecked).toEqual([]);
    const conClave = verifyBackup(r.dir, { passphrase });
    expect(conClave.ok).toBe(true);
    expect(conClave.databasesChecked).toContain('memory.db');
    const claveMala = verifyBackup(r.dir, { passphrase: 'otra-frase-distinta-9999' });
    expect(claveMala.ok).toBe(false);
  });
});
