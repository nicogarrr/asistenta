import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({ readFileSyncPaths: [] as string[], readSyncBytes: 0 }));
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  const readFileSync = ((path: unknown, ...rest: unknown[]) => {
    io.readFileSyncPaths.push(String(path));
    return (real.readFileSync as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof real.readFileSync;
  const readSync = ((fd: unknown, buffer: unknown, ...rest: unknown[]) => {
    const n = (real.readSync as (...a: unknown[]) => number)(fd, buffer, ...rest);
    io.readSyncBytes += n;
    return n;
  }) as typeof real.readSync;
  return { ...real, default: { ...real, readFileSync, readSync }, readFileSync, readSync };
});

const {
  appendCallAudit,
  readTailLines,
  readTailLinesAsync,
  rotateCallAuditIfNeeded,
  verifyCallAudit,
  CALL_AUDIT_MAX_BYTES,
} = await import('../src/audit/calls.js');
const {
  getLedgerSummary,
  getLedgerSummaryAsync,
  readCallAudit,
  readRecentCallAudit,
  readRecentCallAuditAsync,
  summarizeCallAudit,
} = await import('../src/audit/query.js');
const { panelActividad, panelActividadAsync } = await import('../src/webui/actividad.js');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers();
});

function tmpFile(name = 'calls.jsonl'): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pa-audit-2473-'));
  dirs.push(dir);
  return { dir, file: join(dir, name) };
}

/** Ledger grande con líneas viejas (>24 h) y unas pocas recientes. */
function bigLedger(file: string, oldLines = 4000, recentLines = 50): void {
  const realNow = Date.now();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(realNow - 48 * 60 * 60 * 1000));
    for (let i = 0; i < oldLines; i++) {
      appendCallAudit(
        {
          callId: `vieja-${i}`,
          tool: i % 10 === 0 ? 'shell' : 'read',
          argsHash: 'x'.repeat(300),
          verdict: i % 25 === 0 ? 'deny' : 'allow',
          isError: i % 40 === 0,
        },
        file,
      );
    }
  } finally {
    vi.useRealTimers();
  }
  for (let i = 0; i < recentLines; i++) {
    appendCallAudit(
      {
        callId: `nueva-${i}`,
        tool: i % 2 === 0 ? 'read' : 'shell',
        argsHash: 'y'.repeat(300),
        verdict: i === 3 ? 'deny' : 'allow',
      },
      file,
    );
  }
}

describe('#2473: la lista se lee desde la cola, no el ledger entero', () => {
  it('panelActividad coincide con la lectura completa, sin readFileSync en caliente', () => {
    const { file } = tmpFile();
    bigLedger(file);
    expect(statSync(file).size).toBeGreaterThan(1_000_000);

    // Oráculo: la lectura completa de siempre.
    const todas = readCallAudit(file);
    const resumen = summarizeCallAudit(todas);
    // Calentar la caché incremental (la primera lectura es completa por diseño).
    getLedgerSummary(file);
    io.readFileSyncPaths.length = 0;
    io.readSyncBytes = 0;

    const panel = panelActividad(file, { limit: 50 });
    expect(panel.ok).toBe(true);
    if (panel.ok) {
      expect(panel.total).toBe(resumen.total);
      expect(panel.permitidas).toBe(resumen.allows);
      expect(panel.denegadas).toBe(resumen.denies);
      expect(panel.fallos).toBe(resumen.errors);
      expect(panel.coinciden).toBe(todas.length);
      expect(panel.llamadas.map((l) => l.herramienta)).toEqual(
        todas
          .slice(-50)
          .reverse()
          .map((l) => l.tool),
      );
      // Solo las recientes están en las últimas 24 h.
      expect(panel.ultimas24h.total).toBe(50);
      expect(panel.ultimas24h.denegadas).toBe(1);
    }
    // En caliente, ni una lectura completa del ledger…
    expect(io.readFileSyncPaths.filter((p) => p === file)).toEqual([]);
    // …y la cola leída es una fracción del fichero.
    expect(io.readSyncBytes).toBeLessThan(statSync(file).size / 2);

    // Con filtro, también desde la cola y con el mismo resultado que el oráculo.
    io.readFileSyncPaths.length = 0;
    io.readSyncBytes = 0;
    const denegadas = readRecentCallAudit(
      file,
      { verdict: 'deny' },
      { limit: 200, sinceMs: Date.now() - 24 * 60 * 60 * 1000 },
    );
    const esperadas = todas.filter((l) => l.verdict === 'deny').reverse();
    expect(denegadas.lines.map((l) => l.callId)).toEqual(esperadas.map((l) => l.callId));
    expect(io.readFileSyncPaths.filter((p) => p === file)).toEqual([]);
  });

  it('la cola crece de ventana hasta cubrir el límite pedido', () => {
    const { file } = tmpFile();
    bigLedger(file, 500, 5);
    const todas = readCallAudit(file);
    const recientes = readRecentCallAudit(
      file,
      {},
      { limit: 200, sinceMs: Date.now() - 24 * 60 * 60 * 1000 },
    );
    expect(recientes.lines.map((l) => l.callId)).toEqual(
      todas
        .slice(-200)
        .reverse()
        .map((l) => l.callId),
    );
    expect(recientes.last24h.total).toBe(5);
  });
});

describe('#2473: caché de verificación por (tamaño, mtime)', () => {
  it('sin cambios no relee; tras un append solo lee lo añadido', () => {
    const { file } = tmpFile();
    bigLedger(file, 200, 10);
    const warm = getLedgerSummary(file);
    expect(warm.summary.total).toBe(210);

    io.readFileSyncPaths.length = 0;
    io.readSyncBytes = 0;
    const again = getLedgerSummary(file);
    expect(again.summary).toEqual(warm.summary);
    expect(io.readFileSyncPaths.filter((p) => p === file)).toEqual([]);
    expect(io.readSyncBytes).toBe(0);

    // Un append actualiza el agregado sin ninguna lectura completa…
    appendCallAudit({ callId: 'nueva-210', tool: 'mail', argsHash: 'z', verdict: 'allow' }, file);
    io.readFileSyncPaths.length = 0;
    io.readSyncBytes = 0;
    const grown = getLedgerSummary(file);
    expect(grown.summary.total).toBe(211);
    expect(grown.summary.byTool).toEqual({ ...warm.summary.byTool, mail: 1 });
    expect(io.readFileSyncPaths.filter((p) => p === file)).toEqual([]);
    // …y leyendo solo unos cientos de bytes, no el fichero entero.
    expect(io.readSyncBytes).toBeLessThan(4096);
    expect(io.readSyncBytes).toBeGreaterThan(0);
  });

  it('un cambio de mtime sin cambio de tamaño invalida la caché', () => {
    const { file } = tmpFile();
    bigLedger(file, 50, 5);
    expect(getLedgerSummary(file).summary.total).toBe(55);
    io.readFileSyncPaths.length = 0;
    utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    const afterTouch = getLedgerSummary(file);
    expect(afterTouch.summary.total).toBe(55);
    expect(io.readFileSyncPaths.filter((p) => p === file).length).toBeGreaterThan(0);
  });

  it('una línea corrupta seguida de un append se denuncia al reconstruir', () => {
    const { file } = tmpFile();
    appendCallAudit({ callId: 'c1', tool: 'read', argsHash: 'a', verdict: 'allow' }, file);
    appendCallAudit({ callId: 'c2', tool: 'read', argsHash: 'b', verdict: 'allow' }, file);
    expect(getLedgerSummary(file).summary.total).toBe(2);
    // Corromper la primera línea y añadir una después: el avance incremental
    // no la ve, pero la reconstrucción completa (aquí, por el cambio de
    // tamaño tras la corrupción) sí la denuncia.
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const first = JSON.parse(lines[0] as string) as { tool: string };
    first.tool = 'shell';
    lines[0] = JSON.stringify(first);
    writeFileSync(file, `${lines.join('\n')}\n`);
    appendCallAudit({ callId: 'c3', tool: 'read', argsHash: 'c', verdict: 'allow' }, file);
    expect(() => getLedgerSummary(file)).toThrow(/línea 1/);
    const panel = panelActividad(file);
    expect(panel).toEqual({ ok: false, error: expect.stringContaining('línea 1') });
  });
});

describe('#2473: rotación de calls.jsonl', () => {
  it('rota por tamaño con un tope pequeño y la generación rotada sigue verificando', () => {
    const { dir, file } = tmpFile();
    appendCallAudit({ callId: 'c1', tool: 'read', argsHash: 'a', verdict: 'allow' }, file);
    appendCallAudit({ callId: 'c2', tool: 'shell', argsHash: 'b', verdict: 'deny' }, file);
    const rotated = rotateCallAuditIfNeeded(file, { maxBytes: 10 });
    expect(rotated).not.toBeNull();
    const month = new Date().toISOString().slice(0, 7);
    expect(rotated?.rotated).toBe(join(dir, `calls-${month}.jsonl`));
    expect(existsSync(file)).toBe(false);
    expect(verifyCallAudit(rotated?.rotated ?? '')).toEqual({ ok: true, entries: 2 });
    expect(rotateCallAuditIfNeeded(file, { maxBytes: 10 })).toBeNull();
  });

  it('append rota solo al superar ~10 MB y la cadena nueva empieza limpia', () => {
    const { dir, file } = tmpFile();
    writeFileSync(file, `${'x'.repeat(CALL_AUDIT_MAX_BYTES + 1)}\n`);
    appendCallAudit({ callId: 'tras-rotar', tool: 'read', argsHash: 'a', verdict: 'allow' }, file);
    const month = new Date().toISOString().slice(0, 7);
    const rotated = join(dir, `calls-${month}.jsonl`);
    expect(existsSync(rotated)).toBe(true);
    expect(statSync(rotated).size).toBeGreaterThan(CALL_AUDIT_MAX_BYTES);
    expect(readCallAudit(file).map((l) => l.callId)).toEqual(['tras-rotar']);
    expect(verifyCallAudit(file)).toEqual({ ok: true, entries: 1 });
  });

  it('rota por mes cuando el mtime es del mes anterior y no colisiona dos veces', () => {
    const { dir, file } = tmpFile();
    appendCallAudit({ callId: 'c1', tool: 'read', argsHash: 'a', verdict: 'allow' }, file);
    const lastMonth = new Date();
    lastMonth.setMonth(lastMonth.getMonth() - 1);
    utimesSync(file, lastMonth, lastMonth);
    const month = lastMonth.toISOString().slice(0, 7);
    const first = rotateCallAuditIfNeeded(file, {});
    expect(first?.rotated).toBe(join(dir, `calls-${month}.jsonl`));
    appendCallAudit({ callId: 'c2', tool: 'read', argsHash: 'b', verdict: 'allow' }, file);
    utimesSync(file, lastMonth, lastMonth);
    const second = rotateCallAuditIfNeeded(file, {});
    expect(second?.rotated).toBe(join(dir, `calls-${month}-2.jsonl`));
    expect(verifyCallAudit(first?.rotated ?? '')).toEqual({ ok: true, entries: 1 });
    expect(verifyCallAudit(second?.rotated ?? '')).toEqual({ ok: true, entries: 1 });
  });

  it('no rota un ledger pequeño del mes en curso', () => {
    const { file } = tmpFile();
    appendCallAudit({ callId: 'c1', tool: 'read', argsHash: 'a', verdict: 'allow' }, file);
    expect(rotateCallAuditIfNeeded(file, {})).toBeNull();
    expect(existsSync(file)).toBe(true);
  });
});

describe('#2473: lecturas asíncronas (el endpoint no bloquea el event loop)', () => {
  it('readTailLinesAsync devuelve lo mismo que la versión síncrona', async () => {
    const { file } = tmpFile();
    bigLedger(file, 100, 5);
    expect(await readTailLinesAsync(file, 10)).toEqual(readTailLines(file, 10));
    expect(await readTailLinesAsync(file, 500)).toEqual(readTailLines(file, 500));
    expect(await readTailLinesAsync(join(tmpdir(), 'no-existe-2473.jsonl'), 10)).toEqual({
      lines: [],
      startsAtBeginning: true,
      anchorHash: '',
    });
    expect(await readTailLinesAsync(file, 0)).toEqual({
      lines: [],
      startsAtBeginning: false,
      anchorHash: '',
    });
  });

  it('panelActividadAsync coincide con el panel síncrono y el oráculo, sin lecturas síncronas en caliente', async () => {
    const { file } = tmpFile();
    bigLedger(file);
    const todas = readCallAudit(file);
    const resumen = summarizeCallAudit(todas);
    // Calentar la caché incremental con la variante asíncrona.
    await getLedgerSummaryAsync(file);
    io.readFileSyncPaths.length = 0;
    io.readSyncBytes = 0;

    const panel = await panelActividadAsync(file, { limit: 50 });
    // En caliente, ni una lectura completa del ledger ni un solo byte por
    // la vía síncrona: todo pasó por node:fs/promises.
    expect(io.readFileSyncPaths.filter((p) => p === file)).toEqual([]);
    expect(io.readSyncBytes).toBe(0);

    expect(panel).toEqual(panelActividad(file, { limit: 50 }));
    expect(panel.ok).toBe(true);
    if (panel.ok) {
      expect(panel.total).toBe(resumen.total);
      expect(panel.permitidas).toBe(resumen.allows);
      expect(panel.denegadas).toBe(resumen.denies);
      expect(panel.fallos).toBe(resumen.errors);
      expect(panel.coinciden).toBe(todas.length);
      expect(panel.llamadas.map((l) => l.herramienta)).toEqual(
        todas
          .slice(-50)
          .reverse()
          .map((l) => l.tool),
      );
      expect(panel.ultimas24h.total).toBe(50);
      expect(panel.ultimas24h.denegadas).toBe(1);
    }
  });

  it('el agregado asíncrono avanza de forma incremental tras un append', async () => {
    const { file } = tmpFile();
    bigLedger(file, 200, 10);
    const warm = await getLedgerSummaryAsync(file);
    expect(warm.summary.total).toBe(210);

    appendCallAudit({ callId: 'nueva-210', tool: 'mail', argsHash: 'z', verdict: 'allow' }, file);
    const grown = await getLedgerSummaryAsync(file);
    expect(grown.summary.total).toBe(211);
    expect(grown.summary.byTool).toEqual({ ...warm.summary.byTool, mail: 1 });
    // La caché es compartida: la versión síncrona ve lo mismo sin releer.
    expect(getLedgerSummary(file).summary).toEqual(grown.summary);
  });

  it('la cola asíncrona denuncia la corrupción igual que la síncrona', async () => {
    const { file } = tmpFile();
    appendCallAudit({ callId: 'c1', tool: 'read', argsHash: 'a', verdict: 'allow' }, file);
    appendCallAudit({ callId: 'c2', tool: 'read', argsHash: 'b', verdict: 'allow' }, file);
    expect((await getLedgerSummaryAsync(file)).summary.total).toBe(2);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const first = JSON.parse(lines[0] as string) as { tool: string };
    first.tool = 'shell';
    lines[0] = JSON.stringify(first);
    writeFileSync(file, `${lines.join('\n')}\n`);
    appendCallAudit({ callId: 'c3', tool: 'read', argsHash: 'c', verdict: 'allow' }, file);
    await expect(getLedgerSummaryAsync(file)).rejects.toThrow(/línea 1/);
    expect(await panelActividadAsync(file)).toEqual({
      ok: false,
      error: expect.stringContaining('línea 1'),
    });
  });

  it('dos peticiones asíncronas concurrentes devuelven lo mismo que la síncrona', async () => {
    const { file } = tmpFile();
    bigLedger(file, 100, 5);
    const [a, b] = await Promise.all([panelActividadAsync(file), panelActividadAsync(file)]);
    expect(a).toEqual(b);
    expect(a).toEqual(panelActividad(file));
    const [x, y] = await Promise.all([
      readRecentCallAuditAsync(file, {}, { limit: 10, sinceMs: Date.now() - 24 * 60 * 60 * 1000 }),
      readRecentCallAuditAsync(file, {}, { limit: 10, sinceMs: Date.now() - 24 * 60 * 60 * 1000 }),
    ]);
    expect(x).toEqual(y);
  });
});
