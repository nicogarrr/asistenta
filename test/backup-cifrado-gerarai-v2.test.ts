import { createHmac } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fetchGerarAiResumen } from '../src/alerts/gerarai-resumen.js';
import { geraraiLecturaV2Enabled, signGerarAiReadProof } from '../src/alerts/link-gerarai.js';
import { runBackup } from '../src/backup.js';
import { backupEncryptionEnabled } from '../src/backup-crypto.js';
import { restoreBackup } from '../src/backup-restore.js';
import {
  fetchGerarAiCartera,
  fetchGerarAiTesis,
  type GerarAiFetch,
  geraraiClientConfig,
} from '../src/gerarai/client.js';

const LINK = 'l'.repeat(40);
const LECTURA = 'r'.repeat(40);
const BASE = 'https://gerar.example.com';
const NOW = 1_700_000_000_000;
const CLAVE = 'frase-de-copia-suficientemente-larga';

describe('GerarAI lectura v2 (flag apagado por defecto)', () => {
  it('sin flag, v1 con el secreto de /link como hasta hoy', () => {
    expect(geraraiLecturaV2Enabled({})).toBe(false);
    expect(geraraiLecturaV2Enabled({ PA_GERARAI_LECTURA_V2: '0' })).toBe(false);
    expect(geraraiClientConfig(BASE, LINK, { v2: false })).toEqual({
      baseUrl: BASE,
      secret: LINK,
    });
  });

  it('con v2 exige el secreto de lectura separado; el de /link no sirve', () => {
    expect(geraraiClientConfig(BASE, LINK, { v2: true })).toBeNull();
    expect(geraraiClientConfig(BASE, LINK, { v2: true, lecturaSecret: 'corto' })).toBeNull();
    expect(geraraiClientConfig(BASE, LINK, { v2: true, lecturaSecret: LECTURA })).toEqual({
      baseUrl: BASE,
      secret: LECTURA,
      signing: 'v2',
    });
  });

  it('la firma v2 ata método y ruta: no vale para otro endpoint', async () => {
    const sigs: string[] = [];
    const fetch: GerarAiFetch = async (_url, init) => {
      sigs.push(init.headers['x-asistenta-signature'] ?? '');
      return {
        ok: true,
        status: 200,
        json: async () => ({ version: 1, tesis: [], posiciones: [] }),
      };
    };
    const config = geraraiClientConfig(BASE, LINK, { v2: true, lecturaSecret: LECTURA });
    if (!config) throw new Error('config');
    await fetchGerarAiTesis({ config, fetch, nowMs: () => NOW });
    await fetchGerarAiCartera({ config, fetch, nowMs: () => NOW });
    expect(sigs[0]).toBe(
      createHmac('sha256', LECTURA).update('1700000000.GET./api/asistenta/tesis.').digest('hex'),
    );
    expect(sigs[0]).toBe(
      signGerarAiReadProof(LECTURA, '1700000000', 'GET', '/api/asistenta/tesis'),
    );
    expect(sigs[1]).not.toBe(sigs[0]);
  });

  it('el resumen firma v2 solo con el flag', async () => {
    const sigs: string[] = [];
    const fetch = async (_url: string, init: { headers: Record<string, string> }) => {
      sigs.push(init.headers['x-asistenta-signature'] ?? '');
      return { ok: true, status: 200, json: async () => ({ version: 1, items: [] }) };
    };
    await fetchGerarAiResumen({
      baseUrl: BASE,
      secret: LECTURA,
      fetch,
      nowMs: () => NOW,
      v2: true,
    });
    expect(sigs[0]).toBe(
      createHmac('sha256', LECTURA).update('1700000000.GET./api/asistenta/resumen.').digest('hex'),
    );
  });
});

function stateWithMarker(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bkc-'));
  mkdirSync(join(dir, 'memory'));
  writeFileSync(join(dir, 'memory', 'a.md'), 'MARCA-PRIVADA-12345');
  writeFileSync(join(dir, 'tareas.json'), '{"x":1}');
  return dir;
}

describe('backups cifrados (PA_BACKUP_CIFRADO, apagado por defecto)', () => {
  it('flag apagado por defecto', () => {
    expect(backupEncryptionEnabled({})).toBe(false);
    expect(backupEncryptionEnabled({ PA_BACKUP_CIFRADO: '1' })).toBe(true);
  });

  it('ida y vuelta: cifra, el espejo va cifrado y restaura el contenido', () => {
    const dir = stateWithMarker();
    const mirror = mkdtempSync(join(tmpdir(), 'bkm-'));
    const r = runBackup({
      stateDir: dir,
      mirrorDir: mirror,
      passphrase: CLAVE,
      now: new Date(2026, 9, 5, 3, 10),
    });
    expect(r.encrypted).toBe(true);
    expect(readdirSync(r.dir)).toEqual(['copia.enc']);
    const blob = readFileSync(join(r.dir, 'copia.enc'));
    expect(blob.includes(Buffer.from('MARCA-PRIVADA-12345'))).toBe(false);
    expect(readdirSync(join(mirror, '2026-10-05'))).toEqual(['copia.enc']);

    // Dañar el estado y restaurar desde la copia cifrada.
    writeFileSync(join(dir, 'memory', 'a.md'), 'roto');
    const res = restoreBackup({ stateDir: dir, date: 'ultima', passphrase: CLAVE });
    expect(res.restored).toContain('memory');
    expect(readFileSync(join(dir, 'memory', 'a.md'), 'utf8')).toBe('MARCA-PRIVADA-12345');
  });

  it('clave equivocada o ausente: error y estado intacto', () => {
    const dir = stateWithMarker();
    runBackup({ stateDir: dir, passphrase: CLAVE, now: new Date(2026, 9, 5, 3, 10) });
    writeFileSync(join(dir, 'memory', 'a.md'), 'actual');
    expect(() => restoreBackup({ stateDir: dir, passphrase: 'otra-clave-distinta-larga' })).toThrow(
      /copia cifrada/,
    );
    expect(() => restoreBackup({ stateDir: dir })).toThrow(/está cifrada/);
    expect(readFileSync(join(dir, 'memory', 'a.md'), 'utf8')).toBe('actual');
    // Sin temporales de restauración olvidados.
    expect(readdirSync(join(dir, 'backups')).filter((n) => n.startsWith('.restaurar'))).toEqual([]);
  });

  it('una copia en claro antigua se sigue restaurando sin clave', () => {
    const dir = stateWithMarker();
    const r = runBackup({ stateDir: dir, now: new Date(2026, 9, 5, 3, 10) });
    expect(r.encrypted).toBe(false);
    expect(existsSync(join(r.dir, 'memory', 'a.md'))).toBe(true);
    writeFileSync(join(dir, 'memory', 'a.md'), 'roto');
    restoreBackup({ stateDir: dir, date: 'ultima' });
    expect(readFileSync(join(dir, 'memory', 'a.md'), 'utf8')).toBe('MARCA-PRIVADA-12345');
  });

  it('clave corta: la copia falla, no cae a claro', () => {
    const dir = stateWithMarker();
    expect(() =>
      runBackup({ stateDir: dir, passphrase: 'corta', now: new Date(2026, 9, 5, 3, 10) }),
    ).toThrow(/16\+/);
    expect(existsSync(join(dir, 'backups', '2026-10-05'))).toBe(false);
  });
});
