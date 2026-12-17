import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { decryptBackupDir, isEncryptedBackupDir } from './backup-crypto.js';
import { loadDatabaseSync } from './sqlite.js';

/**
 * Verificación de copias: una copia que nunca se ha abierto no es una copia,
 * es una esperanza. Hasta ahora `runBackup` cerraba la carpeta y nadie
 * comprobaba que las bases abrieran, que los JSON parsearan ni que los
 * bytes siguieran siendo los escritos (bit-rot, disco a medias, copia
 * truncada): el fallo se descubría el día de restaurar, cuando ya no hay
 * arreglo.
 *
 * Cada copia lleva manifiesto SHA-256 por fichero (`manifiesto.json` dentro
 * de la copia en claro; si va cifrada, hermano `<fecha>.manifiesto.json`
 * solo con el hash de `copia.enc`, sin filtrar nombres ni tamaños de
 * dentro). Verificar = hashes cuadran + `PRAGMA integrity_check` en cada
 * base + cada JSON parsea. En cifrada con clave se descifra a temporal y
 * se comprueba igual (el GCM ya autentica; esto prueba que dentro hay
 * bases sanas, no solo bytes auténticos).
 *
 * Detecta corrupción y truncado, no a un atacante que reescriba fichero y
 * manifiesto a la vez: para eso haría falta firma con clave fuera del
 * disco, declarado como límite.
 */

export const BACKUP_MANIFEST_NAME = 'manifiesto.json';

export interface BackupManifestEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface BackupManifest {
  version: 1;
  createdAt: string;
  encrypted: boolean;
  files: BackupManifestEntry[];
}

export interface BackupVerifyResult {
  ok: boolean;
  dir: string;
  encrypted: boolean;
  /** Ficheros comprobados contra el manifiesto (0 si no había manifiesto). */
  filesChecked: number;
  /** Bases que pasaron integrity_check. */
  databasesChecked: string[];
  /** Problemas en castellano llano, uno por línea. Vacío si ok. */
  problems: string[];
  /** true si no había manifiesto (copia anterior a esta verificación). */
  manifestMissing: boolean;
}

/** La copia se escribió pero no verifica: no cuenta como hecha. */
export class BackupVerifyError extends Error {
  readonly result: BackupVerifyResult;
  constructor(result: BackupVerifyResult) {
    super(`la copia ${result.dir} no verifica: ${result.problems.join('; ')}`);
    this.name = 'BackupVerifyError';
    this.result = result;
  }
}

/** Aviso al dueño cuando la copia de hoy no verifica. Nada de códigos. */
export function backupVerifyNotice(err: BackupVerifyError): string {
  const first = err.result.problems[0] ?? 'algo no cuadra';
  return `He hecho la copia de seguridad de hoy pero al comprobarla no cuadra (${first}). No la doy por buena y lo reintento en unos minutos; si se repite, ese disco puede estar fallando.`;
}

function walk(dir: string, base: string, out: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, base, out);
    else out.push(relative(base, full).split(sep).join('/'));
  }
}

function hashFile(full: string): { size: number; sha256: string } {
  const bytes = readFileSync(full);
  return { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export function buildManifest(dir: string, encrypted: boolean, now = new Date()): BackupManifest {
  const rels: string[] = [];
  walk(dir, dir, rels);
  const files = rels
    .filter((p) => p !== BACKUP_MANIFEST_NAME)
    .map((p) => ({ path: p, ...hashFile(join(dir, p)) }));
  return { version: 1, createdAt: now.toISOString(), encrypted, files };
}

/** Dónde va el manifiesto de una copia: dentro si va en claro, hermano si cifrada. */
export function manifestPathFor(dir: string, encrypted: boolean): string {
  return encrypted ? `${dir}.manifiesto.json` : join(dir, BACKUP_MANIFEST_NAME);
}

export function writeManifest(dir: string, encrypted: boolean, now = new Date()): BackupManifest {
  const manifest = buildManifest(dir, encrypted, now);
  writeFileSync(manifestPathFor(dir, encrypted), `${JSON.stringify(manifest, null, 1)}\n`);
  return manifest;
}

function checkPlainContents(dir: string, problems: string[]): string[] {
  const rels: string[] = [];
  walk(dir, dir, rels);
  const databases: string[] = [];
  for (const rel of rels) {
    const full = join(dir, rel);
    if (/\.(db|sqlite)$/.test(rel)) {
      try {
        const DatabaseSync = loadDatabaseSync();
        const db = new DatabaseSync(full, { readOnly: true });
        try {
          const row = db.prepare('PRAGMA integrity_check').get() as
            | Record<string, unknown>
            | undefined;
          const verdict = row ? String(Object.values(row)[0]) : 'sin respuesta';
          if (verdict !== 'ok') problems.push(`la base ${rel} está dañada (${verdict})`);
          else databases.push(rel);
        } finally {
          db.close();
        }
      } catch {
        problems.push(`la base ${rel} no se puede abrir`);
      }
    } else if (rel.endsWith('.json') && rel !== BACKUP_MANIFEST_NAME) {
      try {
        JSON.parse(readFileSync(full, 'utf8'));
      } catch {
        problems.push(`el fichero ${rel} no es JSON válido`);
      }
    }
  }
  return databases;
}

export function verifyBackup(dir: string, opts: { passphrase?: string } = {}): BackupVerifyResult {
  const problems: string[] = [];
  if (!existsSync(dir)) {
    return {
      ok: false,
      dir,
      encrypted: false,
      filesChecked: 0,
      databasesChecked: [],
      problems: ['esa copia no existe'],
      manifestMissing: true,
    };
  }
  const encrypted = isEncryptedBackupDir(dir);
  const mpath = manifestPathFor(dir, encrypted);
  let manifest: BackupManifest | null = null;
  if (existsSync(mpath)) {
    try {
      manifest = JSON.parse(readFileSync(mpath, 'utf8')) as BackupManifest;
    } catch {
      problems.push('el manifiesto de la copia está dañado');
    }
  }
  let filesChecked = 0;
  if (manifest) {
    const seen = new Set<string>();
    for (const entry of manifest.files) {
      seen.add(entry.path);
      const full = join(dir, entry.path);
      if (!existsSync(full)) {
        problems.push(`falta ${entry.path} en la copia`);
        continue;
      }
      const now = hashFile(full);
      if (now.size !== entry.size || now.sha256 !== entry.sha256)
        problems.push(`${entry.path} ha cambiado desde que se hizo la copia`);
      else filesChecked++;
    }
    const rels: string[] = [];
    walk(dir, dir, rels);
    for (const rel of rels)
      if (rel !== BACKUP_MANIFEST_NAME && !seen.has(rel))
        problems.push(`${rel} está en la copia pero no en su manifiesto`);
  }

  let databasesChecked: string[] = [];
  if (!encrypted) {
    databasesChecked = checkPlainContents(dir, problems);
  } else if (opts.passphrase) {
    const staging = mkdtempSync(join(tmpdir(), 'pa-verificar-'));
    try {
      decryptBackupDir(dir, staging, opts.passphrase);
      databasesChecked = checkPlainContents(staging, problems);
    } catch {
      problems.push('la copia cifrada no se puede descifrar con la clave del vault');
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  // Cifrada sin clave: solo el hash de copia.enc (declarado en el resultado
  // vía databasesChecked vacío); no se finge haber mirado dentro.
  return {
    ok: problems.length === 0,
    dir,
    encrypted,
    filesChecked,
    databasesChecked,
    problems,
    manifestMissing: !manifest,
  };
}
