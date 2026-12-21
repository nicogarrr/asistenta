import { describe, expect, it } from 'vitest';
// @ts-expect-error TS7016: benchmark standalone .mjs, no declaraciones.
import * as reportContract from '../qa/cua-evidence/report.mjs';

const {
  CASES,
  checkCancellation,
  emptyTimes,
  firstVisibleText,
  makeReport,
  skipped,
  summarizeGroup,
} = reportContract;

const environment = {
  sha: 'a'.repeat(40),
  os: 'linux',
  os_build: 'fixture',
  node: 'v24.0.0',
  arch: 'x64',
};
const mock = {
  kind: 'simulation',
  variant: 'batch',
  cache: 'warm',
  model_mode: 'scripted',
  input_driver: 'mock',
  oracle: 'mock',
  dpi: null,
  resolution: null,
};
const absent = (kind: string) => ({
  ...mock,
  kind,
  input_driver: 'not_run',
  rows: CASES.map((id: string) => skipped(id, 'not_run')),
});
function rows(n: number) {
  return CASES.flatMap((id: string) =>
    id === 'first_action'
      ? Array.from({ length: n }, (_, i) => ({
          ...emptyTimes(),
          id,
          status: 'pass',
          mock_first_action_ms: i + 1,
        }))
      : [skipped(id, 'not_run')],
  );
}
const cancel = {
  cancel_ms: 5,
  ack_ms: 6,
  drained_ms: 8,
  observed_until_ms: 2005,
  reported_success: false,
  actions: [{ step: 1, sent_ms: 2, observed_ms: 4 }],
};

describe('informe de evidencia CUA', () => {
  it('primer texto solo cuenta texto del asistente realmente visible', () => {
    const events = [
      { kind: 'log', visible: true, text: 'preparado', at_ms: 0 },
      { kind: 'tool', visible: true, text: 'OK', at_ms: 1 },
      { kind: 'status', visible: true, text: 'pensando', at_ms: 2 },
      { kind: 'assistant_text', visible: true, text: '  ', at_ms: 3 },
      { kind: 'assistant_text', visible: false, text: 'oculto', at_ms: 4 },
      { kind: 'assistant_text', visible: true, text: 'Hola', at_ms: 6 },
      { kind: 'assistant_text', visible: true, text: 'visible', at_ms: 7 },
    ];
    expect(firstVisibleText(events.slice(0, 5))).toBeNull();
    expect(firstVisibleText(events)).toBe(6);
  });

  it('mantiene métricas por grupo, caso y variante; distingue ausencia de test y de medición', () => {
    const report = makeReport(environment, [
      { ...mock, rows: rows(19) },
      absent('controlled_fixture'),
      { ...absent('windows_real'), variant: 'scale_100' },
    ]);
    expect(report.gate).toBe('partial');
    expect(report).not.toHaveProperty('total');
    expect(report.groups[0]).toMatchObject({ successes: 19, attempted: 19, planned: 22 });
    const metric = report.groups[0].by_case.first_action.metrics;
    expect(metric.first_action_ms).toMatchObject({ n: 0, median_ms: null });
    expect(metric.mock_first_action_ms).toEqual({
      n: 19,
      median_ms: 10,
      p50_ms: null,
      p95_ms: null,
    });
    expect(report.groups[2]).toMatchObject({
      kind: 'windows_real',
      attempted: 0,
      status: 'skipped',
    });
  });

  it('activa percentiles con 20 cálidas sin mezclarlas con las frías', () => {
    const warm = summarizeGroup({ ...mock, rows: rows(20) }).by_case.first_action.metrics
      .mock_first_action_ms;
    expect(warm).toEqual({ n: 20, median_ms: 10.5, p50_ms: 10, p95_ms: 19 });
    const cold = summarizeGroup({ ...mock, cache: 'cold', rows: rows(20) });
    expect(cold.by_case.first_action.metrics.mock_first_action_ms.p95_ms).toBeNull();
  });

  it('no permite pasar sin el oráculo, confundir simulación con nativo ni omitir un caso', () => {
    const bad = [...rows(1)];
    bad[1] = { ...emptyTimes(), id: 'first_action', status: 'pass', first_action_ms: 1 };
    expect(() => summarizeGroup({ ...mock, rows: bad })).toThrow('simulation_is_not_native');
    bad[1] = { ...emptyTimes(), id: 'first_action', status: 'pass' };
    expect(() => summarizeGroup({ ...mock, rows: bad })).toThrow('pass_without_observation');
    expect(() => summarizeGroup({ ...mock, rows: rows(1).slice(0, 3) })).toThrow('missing_case');
  });

  it('exige primer cambio, acuse, dos segundos separados y cola drenada', () => {
    expect(checkCancellation(cancel)).toMatchObject({ ok: true, new_actions_after_cancel: 0 });
    expect(checkCancellation({ ...cancel, observed_until_ms: 2004 })).toMatchObject({ ok: false });
    expect(checkCancellation({ ...cancel, ack_ms: null })).toMatchObject({ ok: false });
    expect(checkCancellation({ ...cancel, drained_ms: 2006 })).toMatchObject({ ok: false });
    expect(checkCancellation({ ...cancel, reported_success: true })).toMatchObject({
      reason: 'false_success',
    });
  });

  it('distingue entrada enviada antes que aterriza después; no compensa una acción nueva con rapidez', () => {
    const late = { step: 2, sent_ms: 4.5, observed_ms: 9 };
    expect(checkCancellation({ ...cancel, actions: [...cancel.actions, late] })).toMatchObject({
      ok: false,
      prior_observed_after_cancel: 1,
      new_actions_after_cancel: 0,
      reason: 'cancel_not_between_first_and_second',
    });
    const evidence = {
      ...cancel,
      actions: [...cancel.actions, { ...late, sent_ms: cancel.cancel_ms }],
    };
    expect(checkCancellation({ ...evidence, ack_ms: null })).toMatchObject({
      ok: false,
      reason: 'new_action_after_cancel',
      new_actions_after_cancel: 1,
    });
    const corrupt = {
      ...emptyTimes(),
      id: 'cancel_stop',
      status: 'pass',
      cancel_ack_ms: 6,
      evidence,
    };
    const report = summarizeGroup({
      ...mock,
      rows: rows(1).map((r: { id: string }) => (r.id === 'cancel_stop' ? corrupt : r)),
    });
    expect(report.status).toBe('fail');
    expect(report.rows.find((r: { id: string }) => r.id === 'cancel_stop').gate).toMatchObject({
      reason: 'new_action_after_cancel',
      new_actions_after_cancel: 1,
    });
  });
});
