export const CASES = Object.freeze([
  'first_text',
  'first_action',
  'cancel_stop',
  'cancel_takeover',
]);
export const GROUPS = Object.freeze(['simulation', 'controlled_fixture', 'windows_real']);
export const STATUSES = Object.freeze(['pass', 'fail', 'timeout', 'skipped']);
const METRICS = ['first_text_ms', 'first_action_ms', 'cancel_ack_ms', 'mock_first_action_ms'];
const SPECS = {
  first_text: 'first_text_ms',
  first_action: 'first_action_ms',
  cancel_stop: 'cancel_ack_ms',
  cancel_takeover: 'cancel_ack_ms',
};
const time = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
export const emptyTimes = () => Object.fromEntries(METRICS.map((key) => [key, null]));

function validAction(row, ids, end) {
  const { step, sent_ms, observed_ms } = row ?? {};
  return (
    [1, 2, 3].includes(step) &&
    !ids.has(step) &&
    time(sent_ms) &&
    sent_ms <= end &&
    (observed_ms === null || (time(observed_ms) && observed_ms >= sent_ms && observed_ms <= end))
  );
}

function cancelReason({
  sentAfter,
  reported_success,
  ack_ms,
  cancel_ms,
  observed_until_ms,
  actions,
}) {
  if (sentAfter) return 'new_action_after_cancel';
  if (reported_success) return 'false_success';
  if (!time(ack_ms) || ack_ms < cancel_ms || ack_ms > observed_until_ms)
    return 'incomplete_cancel_evidence';
  const first = actions[0];
  return actions.length === 1 &&
    first?.step === 1 &&
    first.observed_ms !== null &&
    first.observed_ms < cancel_ms
    ? null
    : 'cancel_not_between_first_and_second';
}

/** All clocks are monotonic, relative to one acceptance of the turn. */
export function checkCancellation({
  cancel_ms,
  ack_ms,
  observed_until_ms,
  drained_ms,
  actions,
  reported_success,
}) {
  const invalid =
    ![cancel_ms, observed_until_ms, drained_ms].every(time) ||
    drained_ms < cancel_ms ||
    observed_until_ms < cancel_ms + 2000 ||
    observed_until_ms < drained_ms ||
    typeof reported_success !== 'boolean' ||
    !Array.isArray(actions);
  if (invalid) return { ok: false, reason: 'incomplete_cancel_evidence' };
  const ids = new Set();
  let sentAfter = 0;
  let priorObservedAfter = 0;
  for (const row of actions) {
    if (!validAction(row, ids, observed_until_ms))
      return { ok: false, reason: 'invalid_action_trace' };
    const { step, sent_ms, observed_ms } = row;
    ids.add(step);
    if (sent_ms >= cancel_ms) sentAfter++;
    else if (observed_ms !== null && observed_ms >= cancel_ms) priorObservedAfter++;
  }
  const reason = cancelReason({
    sentAfter,
    reported_success,
    ack_ms,
    cancel_ms,
    observed_until_ms,
    actions,
  });
  return {
    ok: reason === null,
    reason,
    new_actions_after_cancel: sentAfter,
    prior_observed_after_cancel: priorObservedAfter,
  };
}

export function skipped(id, reason) {
  return { id, status: 'skipped', reason, ...emptyTimes() };
}

function timing(values, warm) {
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  const center = Math.floor(n / 2);
  const median = n ? (sorted[center] + sorted[Math.floor((n - 1) / 2)]) / 2 : null;
  const percentile = (p) => (warm && n >= 20 ? sorted[Math.ceil(n * p) - 1] : null);
  return { n, median_ms: median, p50_ms: percentile(0.5), p95_ms: percentile(0.95) };
}

/** Adapter boundary: do not persist the transcript or count internal output as visible text. */
export function firstVisibleText(events) {
  const visible = events.filter(
    (e) =>
      e?.kind === 'assistant_text' &&
      e.visible === true &&
      typeof e.text === 'string' &&
      e.text.trim() &&
      time(e.at_ms),
  );
  return visible.length ? visible.reduce((first, e) => Math.min(first, e.at_ms), Infinity) : null;
}

function validateMetricKind(row, kind) {
  if (kind === 'simulation' && row.first_action_ms !== null)
    throw new Error('simulation_is_not_native');
  if (kind !== 'simulation' && row.mock_first_action_ms !== null)
    throw new Error('classified_mock');
}

function applyCaseGate(row) {
  if (!row.id.startsWith('cancel_') || row.status === 'skipped') return row;
  const verdict =
    row.status === 'pass' && row.cancel_ack_ms !== row.evidence?.ack_ms
      ? { ok: false, reason: 'ack_does_not_match_evidence' }
      : checkCancellation(row.evidence ?? {});
  return {
    ...row,
    status: !verdict.ok && row.status === 'pass' ? 'fail' : row.status,
    gate: verdict,
  };
}

function validateRow(row, kind) {
  if (
    !CASES.includes(row.id) ||
    !STATUSES.includes(row.status) ||
    METRICS.some((m) => row[m] !== null && !time(row[m]))
  )
    throw new Error('invalid_case');
  if (row.status === 'skipped' && (!row.reason || METRICS.some((m) => row[m] !== null)))
    throw new Error('invalid_skip');
  validateMetricKind(row, kind);
  const primary =
    row.id === 'first_action' && kind === 'simulation' ? 'mock_first_action_ms' : SPECS[row.id];
  if (METRICS.some((m) => m !== primary && row[m] !== null)) throw new Error('mixed_case_metrics');
  if (row.status === 'pass' && !time(row[primary])) throw new Error('pass_without_observation');
  return applyCaseGate(row);
}

export function summarizeGroup({
  kind,
  variant,
  cache,
  model_mode,
  input_driver,
  oracle,
  dpi,
  resolution,
  browser_version = null,
  device_scale_factor = null,
  rows,
}) {
  if (
    !GROUPS.includes(kind) ||
    !['cold', 'warm'].includes(cache) ||
    !variant ||
    !model_mode ||
    !input_driver ||
    !oracle ||
    !rows.length
  )
    throw new Error('invalid_group');
  const results = rows.map((r) => validateRow(r, kind));
  const attempted = results.filter((r) => r.status !== 'skipped');
  if (
    (kind === 'simulation' && input_driver !== 'mock') ||
    (kind !== 'simulation' && input_driver === 'mock') ||
    (attempted.length &&
      (input_driver === 'not_run' || oracle === 'not_run' || model_mode === 'not_run')) ||
    (kind === 'windows_real' &&
      attempted.length &&
      (input_driver !== 'windows_native' || !dpi || !resolution))
  )
    throw new Error('invalid_driver');
  const successes = attempted.filter((r) => r.status === 'pass');
  const by_case = Object.fromEntries(
    CASES.map((id) => {
      const wanted = results.filter((r) => r.id === id);
      if (!wanted.length) throw new Error('missing_case');
      const good = successes.filter((r) => r.id === id);
      return [
        id,
        {
          planned: wanted.length,
          attempted: wanted.filter((r) => r.status !== 'skipped').length,
          successes: good.length,
          metrics: Object.fromEntries(
            METRICS.map((m) => [
              m,
              timing(
                good.flatMap((r) => (r[m] === null ? [] : [r[m]])),
                cache === 'warm',
              ),
            ]),
          ),
        },
      ];
    }),
  );
  return {
    kind,
    variant,
    cache,
    model_mode,
    input_driver,
    oracle,
    dpi,
    resolution,
    browser_version,
    device_scale_factor,
    planned: rows.length,
    attempted: attempted.length,
    successes: successes.length,
    coverage: {
      attempted_cases: new Set(attempted.map((r) => r.id)).size,
      planned_cases: CASES.length,
    },
    by_case,
    rows: results,
    status: attempted.some((r) => r.status !== 'pass')
      ? 'fail'
      : !attempted.length
        ? 'skipped'
        : attempted.length < rows.length
          ? 'partial'
          : 'pass',
  };
}

export function makeReport(environment, datasets) {
  if (
    !/^[a-f0-9]{40}$/.test(environment.sha ?? '') ||
    !environment.os ||
    !environment.os_build ||
    !environment.node ||
    !environment.arch
  )
    throw new Error('invalid_environment');
  const groups = datasets.map(summarizeGroup);
  if (
    GROUPS.some((g) => !groups.some((row) => row.kind === g)) ||
    new Set(groups.map((g) => JSON.stringify([g.kind, g.variant, g.cache]))).size !== groups.length
  )
    throw new Error('invalid_group_coverage');
  return {
    schema_version: 1,
    environment,
    groups,
    gate: groups.some((g) => g.status === 'fail')
      ? 'fail'
      : groups.some((g) => g.status !== 'pass')
        ? 'partial'
        : 'pass',
  };
}
