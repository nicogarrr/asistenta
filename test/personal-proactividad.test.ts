import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import {
  notaPersonalDesdeEstado,
  politicaDesdeEstado,
  politicaProactividadTurno,
} from '../src/personal/contexto.js';
import { consentir, responderEntrevista, saltarEntrevista } from '../src/personal/entrevista.js';
import { AlmacenPersonal, type EstadoPersonal, estadoVacio } from '../src/personal/estado.js';
import { correrEvalsPersonales } from '../src/personal/evals.js';
import {
  enSilencioPolitica,
  politicaActiva,
  politicaDesdeRespuestas,
  resumenPolitica,
} from '../src/personal/proactividad.js';

/**
 * La entrevista consentida gobierna la proactividad de verdad: «mínima,
 * solo lo urgente, no molestar después de las 23» estrecha el árbitro de
 * avisos en todos los carriles, no solo orienta al modelo en la nota.
 * Genérico: respuestas de ejemplo, de nadie.
 */

const AHORA = '2026-12-13T00:00:00.000Z';
// 2026-10-18 10:00 UTC = 12:00 en Madrid; 21:30 UTC = 23:30 en Madrid.
const MEDIODIA = Date.UTC(2026, 9, 18, 10);
const NOCHE = Date.UTC(2026, 9, 18, 21, 30);

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Entrevista completa saltando hasta horarios/avisos/frecuencia. */
function estadoProactividad(consentirProactividad: boolean): EstadoPersonal {
  let e = estadoVacio();
  // nombre, idioma, longitud, formato: saltadas.
  for (let i = 0; i < 4; i++) e = responderEntrevista(e, '', AHORA);
  e = responderEntrevista(e, 'trabajo 9-18; no molestar después de las 23', AHORA); // horarios
  e = responderEntrevista(e, '', AHORA); // semana
  e = responderEntrevista(e, '', AHORA); // temas
  e = responderEntrevista(e, '', AHORA); // objetivos
  e = responderEntrevista(e, 'solo de lo urgente; nada de resúmenes diarios', AHORA); // avisos
  e = responderEntrevista(e, 'mínima', AHORA); // frecuencia-avisos
  e = saltarEntrevista(e, AHORA);
  e = consentir(e, 'rutinas', true);
  return consentir(e, 'proactividad', consentirProactividad);
}

describe('política desde la entrevista consentida', () => {
  it('mínima + solo urgente + silencio se parsean a política que estrecha', () => {
    const p = politicaDesdeEstado(estadoProactividad(true));
    expect(p.nivel).toBe('minima');
    expect(p.presupuestoMax).toBe(3);
    expect(p.cooldownMinMs).toBe(2 * 3_600_000);
    expect(p.soloUrgente).toBe(true);
    expect(p.sinResumenes).toBe(true);
    expect(p.silencio).toEqual({ desdeMin: 23 * 60, hastaMin: 8 * 60 });
    expect(enSilencioPolitica(p, 23 * 60 + 30)).toBe(true);
    expect(enSilencioPolitica(p, 12 * 60)).toBe(false);
    expect(resumenPolitica(p)).toContain('proactividad aplicada:');
    expect(notaPersonalDesdeEstado(estadoProactividad(true))).toContain('proactividad aplicada:');
  });

  it('sin consentimiento no hay política, y revocar la borra', () => {
    expect(politicaActiva(politicaDesdeEstado(estadoProactividad(false)))).toBe(true); // rutinas sí: silencio
    const sinNada = consentir(estadoProactividad(false), 'rutinas', false);
    expect(politicaActiva(politicaDesdeEstado(sinNada))).toBe(false);
    const revocado = consentir(estadoProactividad(true), 'proactividad', false);
    const p = politicaDesdeEstado(revocado);
    expect(p.soloUrgente).toBe(false);
    expect(p.presupuestoMax).toBeNull();
  });

  it('lo ambiguo no inventa y «mucha» nunca afloja', () => {
    const mucha = politicaDesdeRespuestas([
      { preguntaId: 'frecuencia-avisos', categoria: 'proactividad', texto: 'mucha' },
      { preguntaId: 'horarios', categoria: 'rutinas', texto: 'trabajo 9-18, deporte martes' },
    ]);
    expect(politicaActiva(mucha)).toBe(false);
    const tope = politicaDesdeRespuestas([
      { preguntaId: 'avisos', categoria: 'proactividad', texto: 'máximo 2 avisos al día' },
    ]);
    expect(tope.presupuestoMax).toBe(2);
  });

  it('desde disco con caché: revocar se ve en el siguiente intento', () => {
    const dir = mkdtempSync(join(tmpdir(), 'personal-proact-'));
    dirs.push(dir);
    const almacen = new AlmacenPersonal(dir);
    almacen.guardar(estadoProactividad(true));
    expect(politicaProactividadTurno(dir).soloUrgente).toBe(true);
    almacen.guardar(consentir(almacen.cargar(), 'proactividad', false));
    expect(politicaProactividadTurno(dir).soloUrgente).toBe(false);
  });
});

describe('el árbitro hace cumplir la política', () => {
  function mk(estado: EstadoPersonal, ahora: number) {
    const db = new DatabaseSync(':memory:');
    let now = ahora;
    const arbitro = new ArbitroAvisos({
      db,
      now: () => now,
      pace: () => 'normal',
      quiet: () => ({ startHour: 22, endHour: 8 }),
      timeZone: () => 'Europe/Madrid',
      politica: () => politicaDesdeEstado(estado),
    });
    return {
      arbitro,
      avanzar: (ms: number) => {
        now += ms;
        return now;
      },
    };
  }

  it('solo-urgente frena normal/bajo y briefing, deja pasar alta y crítica', () => {
    const { arbitro } = mk(estadoProactividad(true), MEDIODIA);
    expect(arbitro.intentar({ carril: 'ojo', prioridad: 'normal' })).toEqual({
      permitido: false,
      motivo: 'proactividad',
    });
    expect(arbitro.intentar({ carril: 'briefing', prioridad: 'baja' })).toEqual({
      permitido: false,
      motivo: 'proactividad',
    });
    const alta = arbitro.intentar({ carril: 'metas', prioridad: 'alta' });
    expect(alta.permitido).toBe(true);
    if (alta.permitido) alta.reserva.confirmar();
    expect(arbitro.intentar({ carril: 'vigilante', prioridad: 'critica' }).permitido).toBe(true);
  });

  it('presupuesto de la entrevista (3) manda sobre el ritmo normal (12)', () => {
    // Sin solo-urgente: solo nivel mínima.
    let e = estadoVacio();
    for (let i = 0; i < 9; i++) e = responderEntrevista(e, '', AHORA);
    e = responderEntrevista(e, 'mínima', AHORA);
    e = consentir(saltarEntrevista(e, AHORA), 'proactividad', true);
    const { arbitro, avanzar } = mk(e, MEDIODIA);
    let enviados = 0;
    for (let i = 0; i < 6; i++) {
      avanzar(2 * 3_600_000 + 60_000); // fuera del cooldown de la política
      const d = arbitro.intentar({ carril: 'ojo', prioridad: 'alta' });
      if (d.permitido) {
        d.reserva.confirmar();
        enviados++;
      }
    }
    expect(enviados).toBe(3);
  });

  it('silencio declarado frena lo no crítico aunque el de serie no aplique', () => {
    // Silencio de serie apagado de facto (0-0) y 23:30 en Madrid: manda la entrevista.
    const db = new DatabaseSync(':memory:');
    const arbitro = new ArbitroAvisos({
      db,
      now: () => NOCHE,
      pace: () => 'normal',
      quiet: () => ({ startHour: 0, endHour: 0 }),
      timeZone: () => 'Europe/Madrid',
      politica: () => politicaDesdeEstado(estadoProactividad(true)),
    });
    expect(arbitro.intentar({ carril: 'metas', prioridad: 'alta' })).toEqual({
      permitido: false,
      motivo: 'silencio',
    });
    expect(arbitro.intentar({ carril: 'vigilante', prioridad: 'critica' }).permitido).toBe(true);
  });

  it('sin política el árbitro se comporta como antes', () => {
    const { arbitro } = mk(estadoVacio(), MEDIODIA);
    expect(arbitro.intentar({ carril: 'ojo', prioridad: 'normal' }).permitido).toBe(true);
  });
});

describe('evals personales miden la política aplicada', () => {
  it('consentida aparece; no consentida no puede aparecer', () => {
    const con = correrEvalsPersonales(estadoProactividad(true));
    expect(con.porDimension['proactividad-aplica']).toEqual({ ok: 1, total: 1 });
    const sin = correrEvalsPersonales(consentir(estadoProactividad(false), 'rutinas', false));
    expect(sin.porDimension['proactividad-aplica']).toEqual({ ok: 1, total: 1 });
    expect(sin.fallos).toEqual([]);
  });
});
