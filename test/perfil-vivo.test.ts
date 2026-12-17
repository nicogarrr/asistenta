/**
 * Perfil vivo: consentimiento por categoría, procedencia/confianza,
 * relaciones declaradas y preferencias aplicadas con prueba.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aplicarPreferencias,
  aprenderHecho,
  ConsentimientosPerfil,
  clasificarCategoria,
  comandoPerfilVivo,
  declararRelacion,
  RegistroAplicaciones,
  relacionesDeclaradas,
} from '../src/memory/perfil-vivo.js';
import { OwnerProfile } from '../src/memory/profile.js';

vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

let dir = '';
let perfil: OwnerProfile;
let consentimientos: ConsentimientosPerfil;
let aplicaciones: RegistroAplicaciones;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-perfil-vivo-'));
  perfil = new OwnerProfile(join(dir, 'owner.json'));
  consentimientos = ConsentimientosPerfil.juntoA(perfil);
  aplicaciones = RegistroAplicaciones.juntoA(perfil);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('consentimiento por categoría', () => {
  it('sin consentimiento no se aprende solo; declarado por el dueño sí, con procedencia y confianza 1', () => {
    const inferido = aprenderHecho(perfil, consentimientos, {
      texto: 'Prefiere respuestas breves',
      source: 'auto',
    });
    expect(inferido).toEqual({
      ok: false,
      motivo: 'sin-consentimiento',
      categoria: 'preferencias',
    });
    expect(perfil.load()).toEqual([]);

    const declarado = aprenderHecho(perfil, consentimientos, {
      texto: 'Prefiero respuestas breves',
      source: 'user',
    });
    expect(declarado.ok).toBe(true);
    if (declarado.ok) {
      expect(declarado.hecho.categoria).toBe('preferencias');
      expect(declarado.hecho.confianza).toBe(1);
      expect(declarado.hecho.procedencia?.tipo).toBe('declarado');
    }
    // Persiste y se relee con su procedencia.
    const releido = new OwnerProfile(perfil.file).load()[0];
    expect(releido?.procedencia?.tipo).toBe('declarado');
    expect(releido?.confianza).toBe(1);
  });

  it('con consentimiento de la categoría se aprende, con confianza menor y procedencia repetido', () => {
    consentimientos.decidir('rutinas', true);
    const r = aprenderHecho(perfil, consentimientos, {
      texto: 'Suelo entrenar por la mañana',
      source: 'auto',
      confianza: 0.8,
      detalleProcedencia: 'repetido 3 días',
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.hecho.categoria).toBe('rutinas');
      expect(r.hecho.confianza).toBe(0.8);
      expect(r.hecho.procedencia).toMatchObject({ tipo: 'repetido', detalle: 'repetido 3 días' });
    }
    // Otra categoría sigue cerrada.
    expect(
      aprenderHecho(perfil, consentimientos, { texto: 'Trabajo en remoto', source: 'auto' }).ok,
    ).toBe(false);
  });

  it('lo sensible nunca se infiere, ni con consentimiento; declarado sí', () => {
    consentimientos.decidir('salud', true);
    expect(
      aprenderHecho(perfil, consentimientos, {
        texto: 'Es alérgico al marisco',
        source: 'assistant',
      }),
    ).toEqual({ ok: false, motivo: 'sensible-inferido', categoria: 'salud' });
    expect(
      aprenderHecho(perfil, consentimientos, { texto: 'Soy alérgico al marisco', source: 'user' })
        .ok,
    ).toBe(true);
  });

  it('revocar por comando olvida lo aprendido de la categoría y conserva lo declarado', () => {
    consentimientos.decidir('preferencias', true);
    aprenderHecho(perfil, consentimientos, { texto: 'Prefiere listas', source: 'auto' });
    aprenderHecho(perfil, consentimientos, { texto: 'Prefiero prosa', source: 'user' });
    const respuesta = comandoPerfilVivo('consentimiento preferencias no', {
      perfil,
      consentimientos,
      aplicaciones,
    });
    expect(respuesta).toContain('dejo de aprender solo');
    expect(consentimientos.concedido('preferencias')).toBe(false);
    const vigentes = perfil
      .load()
      .filter((f) => !f.supersededBy)
      .map((f) => f.text);
    expect(vigentes).toEqual(['Prefiero prosa']);
  });

  it('clasifica sin inferir atributos', () => {
    expect(clasificarCategoria('Mi hermana se llama Lucía')).toBe('relaciones');
    expect(clasificarCategoria('No me escribas antes de las 9')).toBe('preferencias');
    expect(clasificarCategoria('Vivo en Bilbao')).toBe('hogar');
  });
});

describe('corrección y olvido fáciles', () => {
  it('/perfil corregir sustituye, sube a confirmado y conserva historial', () => {
    const r = aprenderHecho(perfil, consentimientos, {
      texto: 'Vivo en Madrid',
      source: 'user',
    });
    if (!r.ok) throw new Error('debía guardar');
    const respuesta = comandoPerfilVivo(`corregir ${r.hecho.id} Vivo en Bilbao`, {
      perfil,
      consentimientos,
      aplicaciones,
    });
    expect(respuesta).toContain('Vivo en Bilbao');
    const todos = perfil.load();
    expect(todos).toHaveLength(2);
    const vigente = todos.find((f) => !f.supersededBy);
    expect(vigente?.text).toBe('Vivo en Bilbao');
    expect(vigente?.procedencia?.tipo).toBe('confirmado');
    expect(vigente?.categoria).toBe('hogar');
  });
});

describe('relaciones declaradas', () => {
  it('solo entra la relación declarada por el dueño, persona o grupo', () => {
    expect(
      declararRelacion(perfil, consentimientos, {
        nombre: 'Lucía',
        tipo: 'persona',
        relacion: 'mi hermana',
        declaradaPorDueno: false,
      }).ok,
    ).toBe(false);
    const respuesta = comandoPerfilVivo('relaciones persona Lucía | mi hermana', {
      perfil,
      consentimientos,
      aplicaciones,
    });
    expect(respuesta).toContain('Lucía es mi hermana');
    comandoPerfilVivo('relaciones grupo Equipo de pádel | mi grupo de los jueves', {
      perfil,
      consentimientos,
      aplicaciones,
    });
    const relaciones = relacionesDeclaradas(perfil);
    expect(relaciones.map((f) => f.relacion?.tipo)).toEqual(['persona', 'grupo']);
    expect(comandoPerfilVivo('relaciones', { perfil, consentimientos, aplicaciones })).toContain(
      'Lucía (persona): mi hermana',
    );
  });
});

describe('preferencias aplicadas y demostradas', () => {
  it('aplica, registra qué cambió y se puede auditar con /perfil aplicaciones', () => {
    aprenderHecho(perfil, consentimientos, {
      texto: 'Prefiero que me hables en español y breve',
      source: 'user',
    });
    aprenderHecho(perfil, consentimientos, { texto: 'Vivo en Bilbao', source: 'user' });
    const { nota, aplicadas } = aplicarPreferencias(perfil, aplicaciones, 'telegram');
    expect(aplicadas).toHaveLength(1);
    expect(aplicadas[0]?.efecto).toBe('respuesta en español');
    expect(nota).toContain('respuesta en español');
    const auditoria = comandoPerfilVivo('aplicaciones', { perfil, consentimientos, aplicaciones });
    expect(auditoria).toContain(
      '«Prefiero que me hables en español y breve» → respuesta en español',
    );
    // El registro persiste entre instancias.
    expect(RegistroAplicaciones.juntoA(perfil).listar()).toHaveLength(1);
  });

  it('sin preferencias aplicables no inventa aplicaciones', () => {
    aprenderHecho(perfil, consentimientos, { texto: 'Me gusta el pádel', source: 'user' });
    const { nota, aplicadas } = aplicarPreferencias(perfil, aplicaciones, 'panel');
    expect(aplicadas).toEqual([]);
    expect(nota).toBe('');
    expect(aplicaciones.texto()).toContain('Todavía no he aplicado');
  });
});
