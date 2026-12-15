/**
 * Estadísticas de la batería end-to-end: pass rate honesto, flakes y tendencia.
 *
 * Un resultado es { flow, caseId, run, ok, ms, error? }. Aquí no se ejecuta nada: es
 * lógica pura para que se pueda probar y para que el informe del PC real y el del
 * entorno simulado se calculen igual.
 *
 * - Un caso es FLAKY si en sus repeticiones salió bien al menos una vez y mal al menos
 *   otra. Un caso que siempre falla no es flaky: está roto.
 * - El pass rate se da junto a su cota inferior de Wilson al 95 %: «3 de 3» no prueba
 *   100 %, y con pocas repeticiones el informe lo dice en vez de presumir.
 */

const Z95 = 1.959963984540054;

/** Cota inferior del intervalo de Wilson (95 %) para `passes` de `runs`. */
export function wilsonLower(passes, runs) {
  if (runs <= 0) return 0;
  const p = passes / runs;
  const z2 = Z95 * Z95;
  const denom = 1 + z2 / runs;
  const centre = p + z2 / (2 * runs);
  const margin = Z95 * Math.sqrt((p * (1 - p)) / runs + z2 / (4 * runs * runs));
  return Math.max(0, (centre - margin) / denom);
}

function percentile(sorted, q) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function tally(items) {
  const runs = items.length;
  const passes = items.filter((r) => r.ok).length;
  const ms = items.map((r) => r.ms).sort((a, b) => a - b);
  return {
    runs,
    passes,
    rate: runs === 0 ? 0 : passes / runs,
    wilsonLower: wilsonLower(passes, runs),
    medianMs: percentile(ms, 0.5),
    p95Ms: percentile(ms, 0.95),
  };
}

/** @param {Array<{flow:string,caseId:string,run:number,ok:boolean,ms:number,error?:string}>} results
 *  @param {{critical?: string[]}} [opts] flujos críticos (dinero, seguridad...) */
export function summarize(results, opts = {}) {
  const critical = new Set(opts.critical ?? []);
  const byCase = new Map();
  for (const r of results) {
    const key = `${r.flow}::${r.caseId}`;
    if (!byCase.has(key)) byCase.set(key, { flow: r.flow, caseId: r.caseId, items: [] });
    byCase.get(key).items.push(r);
  }
  const cases = [...byCase.values()]
    .map(({ flow, caseId, items }) => {
      const t = tally(items);
      const lastError = [...items].reverse().find((r) => !r.ok)?.error;
      return {
        flow,
        caseId,
        ...t,
        flaky: t.passes > 0 && t.passes < t.runs,
        broken: t.runs > 0 && t.passes === 0,
        ...(lastError ? { lastError } : {}),
      };
    })
    .sort((a, b) => (a.flow + a.caseId).localeCompare(b.flow + b.caseId));
  const flows = {};
  for (const flow of [...new Set(results.map((r) => r.flow))].sort()) {
    const items = results.filter((r) => r.flow === flow);
    flows[flow] = { ...tally(items), critical: critical.has(flow) };
  }
  return {
    global: tally(results),
    flows,
    cases,
    flaky: cases.filter((c) => c.flaky).map((c) => `${c.flow}/${c.caseId}`),
    broken: cases.filter((c) => c.broken).map((c) => `${c.flow}/${c.caseId}`),
  };
}

/**
 * ¿Cumple los umbrales? Un flujo crítico exige `minCritical` sobre el pass rate
 * observado Y cero casos flaky (un fallo intermitente en dinero o seguridad no se
 * compensa con las veces que salió bien).
 */
export function evaluate(summary, t = {}) {
  const minGlobal = t.minGlobal ?? 0.95;
  const minCritical = t.minCritical ?? 1;
  const maxFlaky = t.maxFlaky ?? 0;
  const failures = [];
  if (summary.global.runs === 0) failures.push('no se ejecutó ningún caso');
  if (summary.global.runs > 0 && summary.global.rate < minGlobal) {
    failures.push(
      `global ${pct(summary.global.rate)} < ${pct(minGlobal)} (${summary.global.passes}/${summary.global.runs})`,
    );
  }
  for (const [flow, f] of Object.entries(summary.flows)) {
    if (f.critical && f.rate < minCritical) {
      failures.push(`flujo crítico ${flow} ${pct(f.rate)} < ${pct(minCritical)}`);
    }
  }
  for (const c of summary.cases) {
    if (summary.flows[c.flow]?.critical && c.flaky) {
      failures.push(`flake en flujo crítico: ${c.flow}/${c.caseId}`);
    }
  }
  if (summary.flaky.length > maxFlaky) {
    failures.push(
      `${summary.flaky.length} casos flaky (máximo ${maxFlaky}): ${summary.flaky.join(', ')}`,
    );
  }
  return { ok: failures.length === 0, failures };
}

export function pct(x) {
  return `${(x * 100).toFixed(1)} %`;
}

/** Cambios respecto al informe anterior: casos que empeoraron, mejoraron o son nuevos. */
export function trend(previous, current) {
  const prev = new Map((previous?.cases ?? []).map((c) => [`${c.flow}::${c.caseId}`, c]));
  const worse = [];
  const better = [];
  const added = [];
  for (const c of current.cases) {
    const p = prev.get(`${c.flow}::${c.caseId}`);
    if (!p) {
      added.push(`${c.flow}/${c.caseId}`);
      continue;
    }
    if (c.rate < p.rate) worse.push({ id: `${c.flow}/${c.caseId}`, from: p.rate, to: c.rate });
    else if (c.rate > p.rate)
      better.push({ id: `${c.flow}/${c.caseId}`, from: p.rate, to: c.rate });
  }
  const globalDelta = previous ? current.global.rate - previous.global.rate : null;
  return { globalDelta, worse, better, added };
}

export function markdown(summary, verdict, meta = {}, tr = null) {
  const out = [];
  out.push(`# Batería E2E${meta.label ? `: ${meta.label}` : ''}`);
  if (meta.partialOnly) {
    out.push('');
    out.push(
      `> Ejecución parcial: solo el flujo «${meta.partialOnly}». No sustituye al informe global.`,
    );
  }
  out.push('');
  if (meta.when) out.push(`Fecha: ${meta.when}${meta.target ? ` · Entorno: ${meta.target}` : ''}`);
  if (meta.commit) out.push(`Commit: ${meta.commit}`);
  if (meta.measurement?.mode === 'scripted') out.push('Modo: guionizado, sin modelo real.');
  if (meta.measurement?.mode === 'real') {
    out.push(`Modo: modelo real solicitado (${meta.measurement.modelId}).`);
  }
  out.push('');
  out.push(
    `**${verdict.ok ? 'CUMPLE' : 'NO CUMPLE'}**: global ${pct(summary.global.rate)} (${summary.global.passes}/${summary.global.runs}), cota inferior 95 %: ${pct(summary.global.wilsonLower)}`,
  );
  if (tr?.globalDelta != null) {
    const d = tr.globalDelta * 100;
    out.push(`Respecto al informe anterior: ${d >= 0 ? '+' : ''}${d.toFixed(1)} puntos.`);
  }
  if (verdict.failures.length) {
    out.push('', '## Fallos de umbral', ...verdict.failures.map((f) => `- ${f}`));
  }
  if (meta.skippedFlows?.length) {
    out.push(
      '',
      '## Cobertura no ejecutada en esta pasada',
      ...meta.skippedFlows.map((f) => `- ${f}`),
    );
  }
  out.push(
    '',
    '## Flujos',
    '',
    '| Flujo | Crítico | Pass | Cota 95 % | Mediana ms | p95 ms |',
    '|---|---|---:|---:|---:|---:|',
  );
  for (const [flow, f] of Object.entries(summary.flows)) {
    out.push(
      `| ${flow} | ${f.critical ? 'sí' : 'no'} | ${pct(f.rate)} (${f.passes}/${f.runs}) | ${pct(f.wilsonLower)} | ${f.medianMs} | ${f.p95Ms} |`,
    );
  }
  if (summary.flaky.length) out.push('', '## Flakes', ...summary.flaky.map((c) => `- ${c}`));
  if (summary.broken.length)
    out.push('', '## Rotos (fallan siempre)', ...summary.broken.map((c) => `- ${c}`));
  const failing = summary.cases.filter((c) => c.lastError);
  if (failing.length) {
    out.push('', '## Último error por caso');
    for (const c of failing)
      out.push(`- ${c.flow}/${c.caseId}: ${String(c.lastError).slice(0, 300)}`);
  }
  if (tr?.worse.length)
    out.push(
      '',
      '## Empeoraron',
      ...tr.worse.map((w) => `- ${w.id}: ${pct(w.from)} a ${pct(w.to)}`),
    );
  if (tr?.better.length)
    out.push(
      '',
      '## Mejoraron',
      ...tr.better.map((w) => `- ${w.id}: ${pct(w.from)} a ${pct(w.to)}`),
    );
  out.push('');
  return out.join('\n');
}
