import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import type { FeedbackAccion } from '../src/personal/estado.js';
import {
  ajustesAdaptativos,
  carrilDeTipoFeedback,
  lineasAdaptativas,
} from '../src/personal/proactividad-adaptativa.js';

const AHORA = Date.UTC(2026, 11, 18, 11, 0, 0);

const fb = (tipo: string, veredicto: 'util' | 'no-util', diasAtras = 0): FeedbackAccion => ({
  id: `fb-${tipo}-${veredicto}-${diasAtras}-${Math.random()}`,
  accionId: 'a1',
  tipo,
  veredicto,
  estadoAprendizaje: 'sin-correccion',
  ts: new Date(AHORA - diasAtras * 86_400_000).toISOString(),
});

describe('ajustes adaptativos desde feedback', () => {
  it('sin muestras suficientes no toca nada', () => {
    const ajustes = ajustesAdaptativos([fb('resumen', 'no-util'), fb('resumen', 'no-util')], AHORA);
    expect(ajustes.get('briefing')?.pausado).toBe(false);
    expect(ajustes.get('briefing')?.factorPresupuesto).toBe(1);
  });

  it('carril mal valorado se pausa para normal/baja y recorta presupuesto', () => {
    const ajustes = ajustesAdaptativos(
      [
        fb('resumen', 'no-util'),
        fb('resumen', 'no-util'),
        fb('resumen', 'no-util'),
        fb('resumen', 'util'),
      ],
      AHORA,
    );
    const briefing = ajustes.get('briefing');
    expect(briefing?.pausado).toBe(true);
    expect(briefing?.factorPresupuesto).toBeLessThan(1);
    expect(lineasAdaptativas(ajustes).join('\n')).toContain('briefing');
  });

  it('feedback bueno no afloja por encima de /avisos: factor 1, sin pausa', () => {
    const ajustes = ajustesAdaptativos(
      [fb('resumen', 'util'), fb('resumen', 'util'), fb('resumen', 'util'), fb('resumen', 'util')],
      AHORA,
    );
    expect(ajustes.get('briefing')).toMatchObject({
      pausado: false,
      factorPresupuesto: 1,
      cooldownExtraMs: 0,
    });
  });

  it('el feedback viejo deja de gobernar', () => {
    const ajustes = ajustesAdaptativos(
      [fb('resumen', 'no-util', 40), fb('resumen', 'no-util', 40), fb('resumen', 'no-util', 40)],
      AHORA,
    );
    expect(ajustes.has('briefing')).toBe(false);
  });

  it('alias tipo de acción → carril del árbitro', () => {
    expect(carrilDeTipoFeedback('resumen')).toBe('briefing');
    expect(carrilDeTipoFeedback('correo')).toBe('ojo');
    expect(carrilDeTipoFeedback('otro')).toBe('otro');
  });
});

describe('árbitro con ajuste adaptativo', () => {
  const arbitroCon = (feedback: FeedbackAccion[]) =>
    new ArbitroAvisos({
      db: new DatabaseSync(':memory:'),
      now: () => AHORA,
      pace: () => 'normal',
      quiet: () => ({ startHour: 0, endHour: 0 }),
      timeZone: () => 'Europe/Madrid',
      adaptativa: () => ajustesAdaptativos(feedback, AHORA),
    });

  it('pausa lo normal del carril mal valorado, nunca lo alto ni lo crítico', () => {
    const arbitro = arbitroCon([
      fb('resumen', 'no-util'),
      fb('resumen', 'no-util'),
      fb('resumen', 'no-util'),
    ]);
    expect(arbitro.intentar({ carril: 'briefing', prioridad: 'normal' })).toMatchObject({
      permitido: false,
      motivo: 'proactividad',
    });
    expect(arbitro.intentar({ carril: 'vigilante', prioridad: 'normal' }).permitido).toBe(true);
    expect(arbitro.intentar({ carril: 'briefing', prioridad: 'alta' }).permitido).toBe(true);
    expect(arbitro.intentar({ carril: 'briefing', prioridad: 'critica' }).permitido).toBe(true);
  });

  it('sin ajuste (interruptor apagado = mapa vacío) se comporta como antes', () => {
    const arbitro = new ArbitroAvisos({
      db: new DatabaseSync(':memory:'),
      now: () => AHORA,
      pace: () => 'normal',
      quiet: () => ({ startHour: 0, endHour: 0 }),
      timeZone: () => 'Europe/Madrid',
    });
    expect(arbitro.intentar({ carril: 'briefing', prioridad: 'normal' }).permitido).toBe(true);
  });
});
