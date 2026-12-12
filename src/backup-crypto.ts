import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

/**
 * Copia cifrada (PA_BACKUP_CIFRADO=1, apagado por defecto).
 *
 * La copia diaria en claro, espejada a una carpeta sincronizada
 * (PA_BACKUP_MIRROR), sube el historial personal entero a un tercero en
 * texto plano. Con el flag encendido, la carpeta del día contiene un único
 * `copia.enc`: AES-256-GCM con clave derivada por scrypt de la frase del
 * vault (`backup:clave`, nunca en .env ni en el repo). El espejo replica el
 * cifrado tal cual. Sin flag, todo sigue como hoy (copia en claro, y las
 * copias viejas en claro se siguen pudiendo restaurar).
 *
 * Formato: cabecera JSON en claro (solo parámetros: sal, IV, coste scrypt)
 * + `\n` + cifrado de gzip(archivo propio: por fichero, ruta y bytes con
 * longitud). GCM autentica: clave equivocada o un byte tocado = error antes
 * de tocar el estado. Las rutas del archivo se validan al desempaquetar
 * (nada de `..` ni absolutas: una copia manipulada no escribe fuera).
 *
 * Límite conocido: al crearla, el contenido pasa un momento en claro por la
 * carpeta temporal de copias del mismo disco (igual que el estado mismo);
 * lo que sale a espejo/nube va cifrado.
 */
export const BACKUP_ENCRYPTED_FILE = 'copia.enc';
export const BACKUP_PASSPHRASE_KEY = 'backup:clave';
export const BACKUP_PASSPHRASE_MIN_LENGTH = 16;

export function backupEncryptionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.PA_BACKUP_CIFRADO ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'si' || raw === 'sí' || raw === 'on';
}

interface Header {
  v: 1;
  kdf: 'scrypt';
  n: number;
  r: number;
  p: number;
  salt: string;
  iv: string;
  tag: string;
}

const SCRYPT = { n: 16384, r: 8, p: 1 } as const;

function deriveKey(passphrase: string, salt: Buffer, n: number, r: number, p: number): Buffer {
  return scryptSync(passphrase, salt, 32, { N: n, r, p, maxmem: 64 * 1024 * 1024 });
}

function packDir(dir: string): Buffer {
  const chunks: Buffer[] = [];
  const walk = (cur: string): void => {
    for (const name of readdirSync(cur).sort()) {
      const full = join(cur, name);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        const rel = relative(dir, full).split(sep).join('/');
        const data = readFileSync(full);
        const head = Buffer.alloc(8);
        head.writeUInt32BE(Buffer.byteLength(rel), 0);
        head.writeUInt32BE(data.length, 4);
        chunks.push(head, Buffer.from(rel, 'utf8'), data);
      }
    }
  };
  walk(dir);
  return Buffer.concat(chunks);
}

function unpackTo(buf: Buffer, destDir: string): string[] {
  const written: string[] = [];
  let off = 0;
  while (off < buf.length) {
    if (off + 8 > buf.length) throw new Error('copia cifrada dañada');
    const pathLen = buf.readUInt32BE(off);
    const dataLen = buf.readUInt32BE(off + 4);
    off += 8;
    if (pathLen === 0 || pathLen > 1024 || off + pathLen + dataLen > buf.length) {
      throw new Error('copia cifrada dañada');
    }
    const rel = buf.subarray(off, off + pathLen).toString('utf8');
    off += pathLen;
    const data = buf.subarray(off, off + dataLen);
    off += dataLen;
    // Una copia manipulada no escribe fuera del destino.
    if (rel.startsWith('/') || rel.split('/').includes('..') || rel.includes('\\')) {
      throw new Error('copia cifrada con una ruta no válida');
    }
    const target = join(destDir, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data, { mode: 0o600 });
    written.push(rel);
  }
  return written;
}

/** Cifra el contenido de `plainDir` en `destDir/copia.enc`. */
export function encryptBackupDir(plainDir: string, destDir: string, passphrase: string): string {
  if (!passphrase || passphrase.length < BACKUP_PASSPHRASE_MIN_LENGTH) {
    throw new Error(
      `la clave de copia del vault (${BACKUP_PASSPHRASE_KEY}) debe tener ${BACKUP_PASSPHRASE_MIN_LENGTH}+ caracteres`,
    );
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(passphrase, salt, SCRYPT.n, SCRYPT.r, SCRYPT.p);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([
    cipher.update(gzipSync(packDir(plainDir))),
    cipher.final(),
  ]);
  const header: Header = {
    v: 1,
    kdf: 'scrypt',
    ...SCRYPT,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
  mkdirSync(destDir, { recursive: true });
  const file = join(destDir, BACKUP_ENCRYPTED_FILE);
  writeFileSync(file, Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), body]), {
    mode: 0o600,
  });
  return file;
}

export function isEncryptedBackupDir(dir: string): boolean {
  return existsSync(join(dir, BACKUP_ENCRYPTED_FILE));
}

/**
 * Descifra `backupDir/copia.enc` en `destDir` (que debe estar vacío o no
 * existir). Clave equivocada o copia tocada: lanza sin escribir nada útil
 * (el llamante descifra en temporal ANTES de tocar el estado).
 */
export function decryptBackupDir(backupDir: string, destDir: string, passphrase: string): string[] {
  const raw = readFileSync(join(backupDir, BACKUP_ENCRYPTED_FILE));
  const nl = raw.indexOf(0x0a);
  if (nl < 0 || nl > 4096) throw new Error('copia cifrada dañada');
  let header: Header;
  try {
    header = JSON.parse(raw.subarray(0, nl).toString('utf8')) as Header;
  } catch {
    throw new Error('copia cifrada dañada');
  }
  if (header.v !== 1 || header.kdf !== 'scrypt') throw new Error('copia cifrada no soportada');
  const key = deriveKey(
    passphrase,
    Buffer.from(header.salt, 'base64'),
    header.n,
    header.r,
    header.p,
  );
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(header.tag, 'base64'));
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(raw.subarray(nl + 1)), decipher.final()]);
  } catch {
    throw new Error(
      `no he podido abrir la copia cifrada: clave (${BACKUP_PASSPHRASE_KEY} del vault) equivocada o copia dañada`,
    );
  }
  mkdirSync(destDir, { recursive: true });
  return unpackTo(gunzipSync(plain), destDir);
}
