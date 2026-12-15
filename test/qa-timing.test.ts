import { describe, expect, it } from 'vitest';
// @ts-expect-error módulo .mjs sin declaración de tipos
import { collectQaTiming, takeQaTiming } from '../scripts/e2e/timing-results.mjs';
import { markQaInbox } from '../src/channels/qa-origin.js';
import type { Inbound } from '../src/channels/types.js';
import {
  currentQaClock,
  measureQaTurn,
  observeQaModel,
  QaTurnClock,
} from '../src/core/qa-timing.js';

describe('tiempos de QA', () => {
  it('particiona la pared sin contar dos veces herramientas paralelas ni cruce con un stream', () => {
    let clock = 0;
    const timer = new QaTurnClock(() => clock);
    clock = 10;
    const model = timer.start('model');
    clock = 30;
    const a = timer.start('tool');
    clock = 40;
    const b = timer.start('tool');
    clock = 50;
    model();
    clock = 60;
    b();
    clock = 70;
    a();
    a();
    clock = 80;
    expect(timer.finish()).toEqual({
      agentMs: 80,
      modelOnlyMs: 20,
      toolOnlyMs: 20,
      overlapMs: 20,
      otherMs: 20,
      modelStreams: 1,
      toolCalls: 2,
      openModelStreams: 0,
      openToolCalls: 0,
      firstAssistantTextMs: null,
      firstToolStartMs: 30,
    });
  });

  it('separa el primer texto del primer inicio y conserva sus marcas al cerrar', () => {
    let now = 100;
    const clock = new QaTurnClock(() => now);
    now = 105;
    clock.start('model');
    now = 112;
    const endTool = clock.start('tool');
    now = 119;
    clock.noteAssistantText();
    now = 129;
    endTool();
    clock.noteAssistantText();
    clock.start('tool');
    now = 145;
    const result = clock.finish();
    expect(result).toMatchObject({ agentMs: 45, firstToolStartMs: 12, firstAssistantTextMs: 19 });
    now = 200;
    clock.noteAssistantText();
    expect(clock.finish()).toEqual(result);
  });

  it('deja los hitos ausentes como null y distingue un inicio medido en cero', () => {
    const silent = new QaTurnClock(() => 0);
    expect(silent.finish()).toMatchObject({ firstAssistantTextMs: null, firstToolStartMs: null });
    const immediate = new QaTurnClock(() => 0);
    immediate.noteAssistantText();
    immediate.start('tool')();
    expect(immediate.finish()).toMatchObject({ firstAssistantTextMs: 0, firstToolStartMs: 0 });
  });

  it('recorta intervalos sin cierre, y una resolución tardía no retoca lo medido', () => {
    let now = 0;
    const clock = new QaTurnClock(() => now);
    const end = clock.start('model');
    now = 40;
    const result = clock.finish();
    expect(result.openModelStreams).toBe(1);
    expect(result.modelOnlyMs).toBe(40);
    now = 80;
    end();
    expect(clock.finish()).toEqual(result);
  });

  it('no instala un observador cuando está apagado y no consume el stream al medirlo', async () => {
    const rows: unknown[] = [];
    const input = {} as Inbound;
    markQaInbox(input);
    let resultCalls = 0;
    const fake = {
      result: () => {
        resultCalls++;
        return Promise.resolve({ contenido: 'no incluir' });
      },
    };
    await measureQaTurn(
      input,
      async () => {
        expect(currentQaClock()).toBeUndefined();
        expect(observeQaModel(() => fake)).toBe(fake);
      },
      (row) => rows.push(row),
      { PA_QA_CHANNEL: '1', PA_QA_TIMING: '0' },
    );
    expect(resultCalls).toBe(0);
    expect(rows).toEqual([]);
    await measureQaTurn(
      input,
      async () => {
        expect(observeQaModel(() => fake)).toBe(fake);
        await Promise.resolve();
      },
      (row) => rows.push(row),
      { PA_QA_CHANNEL: '1', PA_QA_TIMING: '1' },
    );
    expect(resultCalls).toBe(1);
    expect(rows).toMatchObject([{ modelStreams: 1, openModelStreams: 0 }]);
    expect(JSON.stringify(rows)).not.toContain('no incluir');
  });

  it('solo pasa campos numéricos del diagnóstico al informe', () => {
    const metrics = new QaTurnClock(() => 0).finish();
    collectQaTiming([
      { ...metrics, msg: 'otro registro' },
      { ...metrics, modelOnlyMs: 'no-numérico', msg: 'qa timing' },
      { ...metrics, args: 'no incluir', msg: 'qa timing' },
      null,
    ]);
    expect(takeQaTiming()).toEqual([metrics]);
    expect(takeQaTiming()).toEqual([]);
  });
  it('acepta informes antiguos y no publica un hito fuera de la pared u otro texto', () => {
    const {
      firstAssistantTextMs: _a,
      firstToolStartMs: _b,
      ...old
    } = new QaTurnClock(() => 0).finish();
    collectQaTiming([
      { ...old, msg: 'qa timing' },
      {
        ...old,
        msg: 'qa timing',
        agentMs: 10,
        firstAssistantTextMs: 11,
        firstToolStartMs: 'dato privado',
      },
      { ...old, msg: 'qa timing', agentMs: 10, firstAssistantTextMs: 9, firstToolStartMs: 0 },
      {
        ...old,
        msg: 'qa timing',
        agentMs: 10,
        firstAssistantTextMs: 9,
        firstToolStartMs: 0,
        toolCalls: 1,
      },
    ]);
    const results = takeQaTiming();
    expect(results).toMatchObject([
      { firstAssistantTextMs: null, firstToolStartMs: null },
      { firstAssistantTextMs: null, firstToolStartMs: null },
      { firstAssistantTextMs: 9, firstToolStartMs: null },
      { firstAssistantTextMs: 9, firstToolStartMs: 0 },
    ]);
    expect(JSON.stringify(results)).not.toContain('dato privado');
  });
});
