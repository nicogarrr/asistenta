import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DeviceRegistry } from '../src/dispositivos/registro.js';
import { huerfanosCommand } from '../src/daemon/huerfanos-wiring.js';
import {
  multiusuarioEnabled,
  openRegistroUsuarios,
  RegistroUsuarios,
  rolPuede,
  SCOPES_POR_ROL,
} from '../src/usuarios/roles.js';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'pa-usuarios-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('multiusuario roles/scopes', () => {
  it('apagado salvo PA_MULTIUSUARIO=1 exacto', () => {
    expect(multiusuarioEnabled({})).toBe(false);
    expect(multiusuarioEnabled({ PA_MULTIUSUARIO: 'true' })).toBe(false);
    expect(multiusuarioEnabled({ PA_MULTIUSUARIO: '1' })).toBe(true);
    expect(openRegistroUsuarios(join(tmp(), 'u.json'), {})).toBeNull();
  });

  it('mínimo privilegio por rol', () => {
    expect(rolPuede('invitado', 'control')).toBe(false);
    expect(rolPuede('miembro', 'admin:usuarios')).toBe(false);
    expect(rolPuede('admin', 'admin:usuarios')).toBe(false);
    expect(rolPuede('dueno', 'admin:usuarios')).toBe(true);
    expect(SCOPES_POR_ROL.invitado).toEqual(['chat', 'avisos']);
  });

  it('primer dueño solo con registro vacío; token hasheado en disco', () => {
    const file = join(tmp(), 'usuarios.json');
    const registro = new RegistroUsuarios(file);
    const creado = registro.crearDueno('Ana');
    expect(creado?.usuario.rol).toBe('dueno');
    expect(registro.crearDueno('Otro')).toBeNull();
    const enDisco = readFileSync(file, 'utf8');
    expect(enDisco).not.toContain(creado?.token ?? 'sin-token');
    expect(registro.autenticar(creado?.usuario.id ?? '', creado?.token ?? '')?.nombre).toBe('Ana');
    expect(registro.autenticar(creado?.usuario.id ?? '', 'token-malo')).toBeNull();
  });

  it('invitación de un solo uso con scopes recortados, nunca ampliados', () => {
    const registro = new RegistroUsuarios(join(tmp(), 'usuarios.json'));
    const dueno = registro.crearDueno('Ana');
    const invitacion = registro.invitar(dueno?.usuario.id ?? '', 'miembro', [
      'chat',
      'control',
      'admin:usuarios',
    ]);
    expect(invitacion?.scopes).toEqual(['chat']);
    const canje = registro.canjear(invitacion?.codigo ?? '', 'Luis');
    expect(canje.ok).toBe(true);
    if (canje.ok) {
      expect(canje.usuario.rol).toBe('miembro');
      expect(registro.puede(canje.usuario.id, 'chat')).toBe(true);
      expect(registro.puede(canje.usuario.id, 'control')).toBe(false);
    }
    // Un solo uso: el mismo código ya no canjea.
    expect(registro.canjear(invitacion?.codigo ?? '', 'Eva').ok).toBe(false);
  });

  it('admin no invita admins ni revoca dueños; la casa no se queda sin dueño', () => {
    const registro = new RegistroUsuarios(join(tmp(), 'usuarios.json'));
    const dueno = registro.crearDueno('Ana');
    const duenoId = dueno?.usuario.id ?? '';
    const invAdmin = registro.invitar(duenoId, 'admin');
    const canjeAdmin = registro.canjear(invAdmin?.codigo ?? '', 'Admin');
    expect(canjeAdmin.ok).toBe(true);
    const adminId = canjeAdmin.ok ? canjeAdmin.usuario.id : '';
    expect(registro.invitar(adminId, 'admin')).toBeNull();
    expect(registro.invitar(adminId, 'miembro')).not.toBeNull();
    expect(registro.revocar(adminId, duenoId)).toBe(false);
    expect(registro.revocar(duenoId, duenoId)).toBe(false);
    expect(registro.cambiarRol(duenoId, duenoId, 'miembro')).toBe(false);
    expect(registro.cambiarRol(adminId, adminId, 'dueno')).toBe(false);
  });

  it('memoria aislada: admin no lee la de otro, el dueño sí', () => {
    const registro = new RegistroUsuarios(join(tmp(), 'usuarios.json'));
    const dueno = registro.crearDueno('Ana');
    const duenoId = dueno?.usuario.id ?? '';
    const inv = registro.invitar(duenoId, 'admin');
    const admin = registro.canjear(inv?.codigo ?? '', 'Admin');
    const adminId = admin.ok ? admin.usuario.id : '';
    expect(registro.puedeLeerScope(adminId, registro.scopeMemoria(adminId))).toBe(true);
    expect(registro.puedeLeerScope(adminId, registro.scopeMemoria(duenoId))).toBe(false);
    expect(registro.puedeLeerScope(duenoId, registro.scopeMemoria(adminId))).toBe(true);
  });

  it('dispositivo: usuario activo + vínculo + scope; revocar corta en el acto', () => {
    const dir = tmp();
    const registro = new RegistroUsuarios(join(dir, 'usuarios.json'));
    const dueno = registro.crearDueno('Ana');
    const duenoId = dueno?.usuario.id ?? '';
    const inv = registro.invitar(duenoId, 'invitado');
    const invitado = registro.canjear(inv?.codigo ?? '', 'Invitado');
    const invitadoId = invitado.ok ? invitado.usuario.id : '';

    const dispositivos = new DeviceRegistry(join(dir, 'dispositivos.json'));
    const { code } = dispositivos.beginPairing(['avisos', 'control'], {
      name: 'Móvil invitado',
      kind: 'movil',
      usuarioId: invitadoId,
    });
    const emparejado = dispositivos.confirmPairing(code, {
      name: 'Móvil invitado',
      kind: 'movil',
    });
    expect(emparejado.ok).toBe(true);
    const dispositivoId = emparejado.ok ? emparejado.device.id : '';
    expect(emparejado.ok && emparejado.device.usuarioId).toBe(invitadoId);
    expect(registro.vincularDispositivo(duenoId, invitadoId, dispositivoId)).toBe(true);
    // Invitado puede avisos, no control, aunque el aparato tenga la capacidad.
    expect(registro.autorizarDispositivo(invitadoId, dispositivoId, 'avisos')).not.toBeNull();
    expect(registro.autorizarDispositivo(invitadoId, dispositivoId, 'control')).toBeNull();
    expect(registro.revocar(duenoId, invitadoId)).toBe(true);
    expect(registro.autorizarDispositivo(invitadoId, dispositivoId, 'avisos')).toBeNull();
  });

  it('CLI pa usuarios tras el interruptor, sin fingir encendido', async () => {
    const dir = tmp();
    const lineas: string[] = [];
    const print = (l: string) => lineas.push(l);
    expect(await huerfanosCommand('usuarios', ['lista'], dir, { env: {}, print })).toBe(0);
    expect(lineas.join('\n')).toContain('apagado');
    lineas.length = 0;
    const env = { PA_MULTIUSUARIO: '1' };
    expect(await huerfanosCommand('usuarios', ['dueno', 'Ana'], dir, { env, print })).toBe(0);
    expect(lineas.join('\n')).toContain('Dueño «Ana» creado');
    lineas.length = 0;
    expect(await huerfanosCommand('usuarios', ['lista'], dir, { env, print })).toBe(0);
    expect(lineas.join('\n')).toContain('Ana (dueno)');
  });
});
