import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DeviceRegistry,
  dispositivosEnabled,
  openDeviceRegistry,
  PAIRING_MAX_ATTEMPTS,
  PAIRING_TTL_MS,
} from '../src/dispositivos/registro.js';

function registryFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'pa-dispositivos-')), 'dispositivos.json');
}

describe('marco de dispositivos emparejados', () => {
  it('viene apagado: sin PA_DISPOSITIVOS no se abre registro', () => {
    expect(dispositivosEnabled({})).toBe(false);
    expect(dispositivosEnabled({ PA_DISPOSITIVOS: 'raro' })).toBe(false);
    expect(openDeviceRegistry(registryFile(), {})).toBeNull();
    expect(openDeviceRegistry(registryFile(), { PA_DISPOSITIVOS: '1' })).not.toBeNull();
  });

  it('empareja con código de un solo uso y autentica con el secreto', () => {
    const file = registryFile();
    let now = 1_000_000;
    const registry = new DeviceRegistry(file, { now: () => now });
    const { code, expiresAt } = registry.beginPairing(['avisos', 'voz']);
    expect(code).toMatch(/^\d{3}-\d{3}$/);
    expect(expiresAt).toBe(now + PAIRING_TTL_MS);

    const confirmed = registry.confirmPairing(code, { name: 'Móvil', kind: 'movil' });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.device.capabilities).toEqual(['avisos', 'voz']);
    expect(confirmed.device).not.toHaveProperty('secretHash');

    // El código ya no sirve una segunda vez.
    expect(registry.confirmPairing(code, { name: 'Otro', kind: 'otro' })).toEqual({
      ok: false,
      reason: 'sin-emparejamiento',
    });

    now += 60_000;
    const authed = registry.authenticate(confirmed.device.id, confirmed.secret);
    expect(authed?.name).toBe('Móvil');
    expect(authed?.lastSeenAt).toBe(now);
    expect(registry.authenticate(confirmed.device.id, 'secreto-mal')).toBeNull();
    expect(registry.authenticate('no-existe', confirmed.secret)).toBeNull();

    // Capacidades explícitas: avisos sí, control no.
    expect(registry.authorize(confirmed.device.id, confirmed.secret, 'avisos')).not.toBeNull();
    expect(registry.authorize(confirmed.device.id, confirmed.secret, 'control')).toBeNull();

    // En disco no hay ni código ni secreto en claro.
    const onDisk = readFileSync(file, 'utf8');
    expect(onDisk).not.toContain(confirmed.secret);
    expect(onDisk).not.toContain(code.replace('-', ''));
  });

  it('el código caduca y se quema tras los intentos', () => {
    let now = 5_000_000;
    const registry = new DeviceRegistry(registryFile(), { now: () => now });
    const first = registry.beginPairing(['avisos']);
    now += PAIRING_TTL_MS + 1;
    expect(registry.confirmPairing(first.code, { name: 'X', kind: 'otro' })).toEqual({
      ok: false,
      reason: 'caducado',
    });

    const second = registry.beginPairing(['avisos']);
    const wrong = second.code === '000-000' ? '111-111' : '000-000';
    for (let i = 1; i < PAIRING_MAX_ATTEMPTS; i++) {
      expect(registry.confirmPairing(wrong, { name: 'X', kind: 'otro' })).toEqual({
        ok: false,
        reason: 'codigo-incorrecto',
      });
    }
    expect(registry.confirmPairing(wrong, { name: 'X', kind: 'otro' })).toEqual({
      ok: false,
      reason: 'demasiados-intentos',
    });
    // Quemado: ni el código bueno vale ya.
    expect(registry.confirmPairing(second.code, { name: 'X', kind: 'otro' })).toEqual({
      ok: false,
      reason: 'sin-emparejamiento',
    });
  });

  it('revocar corta la autenticación al instante y persiste', () => {
    const file = registryFile();
    const registry = new DeviceRegistry(file);
    const { code } = registry.beginPairing(['voz']);
    const confirmed = registry.confirmPairing(code, { name: 'Reloj', kind: 'reloj' });
    if (!confirmed.ok) throw new Error('emparejamiento falló');
    expect(registry.active()).toHaveLength(1);
    expect(registry.revoke(confirmed.device.id)).toBe(true);
    expect(registry.revoke(confirmed.device.id)).toBe(false);
    expect(registry.authenticate(confirmed.device.id, confirmed.secret)).toBeNull();
    expect(registry.active()).toHaveLength(0);
    expect(registry.list()).toHaveLength(1);

    const reopened = new DeviceRegistry(file);
    expect(reopened.authenticate(confirmed.device.id, confirmed.secret)).toBeNull();
    expect(reopened.list()[0]?.revokedAt).not.toBeNull();
  });

  it('revocar desde otro proceso corta la autenticación en este (sin resucitar al guardar)', () => {
    const file = registryFile();
    const daemon = new DeviceRegistry(file);
    const { code } = daemon.beginPairing(['avisos']);
    const confirmed = daemon.confirmPairing(code, { name: 'Móvil', kind: 'movil' });
    if (!confirmed.ok) throw new Error('emparejamiento');
    expect(daemon.authenticate(confirmed.device.id, confirmed.secret)).not.toBeNull();

    // La CLI es otro proceso sobre el mismo fichero: revoca ahí.
    const cli = new DeviceRegistry(file);
    expect(cli.revoke(confirmed.device.id)).toBe(true);

    // El daemon, con su copia vieja en memoria, ya no autentica…
    expect(daemon.authenticate(confirmed.device.id, confirmed.secret)).toBeNull();
    expect(daemon.authorize(confirmed.device.id, confirmed.secret, 'avisos')).toBeNull();
    // …y un guardado suyo posterior no resucita al revocado.
    daemon.beginPairing(['voz']);
    expect(new DeviceRegistry(file).list()[0]?.revokedAt).not.toBeNull();
  });

  it('un registro corrupto se aparta y no autentica a nadie', () => {
    const file = registryFile();
    writeFileSync(file, '{esto no es json');
    const registry = new DeviceRegistry(file, { now: () => 42 });
    expect(registry.recoveredFromCorruption).toBe(true);
    expect(registry.list()).toEqual([]);
    expect(readFileSync(`${file}.corrupto-42`, 'utf8')).toContain('esto no es json');
  });
});
