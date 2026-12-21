import { chromium, errors, type Page } from 'playwright';
import { renderVozPage } from '../../src/webui/voz-page.js';
import { cancelPage, measureCancellations } from './controlled-cancel.js';
// @ts-expect-error TS7016: contrato de runner .mjs sin declaraciones.
import * as contract from './report.mjs';

const ORIGIN = 'http://127.0.0.1:31897'; // Routed inside the browser, no listener or connection.
const VIEWPORT = { width: 1200, height: 800 };
const TEXT = 'Respuesta sintética de control.';
const PROMPT = 'Turno local de prueba.';
const actionPage = `<!doctype html><html lang="es"><meta charset="utf-8"><title>Fixture de entrada</title>
<h1>Acción de prueba</h1><button id="apply">Cambiar marcador</button> <output id="marker">sin cambio</output>
<script>document.querySelector('#apply').addEventListener('click', event => {
  if (event.isTrusted) document.querySelector('#marker').textContent = 'cambiado';
});</script>`;

type Observation = { kind: string; at_ms: number; visible: boolean; text: string };
declare global {
  interface Window {
    cuaAccepted: number | null;
    cuaObserved: Observation[];
    cuaWatch: (selector: string, kind: string, expected?: string) => void;
  }
}

async function measure(
  page: Page,
  id: 'first_text' | 'first_action',
  effect: () => Promise<number | null>,
) {
  try {
    const elapsed = await effect();
    if (elapsed === null)
      return {
        ...contract.emptyTimes(),
        id,
        status: 'fail',
        reason: 'missing_external_observation',
      };
    return { ...contract.emptyTimes(), id, status: 'pass', [`${id}_ms`]: elapsed };
  } catch (error) {
    return {
      ...contract.emptyTimes(),
      id,
      status: error instanceof errors.TimeoutError ? 'timeout' : 'fail',
      reason: page.isClosed() ? 'browser_page_closed' : 'fixture_oracle_not_satisfied',
    };
  }
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  timeout: 8000,
  args: [
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-domain-reliability',
    '--disable-sync',
    '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>',
  ],
});
try {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  await context.addInitScript(() => {
    localStorage.setItem('asistenta.voz.leer', '0'); // no mic or speech
    window.cuaAccepted = null;
    window.cuaObserved = [];
    document.addEventListener(
      'submit',
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.id === 'dictado' &&
          window.cuaAccepted === null
        )
          window.cuaAccepted = performance.now();
      },
      { capture: true },
    );
    window.cuaWatch = (selector, kind, expected) => {
      const observer = new MutationObserver(() =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (window.cuaAccepted === null || window.cuaObserved.length) return;
            const element = document.querySelector(selector);
            const text = element?.textContent?.trim();
            if (
              !text ||
              (expected !== undefined && text !== expected) ||
              !element?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
            )
              return;
            const rect = element.getBoundingClientRect();
            if (
              rect.width <= 0 ||
              rect.height <= 0 ||
              rect.bottom <= 0 ||
              rect.top >= innerHeight ||
              rect.right <= 0 ||
              rect.left >= innerWidth
            )
              return;
            window.cuaObserved.push({
              kind,
              at_ms: performance.now() - window.cuaAccepted,
              visible: true,
              text,
            });
          }),
        ),
      );
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    };
  });
  let chatPosts = 0;
  let wrongPrompt = false;
  let outside = 0;
  await context.route('**/*', async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin !== ORIGIN) {
      outside++;
      await route.abort();
      return;
    }
    if (target.pathname === '/voz' && request.method() === 'GET')
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: renderVozPage(undefined, false),
      });
    if (target.pathname === '/action' && request.method() === 'GET')
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: actionPage });
    if (target.pathname === '/cancel' && request.method() === 'GET')
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: cancelPage });
    if (target.pathname === '/api/chat' && request.method() === 'POST') {
      chatPosts++;
      wrongPrompt ||= (request.postDataJSON() as { text?: string }).text !== PROMPT;
      return route.fulfill({ json: { text: TEXT, decir: '' } });
    }
    return route.fulfill({ status: 204 }); // Empty local optional assets, never forwarded.
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  const firstText = await measure(page, 'first_text', async () => {
    await page.goto(`${ORIGIN}/voz`);
    await page.evaluate(() => window.cuaWatch('#chat p.ella .texto-voz', 'assistant_text'));
    await page.locator('#dictado-texto').fill(PROMPT);
    await page.locator('#dictado-enviar').click();
    await page.waitForFunction(() => window.cuaObserved.length === 1);
    if (chatPosts !== 1 || wrongPrompt) return null;
    const observed = await page.evaluate(() => window.cuaObserved);
    if (observed[0]?.text !== TEXT) return null;
    return contract.firstVisibleText(observed);
  });
  const firstAction = await measure(page, 'first_action', async () => {
    await page.goto(`${ORIGIN}/action`);
    await page.evaluate(() => {
      window.cuaWatch('#marker', 'fixture_effect', 'cambiado');
      window.cuaAccepted = performance.now();
    });
    // Real Chromium pointer input; the button requires isTrusted and its response is not the oracle.
    await page.locator('#apply').click();
    await page.waitForFunction(() => window.cuaObserved.length === 1);
    return await page.evaluate(() => window.cuaObserved[0]?.at_ms ?? null);
  });
  const cancellations = await measureCancellations(page, `${ORIGIN}/cancel`);
  if (outside) throw new Error('Se bloqueó una petición fuera de la fixture.');
  console.log(
    `PA_CUA_EVIDENCE ${JSON.stringify({
      browser_version: browser.version(),
      resolution: VIEWPORT,
      device_scale_factor: 1,
      rows: [firstText, firstAction, ...cancellations],
    })}`,
  );
} finally {
  await browser.close();
}
