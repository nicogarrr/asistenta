import type { Dir, Dirent } from 'node:fs';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { findStaleStaging, runBackup, staleStagingNotice } from '../src/backup.js';

/**
 * Una copia interrumpida a medias (daemon parado, corte de luz) deja su carpeta
 * de montaje `<fecha>.tmp` / `<fecha>.enc.tmp`: la poda solo mira `<fecha>` y
 * `listBackups` la ignora, así que antes ni se veía. Ahora se DETECTA y se
 * reporta, pero nunca se borra: nombre y fecha no prueban abandono (otra
 * corrida lenta puede estar escribiéndola, o la creó otra herramienta).
 * El informe va acotado: total exacto solo si se enumeró entera, muestra de
 * hasta 5 nombres (sin rutas) e indicador de truncado.
 */

function stateWithData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bk-stale-'));
  const db = new DatabaseSync(join(dir, 'memory.db'));
  db.exec('CREATE TABLE t (v TEXT)');
  db.prepare('INSERT INTO t VALUES (?)').run('hola');
  db.close();
  return dir;
}

function plant(root: string, name: string): void {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'memory.db'), 'parcial a medias');
}

describe('montajes a medias de copias interrumpidas: detección acotada, sin borrado', () => {
  it('reporta los .tmp de días anteriores SIN borrar nada, y la copia queda hecha', () => {
    const dir = stateWithData();
    const root = join(dir, 'backups');
    plant(root, '2026-09-30.tmp');
    plant(root, '2026-10-01.enc.tmp');
    plant(root, 'antes-de-restaurar-2026-10-01');
    const r = runBackup({ stateDir: dir, now: new Date(2026, 10, 5, 3, 10) });
    expect(r.staleTmp).toEqual({
      count: 2,
      sample: ['2026-09-30.tmp', '2026-10-01.enc.tmp'],
      truncated: false,
    });
    // Reporte sin borrado: todo sigue donde estaba.
    expect(existsSync(join(root, '2026-09-30.tmp'))).toBe(true);
    expect(existsSync(join(root, '2026-10-01.enc.tmp'))).toBe(true);
    expect(existsSync(join(root, 'antes-de-restaurar-2026-10-01'))).toBe(true);
    // La copia de hoy se hizo y verificó igual que siempre.
    expect(readdirSync(root)).toContain('2026-11-05');
    expect(r.verified.files).toBeGreaterThan(0);
    expect(r.verified.databases).toContain('memory.db');
  });

  it('no reporta el .tmp de hoy ni nombres parecidos que no son montaje', () => {
    const dir = stateWithData();
    const root = join(dir, 'backups');
    plant(root, '2026-11-05.tmp');
    plant(root, '2026-10-01.tmp.bak');
    plant(root, 'notas.tmp');
    const r = runBackup({ stateDir: dir, now: new Date(2026, 10, 5, 3, 10) });
    expect(r.staleTmp).toEqual({ count: 0, sample: [], truncated: false });
    expect(existsSync(join(root, '2026-10-01.tmp.bak'))).toBe(true);
    expect(existsSync(join(root, 'notas.tmp'))).toBe(true);
    expect(readdirSync(root)).toContain('2026-11-05');
  });

  it('un symlink con nombre de montaje no se reporta ni se toca', () => {
    const dir = stateWithData();
    const root = join(dir, 'backups');
    const outside = mkdtempSync(join(tmpdir(), 'bk-stale-outside-'));
    writeFileSync(join(outside, 'datos.txt'), 'fuera del estado');
    mkdirSync(root, { recursive: true });
    symlinkSync(outside, join(root, '2026-10-01.tmp'), 'dir');
    const r = runBackup({ stateDir: dir, now: new Date(2026, 10, 5, 3, 10) });
    expect(r.staleTmp).toEqual({ count: 0, sample: [], truncated: false });
    expect(existsSync(join(outside, 'datos.txt'))).toBe(true);
    expect(readdirSync(root)).toContain('2026-11-05');
  });

  it('también reporta la raíz del espejo, sin borrar', () => {
    const dir = stateWithData();
    const mirror = mkdtempSync(join(tmpdir(), 'bk-stale-mirror-'));
    plant(mirror, '2026-10-02.tmp');
    const r = runBackup({ stateDir: dir, mirrorDir: mirror, now: new Date(2026, 10, 5, 3, 10) });
    expect(r.mirrorStaleTmp).toEqual({ count: 1, sample: ['2026-10-02.tmp'], truncated: false });
    expect(existsSync(join(mirror, '2026-10-02.tmp'))).toBe(true);
    expect(readdirSync(mirror)).toContain('2026-11-05');
    expect(r.mirrorDir).toBe(join(mirror, '2026-11-05'));
  });

  it('muestra acotada a 5 nombres con total exacto en carpeta grande', () => {
    const root = mkdtempSync(join(tmpdir(), 'bk-stale-big-'));
    for (let d = 1; d <= 28; d++) plant(root, `2026-09-${String(d).padStart(2, '0')}.tmp`);
    const r = findStaleStaging(root, '2026-11-05');
    expect(r.count).toBe(28);
    expect(r.sample).toHaveLength(5);
    expect(r.truncated).toBe(false);
    for (const name of r.sample) expect(name).not.toContain('/');
  });

  it('con el tope de enumeración, el total deja de ser exacto y se marca truncado', () => {
    const root = mkdtempSync(join(tmpdir(), 'bk-stale-cap-'));
    for (let d = 1; d <= 10; d++) plant(root, `2026-09-${String(d).padStart(2, '0')}.tmp`);
    const r = findStaleStaging(root, '2026-11-05', { maxEntries: 4 });
    expect(r.truncated).toBe(true);
    expect(r.count).toBeLessThanOrEqual(4);
    expect(r.sample.length).toBeLessThanOrEqual(5);
    // Sin truncado el total sí es exacto.
    expect(findStaleStaging(root, '2026-11-05').count).toBe(10);
  });

  it('truncado con cero vistos: el corte cae antes del primer montaje', () => {
    // Flujo inyectado determinista: primero una entrada que NO es montaje y
    // después un montaje; con tope 1 la enumeración corta sin ver ninguno.
    const entries = [fakeEntry('notas.tmp', false), fakeEntry('2026-09-01.tmp', true)];
    const r = findStaleStaging('donde-sea', '2026-11-05', {
      maxEntries: 1,
      openDir: fakeOpener(entries),
    });
    expect(r).toEqual({ count: 0, sample: [], truncated: true });
  });

  it('fallo al ABRIR: diagnóstico incompleto con count 0, sin lanzar ni rutas', () => {
    const r = findStaleStaging('donde-sea', '2026-11-05', {
      openDir: () => {
        throw Object.assign(new Error('permiso denegado en /ruta/secreta'), { code: 'EACCES' });
      },
    });
    expect(r).toEqual({ count: 0, sample: [], truncated: true, errorCode: 'EACCES' });
    expect(JSON.stringify(r)).not.toContain('/ruta/secreta');
    // Raíz inexistente real: mismo contrato.
    const real = findStaleStaging(join(tmpdir(), 'bk-stale-no-existe'), '2026-11-05');
    expect(real).toEqual({ count: 0, sample: [], truncated: true, errorCode: 'ENOENT' });
  });

  it('fallo al LEER a mitad: conserva lo visto, marcado incompleto', () => {
    const entries = [fakeEntry('2026-09-01.tmp', true), fakeEntry('2026-09-02.tmp', true)];
    const r = findStaleStaging('donde-sea', '2026-11-05', {
      openDir: fakeOpener(entries, { failReadAfter: 2 }),
    });
    expect(r.count).toBe(2);
    expect(r.sample).toEqual(['2026-09-01.tmp', '2026-09-02.tmp']);
    expect(r.truncated).toBe(true);
    expect(r.errorCode).toBe('EIO');
    expect(JSON.stringify(r)).not.toContain('donde-sea');
  });

  it('códigos de error acotados: patrón corto fijo o UNKNOWN', () => {
    const withCode = (code: unknown) =>
      findStaleStaging('donde-sea', '2026-11-05', {
        openDir: () => {
          throw Object.assign(new Error('x'), typeof code === 'string' ? { code } : { code });
        },
      }).errorCode;
    expect(withCode('EACCES')).toBe('EACCES');
    expect(withCode('ERROR_404_X')).toBe('ERROR_404_X');
    expect(withCode('eacces')).toBe('UNKNOWN'); // minúsculas: fuera del patrón
    expect(withCode(`E${'X'.repeat(40)}`)).toBe('UNKNOWN'); // demasiado largo
    expect(withCode(42)).toBe('UNKNOWN');
    expect(withCode(undefined)).toBe('UNKNOWN');
  });

  it('fallo al CERRAR tras una lectura limpia: se marca incompleto igualmente', () => {
    const entries = [fakeEntry('2026-09-01.tmp', true)];
    const r = findStaleStaging('donde-sea', '2026-11-05', {
      openDir: fakeOpener(entries, { failClose: true }),
    });
    expect(r.count).toBe(1);
    expect(r.truncated).toBe(true);
    expect(r.errorCode).toBe('EBADF');
  });
  it('el aviso del daemon salta con restos o con diagnóstico incompleto, aunque count sea 0', () => {
    const clean = { count: 0, sample: [], truncated: false };
    const failed = { count: 0, sample: [], truncated: true, errorCode: 'EACCES' };
    const leftovers = { count: 2, sample: ['2026-09-01.tmp', '2026-09-02.tmp'], truncated: false };
    // Todo limpio y exacto: sin aviso.
    expect(staleStagingNotice({ staleTmp: clean })).toBeNull();
    expect(staleStagingNotice({ staleTmp: clean, mirrorStaleTmp: clean })).toBeNull();
    // Escaneo local fallido sin ver nada: avisa igualmente (antes quedaba mudo).
    expect(staleStagingNotice({ staleTmp: failed })?.local.errorCode).toBe('EACCES');
    // Solo el espejo falló: también avisa.
    const mirrorOnly = staleStagingNotice({ staleTmp: clean, mirrorStaleTmp: failed });
    expect(mirrorOnly?.mirror?.truncated).toBe(true);
    // Restos reales en cualquiera de las dos raíces: avisa.
    expect(staleStagingNotice({ staleTmp: leftovers })?.local.count).toBe(2);
    expect(staleStagingNotice({ staleTmp: clean, mirrorStaleTmp: leftovers })?.mirror?.count).toBe(
      2,
    );
    // El aviso nunca lleva rutas: solo nombres, totales y códigos cortos.
    expect(
      JSON.stringify(staleStagingNotice({ staleTmp: failed, mirrorStaleTmp: leftovers })),
    ).not.toContain('/');
  });
});

function fakeEntry(name: string, isDir: boolean): Dirent {
  return {
    name,
    isDirectory: () => isDir,
    isSymbolicLink: () => false,
  } as unknown as Dirent;
}

/** Dir falso para inyectar flujos y fallos sin tocar el disco. */
function fakeOpener(
  entries: Dirent[],
  fail?: { failReadAfter?: number; failClose?: boolean },
): (root: string) => Dir {
  return () => {
    let reads = 0;
    return {
      readSync: () => {
        if (fail?.failReadAfter !== undefined && reads >= fail.failReadAfter) {
          throw Object.assign(new Error('fallo de lectura'), { code: 'EIO' });
        }
        return entries[reads++] ?? null;
      },
      closeSync: () => {
        if (fail?.failClose) throw Object.assign(new Error('fallo al cerrar'), { code: 'EBADF' });
      },
    } as unknown as Dir;
  };
}
