import { describe, expect, it } from 'vitest';
import { medirEquipo, tablaEquipo } from '../scripts/equipo-bench.js';
import { EQUIPO_DEFAULT_LIMITS } from '../src/core/equipo-build.js';

// Runner del banco de medidas del equipo de build (scripts/equipo-bench.ts).
// Imprime la tabla para la PR y fija suelos de regresión: si alguien quita un
// tope o hace el parser cuadrático, esto salta.

describe('bench equipo de build', () => {
  it('mide prompts, parser, orquestación, hilo y schema', async () => {
    const r = await medirEquipo();
    console.info(`\n${tablaEquipo(r)}\n`);

    // Topes que tienen que aguantar: el prompt del planner/implementer con una
    // exploración de 100 KB no puede pasar del tope de contexto + plantilla.
    const plantilla = 1_500;
    expect(r.prompts.planner).toBeLessThanOrEqual(
      EQUIPO_DEFAULT_LIMITS.maxContextoChars + EQUIPO_DEFAULT_LIMITS.maxObjetivoChars + plantilla,
    );
    expect(r.prompts.implementer).toBeLessThanOrEqual(
      EQUIPO_DEFAULT_LIMITS.maxContextoChars + EQUIPO_DEFAULT_LIMITS.maxObjetivoChars + plantilla,
    );
    // Las pistas saturadas (1 MB) entran recortadas (maxObjetivoChars): el
    // prompt del planner no crece sin límite aunque entren en las tres fases.
    expect(r.prompts.plannerConPistas).toBeLessThanOrEqual(
      EQUIPO_DEFAULT_LIMITS.maxContextoChars +
        2 * EQUIPO_DEFAULT_LIMITS.maxObjetivoChars +
        plantilla,
    );

    // Suelos de rendimiento (muy por encima del hardware lento, son anti-regresión).
    expect(r.parser.planMs).toBeLessThan(50);
    expect(r.parser.propuestasMs).toBeLessThan(500);
    expect(r.orquestacionMs).toBeLessThan(500);

    // El punto del equipo: menos texto en el hilo principal que el flujo manual.
    expect(r.hilo.despues).toBeLessThan(r.hilo.antes);

    // El schema cargado no puede ser una losa (referencia: ~85 % de ahorro por
    // diferido; cuando carga, que sea pequeño).
    expect(r.schemaChars).toBeLessThan(4_000);

    // Reanudación: retomar tras caída a mitad gasta menos de la mitad de llamadas.
    expect(r.reanudacion.completo).toBe(9); // explorer+planner+6 implementer+revisión
    expect(r.reanudacion.trasCaida).toBe(4); // 3 implementer + revisión
    expect(r.reanudacion.trasCaida).toBeLessThan(r.reanudacion.completo / 2);

    // Cada llamada a subagente queda medida (tiempo real y tamaño del prompt).
    expect(r.metricas.llamadas).toBe(9);
    expect(r.metricas.promptCharsMin).toBeGreaterThan(0);

    // El diario acotado: ni un estado saturado ni el peor caso son una losa.
    expect(r.diario.estadoSaturadoBytes).toBeLessThan(1_000_000);
    expect(r.diario.peorCasoBytes).toBeLessThan(5_000_000);

    // Escritura por build: un guardado por fase/paso, bytes acotados.
    expect(r.diarioEscritura.saves).toBe(8); // explorer + planner + 6 pasos
    expect(r.diarioEscritura.bytes).toBeLessThan(2_000_000);
  });
});
