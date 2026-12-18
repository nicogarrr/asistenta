import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  claveDia,
  claveSemana,
  generarResumenesEpisodicos,
  ResumenesEpisodicos,
  resumirTurnos,
} from '../src/memory/episodica-resumenes.js';
import { SessionStore } from '../src/memory/sessions.js';

let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
});
afterEach(() => {
  db.close();
});

const DIA = Date.UTC(2026, 11, 18, 10, 0, 0); // 2026-12-18 11:00 en Madrid

describe('resumen extractivo de sesión', () => {
  it('cita petición, decisiones y pendientes sin inventar', () => {
    const resumen = resumirTurnos(
      [
        { role: 'user', text: '¿Qué regalo compro para Ana?' },
        { role: 'assistant', text: 'Quedamos en que le regalas un libro de cocina.' },
        { role: 'user', text: 'Falta envolverlo, recuerda comprarlo mañana.' },
      ],
      'Regalo Ana',
    );
    expect(resumen).toContain('Petición: ¿Qué regalo compro para Ana?');
    expect(resumen).toContain('Quedamos en que le regalas un libro');
    expect(resumen).toContain('Falta envolverlo');
  });

  it('sin turnos usa el título; sin nada, vacío', () => {
    expect(resumirTurnos([], 'Solo título')).toBe('Sesión: Solo título');
    expect(resumirTurnos([])).toBe('');
  });
});

describe('claves de periodo', () => {
  it('día local y semana ISO', () => {
    expect(claveDia(DIA, 'Europe/Madrid')).toBe('2026-12-18');
    expect(claveSemana(DIA, 'Europe/Madrid')).toMatch(/^2026-W\d{2}$/);
  });
});

describe('rollups día/semana por scope', () => {
  it('cierra inactivas, genera rollups idempotentes y no mezcla scopes', () => {
    const sesiones = new SessionStore({ db });
    const vieja = sesiones.begin('local', 'Regalo Ana');
    sesiones.addTurn(vieja, 'user', '¿Qué regalo compro para Ana?');
    sesiones.addTurn(vieja, 'assistant', 'Quedamos en que le regalas un libro.');
    db.prepare('UPDATE sessions SET started_at = ? WHERE id = ?').run(DIA - 60_000, vieja);
    db.prepare('UPDATE session_turns SET at = ? WHERE session_id = ?').run(DIA - 60_000, vieja);

    const ajena = sesiones.begin('usuario:luis', 'Tema de Luis');
    sesiones.end(ajena, 'Resumen privado de Luis');
    db.prepare('UPDATE sessions SET started_at = ? WHERE id = ?').run(DIA - 60_000, ajena);

    const ahora = DIA + 12.5 * 60 * 60_000; // mismo día en Madrid, sesión ya inactiva
    const primera = generarResumenesEpisodicos(db, { ahora, timeZone: 'Europe/Madrid' });
    expect(primera.cerradas).toBe(1);
    expect(primera.rollups).toBeGreaterThanOrEqual(2);

    const store = new ResumenesEpisodicos(db, { timeZone: 'Europe/Madrid' });
    const diaLocal = store.listar('local', 'dia');
    expect(diaLocal).toHaveLength(1);
    expect(diaLocal[0]?.texto).toContain('libro');
    expect(diaLocal[0]?.texto).not.toContain('Luis');
    expect(store.listar('usuario:luis', 'dia')[0]?.texto).toContain('Luis');

    // Regenerar no duplica: misma fila, mismo texto.
    generarResumenesEpisodicos(db, { ahora, timeZone: 'Europe/Madrid' });
    expect(store.listar('local', 'dia')).toHaveLength(1);
    const fila = db.prepare('SELECT ended_at, summary FROM sessions WHERE id = ?').get(vieja) as {
      ended_at: number | null;
      summary: string | null;
    };
    expect(fila.ended_at).not.toBeNull();
    expect(fila.summary).toContain('Petición');
  });

  it('sin sesiones en el periodo no escribe nada', () => {
    new SessionStore({ db });
    const store = new ResumenesEpisodicos(db, { timeZone: 'Europe/Madrid' });
    expect(store.generarRollup('local', 'dia', DIA)).toBeNull();
    expect(store.listar('local')).toEqual([]);
  });
});

describe('SessionStore.end con resumen extractivo', () => {
  it('con el interruptor encendido, cerrar sin resumen lo genera de los turnos', () => {
    process.env.PA_RESUMENES_EPISODICOS = '1';
    try {
      const sesiones = new SessionStore({ db });
      const id = sesiones.begin('local', 'Gimnasio');
      sesiones.addTurn(id, 'user', 'Quiero volver al gimnasio');
      sesiones.end(id, '');
      const fila = db.prepare('SELECT summary FROM sessions WHERE id = ?').get(id) as {
        summary: string | null;
      };
      expect(fila.summary).toContain('gimnasio');
    } finally {
      delete process.env.PA_RESUMENES_EPISODICOS;
    }
  });
});
