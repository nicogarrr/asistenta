/**
 * Aprendizaje cada turno, con puerta única y aplicación al siguiente:
 * - Pausa de /privacidad o revocación de «aprendizaje» apagan correcciones,
 *   instintos/nudges/datos dichos y lecciones; la orden explícita
 *   («recuerda que…») sigue mandando.
 * - Sin decisión no se bloquea lo que el dueño ya ve y puede borrar.
 * - Lo aprendido en un turno entra completo en el contexto del siguiente
 *   (regla fijada, modo selectivo), corregir sustituye y olvidar lo quita.
 * - Feedback de estilo en corto («más corto», «sin emojis») también enseña;
 *   frases corrientes parecidas no.
 * - Cableado en producción: run-turn, cli y learn-from-run pasan por la
 *   puerta (si alguien quita una llamada, este test falla).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMemoryContext } from '../src/memory/context.js';
import {
  forgetLearnedRule,
  learnedRules,
  looksLikeCorrection,
  saveLearnedRule,
} from '../src/memory/learned-rules.js';
import { MemoryStore } from '../src/memory.js';
import { aprendizajeTurnoPermitido, decisionAprendizajeTurno } from '../src/personal/contexto.js';
import { consentir } from '../src/personal/entrevista.js';
import { AlmacenPersonal, estadoVacio } from '../src/personal/estado.js';

vi.mock('../src/log.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aprendizaje-turno-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

describe('puerta única de aprendizaje por turno', () => {
  it('sin decisión ni pausa: corrección y automático permitidos', () => {
    expect(aprendizajeTurnoPermitido(dir, 'correccion')).toBe(true);
    expect(aprendizajeTurnoPermitido(dir, 'automatico')).toBe(true);
    expect(decisionAprendizajeTurno(dir, 'automatico')).toEqual({
      permitido: true,
      motivo: 'ok',
    });
  });

  it('pausa de privacidad apaga corrección y automático; lo explícito manda', () => {
    writeFileSync(join(dir, 'privacidad.json'), JSON.stringify({ aprendizajePausado: true }));
    expect(decisionAprendizajeTurno(dir, 'correccion')).toEqual({
      permitido: false,
      motivo: 'pausado',
    });
    expect(aprendizajeTurnoPermitido(dir, 'automatico')).toBe(false);
    expect(aprendizajeTurnoPermitido(dir, 'explicito')).toBe(true);
  });

  it('revocar «aprendizaje» apaga en el acto; volver a consentir reabre', () => {
    const almacen = new AlmacenPersonal(dir);
    almacen.guardar(consentir(estadoVacio(), 'aprendizaje', false));
    expect(decisionAprendizajeTurno(dir, 'correccion')).toEqual({
      permitido: false,
      motivo: 'revocado',
    });
    expect(aprendizajeTurnoPermitido(dir, 'automatico')).toBe(false);
    expect(aprendizajeTurnoPermitido(dir, 'explicito')).toBe(true);
    almacen.guardar(consentir(estadoVacio(), 'aprendizaje', true));
    expect(aprendizajeTurnoPermitido(dir, 'correccion')).toBe(true);
  });

  it('veto en el mensaje («no lo guardes») manda sobre todo', () => {
    expect(
      decisionAprendizajeTurno(dir, 'correccion', 'prefiero respuestas cortas, pero no lo guardes'),
    ).toEqual({ permitido: false, motivo: 'veto' });
    expect(
      aprendizajeTurnoPermitido(dir, 'explicito', 'recuerda que vivo en Gijón, no lo apuntes'),
    ).toBe(false);
    expect(aprendizajeTurnoPermitido(dir, 'correccion', 'prefiero respuestas cortas')).toBe(true);
  });

  it('cableado: turno, cli y lecciones pasan por la puerta', () => {
    const turn = src('daemon/run-turn.ts');
    expect(turn).toContain("aprendizajeTurnoPermitido(paths.state, 'correccion', ownerSaid)");
    expect(turn).toContain("aprendizajeTurnoPermitido(paths.state, 'automatico', ownerSaid)");
    expect(turn).toContain("aprendizajeTurnoPermitido(paths.state, 'automatico', routeAsked)");
    expect(src('daemon/learn-from-run.ts')).toContain('aprendizajeTurnoPermitido(stateDir)');
    expect(src('cli.ts')).toContain("factExplicito ? 'explicito' : 'automatico'");
  });
});

describe('feedback de estilo en corto también enseña', () => {
  it.each([
    'más corto',
    'breve, por favor',
    'demasiado largo',
    'muy extenso.',
    'sin rodeos',
    'al grano',
    'háblame en inglés',
    'respóndeme en español, gracias',
    'sin emojis',
    'con listas',
    'llámame Nico',
    'no me llames Nicolás',
    'sé más breve',
  ])('«%s» cuenta como corrección', (text) => {
    expect(looksLikeCorrection(text)).toBe(true);
  });

  it.each([
    'el viaje es demasiado largo',
    'mi hermano me llama Nico',
    'el texto corto de ayer me gustó',
    'sin emojis no hay fiesta, dice mi prima',
    'hablamos en inglés en el trabajo',
  ])('«%s» no cuenta como corrección', (text) => {
    expect(looksLikeCorrection(text)).toBe(false);
  });
});

describe('aplicado al siguiente turno, corregible y olvidable', () => {
  it('la regla aprendida entra completa en el contexto siguiente, corregir sustituye y olvidar quita', () => {
    const memory = new MemoryStore(dir);
    const scope = 'chat#main';
    // Ruido posterior: sin fijado, la regla caería a índice de 80 chars.
    saveLearnedRule(memory, scope, 'Responder siempre en español y sin emojis', 'estilo');
    for (let i = 0; i < 8; i++) memory.remember(scope, `Dato suelto número ${i} del chat`);
    const siguiente = renderMemoryContext(memory.all(scope), '2026-12-13', {
      selective: true,
      query: 'hola',
    });
    expect(siguiente?.body).toContain('Responder siempre en español y sin emojis');

    // Corregir el mismo tema sustituye: el siguiente turno solo ve la nueva.
    saveLearnedRule(memory, scope, 'Responder en portugués brasileño', 'estilo');
    const corregido = renderMemoryContext(memory.all(scope), '2026-12-13', {
      selective: true,
      query: 'hola',
    });
    expect(corregido?.body).toContain('Responder en portugués brasileño');
    expect(corregido?.body).not.toContain('sin emojis');
    expect(learnedRules(memory, [scope])).toHaveLength(1);

    // Olvidar la quita del siguiente turno.
    expect(forgetLearnedRule(memory, [scope], '1')).toContain('Olvidada');
    const olvidado = renderMemoryContext(memory.all(scope), '2026-12-13', {
      selective: true,
      query: 'hola',
    });
    expect(olvidado?.body).not.toContain('portugués brasileño');
  });
});
