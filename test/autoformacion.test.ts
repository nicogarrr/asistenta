import { describe, expect, it } from 'vitest';
import {
  AUTOFORMACION_HORARIOS,
  bandaAutoformacion,
  type CandidatoAutoformacion,
  PROMPT_AUTOFORMACION_DIARIA,
  PROMPT_AUTOFORMACION_EXAMEN,
  parseDecisionAutoformacion,
  puntuarAutoformacion,
  revisionAutoformacionDebida,
  seedAutoformacion,
  seleccionarAutoformacion,
} from '../src/autoformacion.js';
import { Store } from '../src/db.js';

const candidato = (over: Partial<CandidatoAutoformacion> = {}): CandidatoAutoformacion => ({
  titulo: 'Skill nueva',
  aprendido: 'algo',
  problema: 'ahorra pasos',
  tiempoAhorrado: '1 h/semana',
  costePermisos: 'ninguno',
  fuenteOriginal: 'https://x.com/ejemplo',
  pasosClaros: true,
  confirmadoFuncionando: true,
  puntos: { ajuste: 30, tiempo: 20, calidad: 20, facilidad: 15, frecuencia: 15 },
  ...over,
});

describe('autoformación: puntuación', () => {
  it('suma 30/20/20/15/15 y clasifica bandas', () => {
    expect(puntuarAutoformacion(candidato())).toBe(100);
    expect(bandaAutoformacion(80)).toBe('prioritaria');
    expect(bandaAutoformacion(60)).toBe('observacion');
    expect(bandaAutoformacion(59)).toBe('eliminada');
  });

  it('topes: pasos no claros ≤59 y sin confirmar ≤69', () => {
    expect(puntuarAutoformacion(candidato({ pasosClaros: false }))).toBe(59);
    expect(puntuarAutoformacion(candidato({ confirmadoFuncionando: false }))).toBe(69);
  });

  it('selecciona máximo 5, solo ≥60, ordenadas', () => {
    const muchos = Array.from({ length: 8 }, (_, i) =>
      candidato({
        titulo: `c${i}`,
        puntos: { ajuste: 30 - i, tiempo: 20, calidad: 20, facilidad: 15, frecuencia: 15 },
      }),
    );
    muchos.push(candidato({ titulo: 'floja', pasosClaros: false }));
    const sel = seleccionarAutoformacion(muchos);
    expect(sel).toHaveLength(5);
    expect(sel[0]?.candidato.titulo).toBe('c0');
    expect(sel.every(({ puntos }) => puntos >= 60)).toBe(true);
  });

  it('parsea las cuatro decisiones', () => {
    expect(parseDecisionAutoformacion('Aplicar 2')).toEqual({ decision: 'aplicar', indice: 2 });
    expect(parseDecisionAutoformacion('explicar en detalle la 1')).toEqual({
      decision: 'explicar',
      indice: 1,
    });
    expect(parseDecisionAutoformacion('aplazar')).toEqual({ decision: 'aplazar', indice: null });
    expect(parseDecisionAutoformacion('omitir 3')).toEqual({ decision: 'omitir', indice: 3 });
    expect(parseDecisionAutoformacion('hola')).toBeNull();
  });

  it('revisión debida a los 7 y 14 días', () => {
    const dia = 86_400_000;
    expect(revisionAutoformacionDebida(0, null, 6 * dia)).toBeNull();
    expect(revisionAutoformacionDebida(0, null, 7 * dia)).toBe(7);
    expect(revisionAutoformacionDebida(0, 7 * dia, 14 * dia)).toBe(14);
    expect(revisionAutoformacionDebida(0, 14 * dia, 30 * dia)).toBeNull();
  });
});

describe('autoformación: siembra de rutinas', () => {
  it('crea diaria 08:00 y examen domingo 20:00, idempotente y respeta pausa', () => {
    const store = new Store(':memory:');
    const scope = 'telegram:dm:123';
    seedAutoformacion(store, scope, true);
    const diaria = store.getRoutine(scope, 'autoformacion-diaria');
    const examen = store.getRoutine(scope, 'autoformacion-examen');
    expect(diaria?.schedule).toBe(AUTOFORMACION_HORARIOS.diaria);
    expect(diaria?.schedule).toBe('0 8 * * *');
    expect(examen?.schedule).toBe('0 20 * * 0');
    expect(diaria?.enabled).toBe(true);

    // Pausa manual del dueño: re-sembrar no la reactiva.
    store.saveRoutine({
      scope,
      name: 'autoformacion-diaria',
      kind: 'schedule',
      prompt: diaria?.prompt,
      schedule: diaria?.schedule,
      enabled: false,
    });
    seedAutoformacion(store, scope, true);
    expect(store.getRoutine(scope, 'autoformacion-diaria')?.enabled).toBe(false);
    expect(store.listRoutines(scope)).toHaveLength(2);

    // Apagado por flag: desactiva las existentes.
    seedAutoformacion(store, scope, false);
    expect(store.getRoutine(scope, 'autoformacion-examen')?.enabled).toBe(false);
  });

  it('los prompts llevan las reglas del plan', () => {
    for (const trozo of [
      'chino, inglés, japonés y coreano',
      'últimas 24 horas',
      'máximo 5',
      'máximo 59',
      'máximo 69',
      'Aplicar, Explicar en detalle, Aplazar u Omitir',
      'PROHIBIDO sin su aprobación previa',
    ]) {
      expect(PROMPT_AUTOFORMACION_DIARIA).toContain(trozo);
    }
    expect(PROMPT_AUTOFORMACION_EXAMEN).toContain('7 y 14 días');
    expect(PROMPT_AUTOFORMACION_EXAMEN).toContain('conservar, optimizar o eliminar');
  });
});
