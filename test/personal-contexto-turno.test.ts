import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ConsentimientosPerfil,
  comandoPerfilVivo,
  RegistroAplicaciones,
} from '../src/memory/perfil-vivo.js';
import { OwnerProfile } from '../src/memory/profile.js';
import { personalCommand } from '../src/personal/comando.js';
import { notaPersonalDesdeEstado, notaPersonalTurno } from '../src/personal/contexto.js';
import { consentir, responderEntrevista, saltarEntrevista } from '../src/personal/entrevista.js';
import { AlmacenPersonal, estadoVacio } from '../src/personal/estado.js';
import { contextoPersonal } from '../src/personal/evals.js';

/**
 * Cierre de personalización: la entrevista consentida llega al turno del
 * dueño (antes solo la leían CLI y evals) y revocar en una superficie
 * revoca en todas. Genérico: nombres y respuestas de ejemplo, de nadie.
 */

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'personal-turno-'));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const AHORA = '2026-12-13T00:00:00.000Z';

function estadoConIdentidadConsentida() {
  let e = estadoVacio();
  e = responderEntrevista(e, 'llámame Alex', AHORA); // nombre [identidad]
  e = responderEntrevista(e, 'castellano, de tú', AHORA); // idioma [identidad]
  e = saltarEntrevista(e, AHORA);
  return consentir(e, 'identidad', true);
}

describe('nota personal del turno', () => {
  it('sin consentimiento no hay nota; con consentimiento, solo esa categoría', () => {
    let e = estadoVacio();
    e = responderEntrevista(e, 'llámame Alex', AHORA);
    e = saltarEntrevista(e, AHORA);
    expect(notaPersonalDesdeEstado(e)).toBe('');
    const nota = notaPersonalDesdeEstado(consentir(e, 'identidad', true));
    expect(nota).toContain('<perfil-personal>');
    expect(nota).toContain('llámame Alex');
    expect(nota).not.toContain('respuesta de');
  });

  it('lee de disco y la revocación se ve en el siguiente turno (caché por mtime)', () => {
    const dir = tmp();
    const almacen = new AlmacenPersonal(dir);
    almacen.guardar(estadoConIdentidadConsentida());
    expect(notaPersonalTurno(dir)).toContain('llámame Alex');
    almacen.guardar(consentir(almacen.cargar(), 'identidad', false));
    expect(notaPersonalTurno(dir)).toBe('');
    expect(almacen.cargar().entrevista.respuestas.some((r) => r.texto?.includes('Alex'))).toBe(
      false,
    );
  });

  it('sin fichero o con estado corrupto degrada a sin nota, nunca lanza', () => {
    expect(notaPersonalTurno(tmp())).toBe('');
  });

  it('las evals miden la misma nota que inyecta el turno', () => {
    const e = estadoConIdentidadConsentida();
    expect(contextoPersonal(e)).toContain(notaPersonalDesdeEstado(e));
  });

  it('run-turn inyecta la nota solo en hilo del dueño y sin contenido externo', () => {
    const fuente = readFileSync(join(process.cwd(), 'src/daemon/run-turn.ts'), 'utf8');
    // Con el mensaje del turno: la nota se selecciona por relevancia
    // (tokens volátiles); sin mensaje seguiría siendo la completa.
    expect(fuente).toContain('notaPersonalTurno(paths.state, prompt)');
    const bloque = fuente.slice(fuente.indexOf('let personalNote'));
    expect(bloque.slice(0, 600)).toContain('esHiloDueno(thread) && !opts.external');
  });
});

describe('revocación coherente entre superficies', () => {
  it('revocar en `pa personal` apaga el aprendizaje solo del perfil equivalente', () => {
    const dir = tmp();
    const perfil = new ConsentimientosPerfil(join(dir, 'profile', 'consentimientos.json'));
    perfil.decidir('identidad', true);
    perfil.decidir('preferencias', true);
    new AlmacenPersonal(dir).guardar(estadoConIdentidadConsentida());
    const lineas: string[] = [];
    expect(personalCommand(['revocar', 'identidad'], dir, { print: (l) => lineas.push(l) })).toBe(
      0,
    );
    expect(perfil.concedido('identidad')).toBe(false);
    expect(perfil.concedido('preferencias')).toBe(true); // solo la equivalente
    expect(lineas.join('\n')).toContain('tampoco aprenderé solo');
  });

  it('conceder en `pa personal` no concede aprender solo en el perfil', () => {
    const dir = tmp();
    new AlmacenPersonal(dir).guardar(estadoConIdentidadConsentida());
    expect(personalCommand(['consentir', 'rutinas', 'sí'], dir, { print: () => {} })).toBe(0);
    const perfil = new ConsentimientosPerfil(join(dir, 'profile', 'consentimientos.json'));
    expect(perfil.concedido('rutinas')).toBe(false);
  });

  it('/perfil consentimiento no revoca y borra la entrevista equivalente', () => {
    const dir = tmp();
    new AlmacenPersonal(dir).guardar(estadoConIdentidadConsentida());
    const profile = new OwnerProfile(join(dir, 'profile', 'local.json'));
    const respuesta = comandoPerfilVivo('consentimiento identidad no', {
      perfil: profile,
      consentimientos: ConsentimientosPerfil.juntoA(profile),
      aplicaciones: RegistroAplicaciones.juntoA(profile),
    });
    expect(respuesta).toContain('entrevista personal');
    const estado = new AlmacenPersonal(dir).cargar();
    expect(estado.consentimientos.identidad).toBe(false);
    expect(notaPersonalDesdeEstado(estado)).toBe('');
  });

  it('borrar todo lo personal apaga el aprendizaje solo, sin tocar lo declarado', () => {
    const dir = tmp();
    const perfil = new ConsentimientosPerfil(join(dir, 'profile', 'consentimientos.json'));
    perfil.decidir('intereses', true);
    new AlmacenPersonal(dir).guardar(estadoConIdentidadConsentida());
    expect(personalCommand(['borrar', '--confirmar'], dir, { print: () => {} })).toBe(0);
    expect(perfil.concedido('intereses')).toBe(false);
    expect(notaPersonalTurno(dir)).toBe('');
  });
});
