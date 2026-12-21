import { setTimeout as delay } from 'node:timers/promises';
import { errors, type Page } from 'playwright';
import type { Config } from '../../src/config.js';
import { PanelStop } from '../../src/daemon/panel-stop.js';
import {
  type BatchItemResult,
  createComputerTool,
  type ScreenBackend,
} from '../../src/tools/computer.js';
// @ts-expect-error TS7016: contrato de runner .mjs sin declaraciones.
import * as contract from './report.mjs';

const POINTS = [
  { x: 100, y: 105 },
  { x: 260, y: 105 },
  { x: 420, y: 105 },
];
const TAKEOVER = { x: 780, y: 300 };
const OWNER = 71; // Identidad ficticia, no se conecta Telegram.

type Mode = 'cancel_stop' | 'cancel_takeover';
type Dispatch = { step: number; sent_ms: number };
declare global {
  interface Window {
    cancelCursor: { x: number; y: number };
    cancelEffects: { step: number; observed_ms: number }[];
    cancelTakeover: number | null;
  }
}

export const cancelPage = `<!doctype html><html lang="es"><meta charset="utf-8">
<title>Fixture de parada</title><h1>Lote local de tres cambios</h1>
<p id="cancel-ack" role="status" style="position:absolute;left:43px;top:180px"></p>
${POINTS.map(({ x, y }, i) => `<button data-step="${i + 1}" style="position:absolute;left:${x - 57}px;top:${y - 17}px;width:114px;height:34px">Marcar ${i + 1}</button><output id="mark-${i + 1}" style="position:absolute;left:${x - 57}px;top:${y + 30}px">sin cambio</output>`).join('')}
<script>
window.cancelCursor = { x: 0, y: 0 };
window.cancelEffects = [];
window.cancelTakeover = null;
addEventListener('pointermove', e => {
  if (!e.isTrusted) return;
  window.cancelCursor = { x: e.clientX, y: e.clientY };
  if (e.clientX === ${TAKEOVER.x} && e.clientY === ${TAKEOVER.y}) window.cancelTakeover = performance.now();
});
for (const button of document.querySelectorAll('button[data-step]')) {
  const step = Number(button.dataset.step);
  const mark = document.querySelector('#mark-' + step);
  new MutationObserver(() => requestAnimationFrame(() => requestAnimationFrame(() => {
    const rect = mark.getBoundingClientRect();
    if (mark.textContent === 'cambiado' && mark.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth) {
      window.cancelEffects.push({ step, observed_ms: performance.now() });
    }
  }))).observe(mark, { childList: true });
  button.addEventListener('click', e => { if (e.isTrusted) mark.textContent = 'cambiado'; });
}
</script>`;

/** Ejecutor real del lote; la fixture solo implementa la entrada/pantalla del navegador. */
async function exercise(page: Page, url: string, mode: Mode | 'control') {
  await page.goto(url);
  const controller = new AbortController();
  const stop = new PanelStop(OWNER);
  const unregister = stop.registrar(controller);
  const actions: Dispatch[] = [];
  let cancel_ms: number | null = null;
  let stoppedTurns = 0;
  const unexpected = async (): Promise<never> => {
    throw new Error('fixture_unexpected_action');
  };
  const browserTime = () => page.evaluate(() => performance.now());
  const backend: ScreenBackend = {
    screenSize: async () => ({ width: 1200, height: 800 }),
    cursorPos: async () => page.evaluate(() => window.cancelCursor),
    click: async (x, y) => {
      const step = POINTS.findIndex((p) => p.x === x && p.y === y) + 1;
      const sent_ms = await browserTime();
      actions.push({ step, sent_ms });
      await page.mouse.click(x, y);
      if (step !== 1 || mode === 'control') return;
      // La barrera suelta el primer paso solo tras observar su efecto y solicitar cancelar.
      await page.waitForFunction(() => window.cancelEffects.some((effect) => effect.step === 1));
      if (mode === 'cancel_stop') {
        cancel_ms = await browserTime();
        stoppedTurns = stop.parar(
          {
            channel: 'telegram',
            account: 'main',
            chatId: String(OWNER),
            userId: String(OWNER),
            authorised: true,
            isGroup: false,
            text: '/stop',
            messageId: 'fixture-stop',
            receivedAt: new Date().toISOString(),
          },
          OWNER,
        );
      } else {
        // Gesto externo al backend del lote. El detector lee la posición REAL del puntero de Chrome.
        await page.mouse.move(TAKEOVER.x, TAKEOVER.y);
        cancel_ms = await page.evaluate(() => window.cancelTakeover);
      }
    },
    move: unexpected,
    drag: unexpected,
    type: unexpected,
    key: unexpected,
    screenshot: unexpected,
  };
  const tool = createComputerTool(
    { verifyActions: false, computerTakeover: mode === 'cancel_takeover' } as Config,
    backend,
    () => ({ verdict: 'allow', reason: 'fixture local' }),
  );
  const accepted = await browserTime();
  const relative = (value: number | null) => (value === null ? null : value - accepted);
  try {
    const outcome = await tool.execute(
      mode,
      { action: 'batch', actions: POINTS.map((point) => ({ action: 'click', ...point })) },
      controller.signal,
    );
    const drained_ms = await browserTime();
    const results = (outcome.details as { results?: BatchItemResult[] } | undefined)?.results;
    const reported_success = results?.length === 3 && results.every((r) => r.ok);
    if (mode === 'control') {
      // La misma cola y los mismos puntos deben poder producir los tres efectos sin parar.
      await page.waitForFunction(() => window.cancelEffects.length === 3);
      return (
        (reported_success &&
          actions.length === 3 &&
          (await page.evaluate(
            () => window.cancelEffects.map((e) => e.step).join(',') === '1,2,3',
          ))) ||
        false
      );
    }
    const expected = mode === 'cancel_stop' ? /cancelad/i : /tomó el control/i;
    const productAck =
      cancel_ms !== null &&
      (mode !== 'cancel_stop' || (controller.signal.aborted && stoppedTurns === 1)) &&
      results?.length === 3 &&
      results[0]?.ok === true &&
      results.slice(1).every((r) => !r.ok && expected.test(r.error ?? ''));
    let ack_ms: number | null = null;
    if (productAck) {
      await page.evaluate(() => {
        const status = document.querySelector('#cancel-ack');
        if (status) status.textContent = 'Lote detenido';
      });
      ack_ms = await page.evaluate(
        () =>
          new Promise<number | null>((resolve) => {
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const status = document.querySelector('#cancel-ack');
                const rect = status?.getBoundingClientRect();
                resolve(
                  status?.textContent === 'Lote detenido' &&
                    status.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
                    rect &&
                    rect.width > 0 &&
                    rect.height > 0 &&
                    rect.bottom > 0 &&
                    rect.top < innerHeight &&
                    rect.right > 0 &&
                    rect.left < innerWidth
                    ? performance.now()
                    : null,
                );
              }),
            );
          }),
      );
    }
    const end = Math.max(drained_ms, ack_ms ?? 0) + 2000;
    let now = await browserTime();
    while (now < end) {
      await delay(Math.ceil(end - now));
      now = await browserTime();
    }
    const snapshot = await page.evaluate(() => ({
      now: performance.now(),
      effects: window.cancelEffects,
    }));
    const unexplainedEffect =
      snapshot.effects.some((effect) => !actions.some((a) => a.step === effect.step)) ||
      new Set(snapshot.effects.map((e) => e.step)).size !== snapshot.effects.length;
    const evidence = {
      cancel_ms: relative(cancel_ms),
      ack_ms: relative(ack_ms),
      drained_ms: relative(drained_ms),
      observed_until_ms: relative(snapshot.now),
      actions: actions.map((a) => ({
        step: a.step,
        sent_ms: a.sent_ms - accepted,
        observed_ms: relative(snapshot.effects.find((e) => e.step === a.step)?.observed_ms ?? null),
      })),
      reported_success: reported_success === true,
    };
    const acknowledged = ack_ms !== null;
    return {
      ...contract.emptyTimes(),
      id: mode,
      status: acknowledged && !unexplainedEffect ? 'pass' : 'fail',
      reason: unexplainedEffect
        ? 'unexplained_browser_effect'
        : acknowledged
          ? null
          : 'cancel_ack_not_confirmed',
      cancel_ack_ms: evidence.ack_ms,
      evidence,
    };
  } finally {
    unregister();
  }
}

export async function measureCancellations(page: Page, url: string) {
  const failure = (id: Mode, reason: string, status = 'fail') => ({
    ...contract.emptyTimes(),
    id,
    status,
    reason,
  });
  const errorStatus = (error: unknown) =>
    error instanceof errors.TimeoutError ? 'timeout' : 'fail';
  const cases = ['cancel_stop', 'cancel_takeover'] as const;
  try {
    if ((await exercise(page, url, 'control')) !== true)
      return cases.map((id) => failure(id, 'three_effect_control_failed'));
  } catch (error) {
    return cases.map((id) => failure(id, 'three_effect_control_failed', errorStatus(error)));
  }
  const rows = [];
  for (const id of cases) {
    try {
      rows.push(await exercise(page, url, id));
    } catch (error) {
      rows.push(failure(id, 'cancel_fixture_not_completed', errorStatus(error)));
    }
  }
  return rows;
}
