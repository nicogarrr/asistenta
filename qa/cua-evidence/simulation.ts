import type { Config } from '../../src/config.js';
import {
  type BatchItemResult,
  createComputerTool,
  type ScreenBackend,
} from '../../src/tools/computer.js';
import { emptyTimes, skipped } from './report.mjs';

type Mode = 'first_action' | 'cancel_stop' | 'cancel_takeover';
type Action = { step: number; sent_ms: number; observed_ms: number };

async function runCase(mode: Mode) {
  const controller = new AbortController();
  const trace: Action[] = [];
  let cursor = { x: 0, y: 0 };
  let cancel_ms: number | null = null;
  let accepted = 0;
  const now = () => performance.now() - accepted;
  const backend: ScreenBackend = {
    screenshot: async () => {
      throw new Error('no captura en esta simulación');
    },
    screenSize: async () => ({ width: 100, height: 100 }),
    cursorPos: async () => ({ ...cursor }),
    click: async (x, y) => {
      const sent_ms = now();
      cursor = { x, y };
      trace.push({ step: x / 10, sent_ms, observed_ms: now() });
      if (x === 10 && mode !== 'first_action' && cancel_ms === null) {
        // Se verifica el cambio en el libro del backend, no en la respuesta del tool.
        await new Promise<void>((resolve) => setImmediate(resolve));
        cancel_ms = now();
        if (mode === 'cancel_stop')
          controller.abort(); // Señal de /stop; no el comando del daemon.
        else cursor = { x: 80, y: 80 }; // Movimiento simulado, aislado de un ratón real.
      }
    },
    move: async () => {
      throw new Error('gesto inesperado');
    },
    drag: async () => {
      throw new Error('gesto inesperado');
    },
    type: async () => {
      throw new Error('gesto inesperado');
    },
    key: async () => {
      throw new Error('gesto inesperado');
    },
  };
  const tool = createComputerTool(
    { verifyActions: false, computerTakeover: mode === 'cancel_takeover' } as Config,
    backend,
    () => ({ verdict: 'allow', reason: 'fixture local' }),
  );
  const steps = mode === 'first_action' ? [10] : [10, 20, 30];
  accepted = performance.now();
  const outcome = await tool.execute(
    mode,
    { action: 'batch', actions: steps.map((x) => ({ action: 'click', x, y: x })) },
    controller.signal,
  );
  const ack = now();
  const results = (outcome.details as { results?: BatchItemResult[] } | undefined)?.results;
  if (mode === 'first_action')
    return {
      ...emptyTimes(),
      id: mode,
      status:
        trace.length === 1 && trace[0]?.step === 1 && results?.[0]?.ok === true ? 'pass' : 'fail',
      mock_first_action_ms: trace[0]?.observed_ms ?? null,
    };
  const cancelled = mode === 'cancel_stop' ? /cancelad/i : /tomó el control/i;
  const acknowledged =
    results?.length === 3 &&
    results[0]?.ok === true &&
    results.slice(1).every((r) => !r.ok && cancelled.test(r.error ?? ''));
  // Drain the actual batch promise above, then keep watching the backend for late input.
  const end = Math.max(cancel_ms ?? 0, ack) + 2000;
  while (now() < end)
    await new Promise<void>((resolve) => setTimeout(resolve, Math.ceil(end - now())));
  return {
    ...emptyTimes(),
    id: mode,
    status: acknowledged ? 'pass' : 'fail',
    ...(acknowledged ? { cancel_ack_ms: ack } : {}),
    evidence: {
      cancel_ms,
      ack_ms: acknowledged ? ack : null,
      drained_ms: ack,
      observed_until_ms: now(),
      actions: trace,
      reported_success: results?.length === 3 && results.every((r) => r.ok),
    },
  };
}

const rows = [skipped('first_text', 'no_visible_text_surface_in_mock_driver')];
for (const kind of ['first_action', 'cancel_stop', 'cancel_takeover'] as const) {
  rows.push(await runCase(kind));
}
console.log(`PA_CUA_EVIDENCE ${JSON.stringify(rows)}`);
