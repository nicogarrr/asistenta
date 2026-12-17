import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  conDiarioRecuperacion,
  diarioDelEstado,
  RECOVERY_JOURNAL_FILE,
  RecoveryJournal,
} from '../src/recuperacion/journal.js';
import { watchdogJournal } from '../src/recuperacion/reanudar.js';
import { avatarEstado } from '../src/webui/avatar-estado.js';
import { renderManifest } from '../src/webui/page.js';

function estadoTmp(): string {
  return mkdtempSync(join(tmpdir(), 'pa-r4-'));
}

describe('avatar persistido en servidor (duplicados R3)', () => {
  it('sin elección manda PA_AVATAR_*; guardada, manda la elección y el manifest la sigue', () => {
    const dir = estadoTmp();
    const estado = avatarEstado(dir);
    expect(estado.leer()).toBeNull();
    expect(estado.servidor({ PA_AVATAR_NOMBRE: 'Env' }).nombre).toBe('Env');
    const guardado = estado.guardar({
      nombre: 'Luna',
      estilo: 'emoji',
      emoji: '🦉',
      color: 'rosa',
    });
    expect(guardado.nombre).toBe('Luna');
    expect(estado.servidor({ PA_AVATAR_NOMBRE: 'Env' }).nombre).toBe('Luna');
    expect(renderManifest(estado.servidor())).toContain('Luna');
    expect(statSync(join(dir, 'avatar.json')).mode & 0o777).toBe(0o600);
  });

  it('valores fuera de las listas cerradas se normalizan; fichero roto = entorno', () => {
    const dir = estadoTmp();
    const estado = avatarEstado(dir);
    const g = estado.guardar({
      nombre: '<script>x</script>',
      estilo: 'raro',
      emoji: '💣',
      color: 'x',
    });
    expect(g.nombre).not.toContain('<');
    expect(g.estilo).toBe('orbe');
    expect(g.emoji).toBe('✨');
    writeFileSync(join(dir, 'avatar.json'), '{roto');
    expect(estado.leer()).toBeNull();
    expect(estado.servidor({ PA_AVATAR_NOMBRE: 'Env' }).nombre).toBe('Env');
  });
});

describe('diario de recuperación: rutinas y watchdog (huérfanos R3)', () => {
  it('con PA_RECUPERACION apagado no se crea diario y el trabajo pasa directo', async () => {
    const dir = estadoTmp();
    expect(diarioDelEstado(dir, {})).toBeNull();
    const out = await conDiarioRecuperacion(null, { id: 'x', detail: 'x' }, async () => 7);
    expect(out).toBe(7);
    expect(existsSync(join(dir, RECOVERY_JOURNAL_FILE))).toBe(false);
  });

  it('inicio/fin y fallo quedan apuntados; el fallo se relanza', async () => {
    const dir = estadoTmp();
    const diario = diarioDelEstado(dir, { PA_RECUPERACION: '1' });
    expect(diario).not.toBeNull();
    await conDiarioRecuperacion(
      diario,
      { id: 'rutina-a-1', detail: 'rutina a', payload: { kind: 'rutina' } },
      async () => 'ok',
    );
    await expect(
      conDiarioRecuperacion(diario, { id: 'rutina-b-1', detail: 'rutina b' }, async () => {
        throw new Error('sin red');
      }),
    ).rejects.toThrow('sin red');
    const lineas = readFileSync(join(dir, RECOVERY_JOURNAL_FILE), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lineas.map((l) => `${l.id}:${l.kind}`)).toEqual([
      'rutina-a-1:inicio',
      'rutina-a-1:fin',
      'rutina-b-1:inicio',
      'rutina-b-1:fallo',
    ]);
    expect(lineas[3].detail).toContain('sin red');
  });

  it('el adaptador del watchdog escribe reinicio-watchdog en el mismo diario', () => {
    const dir = estadoTmp();
    const diario = new RecoveryJournal(join(dir, RECOVERY_JOURNAL_FILE));
    watchdogJournal(diario)({
      kind: 'reinicio',
      at: 123,
      reason: 'no estaba en marcha',
      staleMs: 0,
      restarts: 0,
      pid: null,
    });
    const [linea] = readFileSync(join(dir, RECOVERY_JOURNAL_FILE), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(linea.kind).toBe('reinicio-watchdog');
    expect(linea.detail).toContain('no estaba en marcha');
  });
});

describe('POST /api/avatar (HTTP real, con token)', () => {
  it('sin token 401; con token persiste y manifest/icono siguen la elección', async () => {
    const { startWebUi } = await import('../src/webui/server.js');
    const dir = estadoTmp();
    const servidor = await startWebUi(
      {
        token: 'token-r4',
        status: () => ({}),
        sessions: () => [],
        memory: () => [],
        auditVerify: () => ({ ok: true }),
        avatar: avatarEstado(dir),
      },
      { port: 0 },
    );
    try {
      const sin = await fetch(`${servidor.url}/api/avatar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre: 'Luna' }),
      });
      expect(sin.status).toBe(401);
      const con = await fetch(`${servidor.url}/api/avatar`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-r4', 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre: 'Luna', estilo: 'emoji', emoji: '🦉', color: 'rosa' }),
      });
      expect(con.status).toBe(200);
      const manifest = await (await fetch(`${servidor.url}/manifest.webmanifest`)).text();
      expect(manifest).toContain('Luna');
      const pagina = await (await fetch(`${servidor.url}/`)).text();
      expect(pagina).toContain('Luna');
    } finally {
      await servidor.close();
    }
  });
});
