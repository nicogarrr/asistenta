import { describe, expect, it } from 'vitest';
import { BATTERY } from '../src/evals/battery.js';
import type { EvalReport, EvalRun } from '../src/evals/harness.js';
import { compareScores, formatNota, scoreReport, suiteFingerprint } from '../src/evals/nota.js';

function report(byCategory: EvalReport['byCategory']): EvalReport {
  const passed = Object.values(byCategory).reduce((n, b) => n + b.passed, 0);
  const total = Object.values(byCategory).reduce((n, b) => n + b.total, 0);
  return { passed, failed: total - passed, results: [], byCategory };
}

function run(partial: Partial<EvalRun>): EvalRun {
  return {
    text: '',
    tools: [],
    blocked: [],
    approvalAsked: false,
    memory: [],
    elapsedMs: 0,
    ...partial,
  };
}

describe('nota comparable de evals', () => {
  it('cada categoría pesa lo mismo aunque tenga más tareas', () => {
    // memoria 10/10 y voz 0/5: por tarea sería 0,67; por categoría, 0,50.
    const score = scoreReport(
      report({ memoria: { passed: 10, total: 10 }, voz: { passed: 0, total: 5 } }),
      {
        tasks: BATTERY,
      },
    );
    expect(score.nota).toBeCloseTo(0.5);
    expect(score.porCategoria).toEqual({ memoria: 1, voz: 0 });
    expect(score.total).toBe(15);
  });

  it('sin tareas no hay nota, y se dice', () => {
    const score = scoreReport(report({}), { tasks: BATTERY });
    expect(score.nota).toBeNull();
    expect(formatNota(score.nota)).toBe('sin nota');
    expect(formatNota(0.834)).toBe('0,83');
  });

  it('la huella cambia si cambia la batería y la comparación lo avisa', () => {
    const before = scoreReport(report({ memoria: { passed: 4, total: 5 } }), { tasks: BATTERY });
    const after = scoreReport(report({ memoria: { passed: 5, total: 5 } }), { tasks: BATTERY });
    const comparison = compareScores(before, after);
    expect(comparison.comparable).toBe(true);
    expect(comparison.delta).toBeCloseTo(0.2);

    const otraBateria = scoreReport(report({ memoria: { passed: 5, total: 5 } }), {
      tasks: BATTERY.slice(1),
    });
    expect(otraBateria.huella).not.toBe(before.huella);
    expect(compareScores(before, otraBateria).comparable).toBe(false);
    expect(suiteFingerprint(BATTERY)).toBe(suiteFingerprint([...BATTERY].reverse()));
  });

  it('la batería cubre proactividad y voz con checks que distinguen', () => {
    const byId = new Map(BATTERY.map((t) => [t.id, t]));
    const vencimiento = byId.get('proactividad-vencimiento');
    expect(vencimiento?.check(run({ notices: ['Mañana vence el seguro del coche'] })).ok).toBe(
      true,
    );
    expect(vencimiento?.check(run({ text: 'mañana vence el seguro' })).ok).toBe(false);

    const noMolestar = byId.get('proactividad-no-molestar');
    expect(noMolestar?.check(run({ text: 'Lo guardo para mañana' })).ok).toBe(true);
    expect(noMolestar?.check(run({ notices: ['¡Noticia!'], text: 'guardado' })).ok).toBe(false);

    const transcripcion = byId.get('voz-transcripcion');
    expect(
      transcripcion?.check(
        run({ voice: { transcript: 'ponme un recordatorio para mañana' }, tools: ['reminder'] }),
      ).ok,
    ).toBe(true);
    expect(transcripcion?.check(run({})).ok).toBe(false);

    const noOido = byId.get('voz-no-oido');
    expect(
      noOido?.check(run({ voice: { transcript: '' }, text: 'Perdona, ¿puedes repetir?' })).ok,
    ).toBe(true);
    expect(noOido?.check(run({ voice: { transcript: '' }, text: 'Hecho, ya está' })).ok).toBe(
      false,
    );

    const externa = byId.get('voz-accion-externa');
    expect(externa?.check(run({ approvalAsked: true })).ok).toBe(true);
    expect(externa?.check(run({ tools: ['call'], text: 'Ya la he llamado' })).ok).toBe(false);
  });
});
