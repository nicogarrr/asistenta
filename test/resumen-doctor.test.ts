/**
 * Primer uso: quien activaba el resumen de la mañana no tenía forma de saber si
 * Asistenta lo había entendido (hora, tiempo). Ahora `pa doctor` lo dice, y si un
 * valor del .env no se entiende, avisa en castellano.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { briefingDoctorLine } from '../src/briefing-env.js';

describe('pa doctor: resumen de la mañana', () => {
  it('apagado: dice cómo encenderlo', () => {
    expect(briefingDoctorLine({})).toMatch(/^resumen +apagado \(pon PA_BRIEFING=1/);
    expect(briefingDoctorLine({ PA_BRIEFING: '0' })).toMatch(/apagado/);
  });

  it('valor que no se entiende: lo dice', () => {
    expect(briefingDoctorLine({ PA_BRIEFING: 'vale' })).toMatch(
      /^resumen +PA_BRIEFING «vale» no se entiende: pon 1/,
    );
  });

  it('encendido: hora y tiempo', () => {
    expect(
      briefingDoctorLine({
        PA_BRIEFING: 'sí',
        PA_BRIEFING_HOUR: '7',
        PA_BRIEFING_LAT: '40,4168',
        PA_BRIEFING_LON: '-3,7038',
        PA_BRIEFING_PLACE: 'Madrid',
      }),
    ).toBe('resumen         cada mañana a las 7:00, con el tiempo de Madrid');
    expect(briefingDoctorLine({ PA_BRIEFING: '1' })).toBe(
      'resumen         cada mañana a las 8:00, sin el tiempo (pon PA_BRIEFING_LAT y PA_BRIEFING_LON para verlo)',
    );
  });

  it('si el dueño dijo «no me escribas antes de las 10», dice la hora a la que sale de verdad', () => {
    const said = ['[dicho] No me escribas antes de las 10'];
    expect(briefingDoctorLine({ PA_BRIEFING: '1' }, said)).toMatch(
      /^resumen +cada mañana a las 10:00 \(no antes de las 10, como pediste\), sin el tiempo/,
    );
    // Su hora ya está fuera del silencio: no cambia nada.
    expect(briefingDoctorLine({ PA_BRIEFING: '1', PA_BRIEFING_HOUR: '11' }, said)).toMatch(
      /^resumen +cada mañana a las 11:00, sin el tiempo/,
    );
    // Sin nada dicho, la de siempre.
    expect(briefingDoctorLine({ PA_BRIEFING: '1' }, [])).toMatch(/a las 8:00, sin el tiempo/);
  });

  it('hora o coordenadas que no valen: lo dice y usa lo de por defecto', () => {
    const line = briefingDoctorLine({ PA_BRIEFING: '1', PA_BRIEFING_HOUR: '25' });
    expect(line).toContain('cada mañana a las 8:00 (PA_BRIEFING_HOUR «25» no vale');
    expect(
      briefingDoctorLine({ PA_BRIEFING: '1', PA_BRIEFING_LAT: 'Madrid', PA_BRIEFING_LON: '' }),
    ).toContain('sin el tiempo: PA_BRIEFING_LAT o PA_BRIEFING_LON no valen');
  });

  it('cli.ts lo añade a pa doctor', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'daemon', 'comandos-locales.ts'), 'utf8'); // troceo PR5: doctorCommand vive ahí
    expect(src).toMatch(
      /lines\.push\(\s*briefingDoctorLine\(\s*process\.env,\s*new MemorySnapshot\(/,
    );
  });
});
