import type { AgentTool } from '@earendil-works/pi-agent-core';
import { checkUpload, uploadApprovalLine, uploadStillAsApproved } from '../browser/files.js';
import { notePageAfterFailedCall } from '../browser/page-after-call.js';
import {
  type BrowserService,
  type DialogRecord,
  type ExecJsResult,
  expandRef,
  looksLikeCssSelector,
  type ScrollDirection,
  type TargetResult,
  type WaitResult,
} from '../browser/service.js';
import { UNREADABLE_TARGET } from '../browser/target.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import {
  armDesktopSignup,
  signupEmailDomains,
  signupPasswordDomain,
  signupSubmitBlock,
} from '../credentials/signup-guard.js';
import { normalizeDomain, parseSiteKey, siteKey } from '../gestor/login.js';
import { log, logHost } from '../log.js';
import { isPaymentText } from '../permissions.js';
import { vaultGet } from '../vault.js';

/**
 * The browser tool.
 *
 * One tool, several actions, and the ordering guidance is in the description
 * rather than in enforcement: the model reads the description every turn, and a
 * description that explains "snapshot then target by selector" is what actually
 * changes behaviour. Enforcing a strict action order would only produce blocked
 * calls when the model wanted to look again after clicking.
 *
 * Las acciones tipadas cubren lo común; el JavaScript libre del modelo se retiró
 * Playwright so that the common operations do not require writing JS, while
 * (equivalía a ejecutar código con la sesión del navegador: cookies, ficheros, red).
 */

/**
 * Playback control, as fixed actions rather than code the model writes each time.
 *
 * The reason this exists as fixed actions is a measured failure: the agent was asked
 * to play a song, opened YouTube, and then spent five minutes and eighteen calls
 * picking at a search page while a sponsored result sat at the top and a pre-roll
 * played for twenty seconds. Both failures were selector guessing. Here the knowledge
 * lives in one place, is testable, and cannot drift because the model got creative.
 *
 * `state` and `skip_ad` are NOT here: they are methods on the service, because the
 * watcher needs the same code on a timer and a second copy of the skipper is a
 * second thing that can be wrong. `browser/ads.ts` is the only implementation.
 *
 * The old `skip_ad` script is worth remembering: it mixed Playwright's `:has-text()`
 * into a `document.querySelectorAll` call, which throws. Every skip attempt failed with
 * a SyntaxError and the feature had never worked. The live tests caught it the first
 * time they ran.
 */

const MEDIA_SCRIPTS: Record<string, string> = {
  play: `return await page.evaluate(async () => {
  const v = document.querySelector('video');
  if (!v) return { ok: false, reason: 'no hay video' };
  v.muted = false;
  try { await v.play(); } catch (e) { return { ok: false, reason: String(e).slice(0, 80) }; }
  return { ok: true, playing: !v.paused, currentTime: Math.round(v.currentTime) };
});`,

  pause: `return await page.evaluate(() => {
  const v = document.querySelector('video');
  if (!v) return { ok: false, reason: 'no hay video' };
  v.pause();
  return { ok: true, playing: !v.paused, currentTime: Math.round(v.currentTime) };
});`,

  mute: `return await page.evaluate(() => {
  const v = document.querySelector('video');
  if (!v) return { ok: false, reason: 'no hay video' };
  v.muted = true;
  return { ok: true, muted: v.muted };
});`,

  unmute: `return await page.evaluate(() => {
  const v = document.querySelector('video');
  if (!v) return { ok: false, reason: 'no hay video' };
  v.muted = false;
  return { ok: true, muted: v.muted };
});`,

  seek: `return await page.evaluate((secs) => {
  const v = document.querySelector('video');
  if (!v) return { ok: false, reason: 'no hay video' };
  v.currentTime = secs;
  return { ok: true, currentTime: Math.round(v.currentTime) };
}, __SECONDS__);`,
};

const BrowserParams = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('open'),
      Type.Literal('snapshot'),
      Type.Literal('click'),
      Type.Literal('fill'),
      Type.Literal('choose'),
      Type.Literal('press'),
      Type.Literal('wait'),
      Type.Literal('wait_for'),
      Type.Literal('pick'),
      Type.Literal('screenshot'),
      Type.Literal('media'),
      Type.Literal('tabs'),
      Type.Literal('scroll'),
      Type.Literal('hover'),
      Type.Literal('drag'),
      Type.Literal('back'),
      Type.Literal('close'),
      Type.Literal('download'),
      Type.Literal('upload'),
    ]),
    sub: Type.Optional(
      Type.Union(
        [Type.Literal('list'), Type.Literal('new'), Type.Literal('switch'), Type.Literal('close')],
        { description: 'tabs: list|new|switch|close.' },
      ),
    ),
    index: Type.Optional(Type.Number({ description: 'tabs switch/close: 0-based index.' })),
    direction: Type.Optional(
      Type.Union(
        [
          Type.Literal('down'),
          Type.Literal('up'),
          Type.Literal('left'),
          Type.Literal('right'),
          Type.Literal('top'),
          Type.Literal('bottom'),
        ],
        {
          description:
            'scroll: down|up|left|right|top|bottom. Without selector or with, scrolls the page (default down). With a target, direction moves only the named panel; omit direction to bring the target into view.',
        },
      ),
    ),
    amount: Type.Optional(
      Type.Number({ description: 'scroll: pixels for down/up/left/right (default 600).' }),
    ),
    what: Type.Optional(
      Type.String({
        description: 'media: state|skip_ad|play|pause|mute|unmute|seek (ads auto-skip).',
      }),
    ),
    to: Type.Optional(Type.Number({ description: 'media seek: seconds.' })),
    dest: Type.Optional(
      Type.String({ description: 'drag: elemento sobre el que soltar (selector o texto).' }),
    ),
    expect: Type.Optional(
      Type.String({
        description:
          'click selection check: text page MUST show after; missing locks click/choose/fill/press until open/back.',
      }),
    ),
    url: Type.Optional(Type.String({ description: 'open/tabs new: http(s) url.' })),
    selector: Type.Optional(
      Type.String({
        description:
          'click/fill/press/wait: CSS, snapshot ref or visible text. scroll: with direction, use unique CSS or a snapshot ref for the panel in the main document; without direction, CSS/ref/text can bring an element into view.',
      }),
    ),
    text: Type.Optional(Type.String({ description: 'fill/choose: text to type.' })),
    secret_key: Type.Optional(
      Type.String({
        description:
          'fill: vault key site:<domain>:<field>, typed masked end-to-end (mutually exclusive with text).',
      }),
    ),
    option: Type.Optional(
      Type.String({ description: 'choose: suggestion to pick when ambiguous.' }),
    ),
    key: Type.Optional(Type.String({ description: 'press: e.g. "Enter".' })),
    with: Type.Optional(
      Type.String({
        description:
          'wait/wait_for: selector/text. pick: option label. scroll: target alias for selector, with the same rules.',
      }),
    ),
    frame: Type.Optional(
      Type.String({
        description: 'wait/wait_for: CSS of one visible, direct same-origin iframe (optional).',
      }),
    ),
    from: Type.Optional(Type.String({ description: 'pick: field selector/label (required).' })),
    timeoutMs: Type.Optional(
      Type.Number({ description: 'wait/pick/click/fill ms (3000..30000).' }),
    ),
    fullPage: Type.Optional(Type.Boolean({ description: 'screenshot full page.' })),
    full: Type.Optional(Type.Boolean({ description: 'snapshot: list off-screen elements.' })),
    mobile: Type.Optional(Type.Boolean({ description: 'screenshot at 390x844.' })),
    send: Type.Optional(Type.Boolean({ description: 'screenshot: also send image to chat.' })),
    file: Type.Optional(
      Type.String({
        description:
          'upload: file to attach (name in Documents/Desktop/Downloads or created by Asistenta, or its path there). Owner approves each upload showing name+size.',
      }),
    ),
    visible: Type.Optional(
      Type.Boolean({
        description:
          'open: visible window (default headless). Required when user wants to watch or hear media.',
      }),
    ),
  }),
);

/**
 * Lo que se le dice al modelo cuando un clic no cambió nada en la página. Un clic
 * «hecho» no es un clic que funcionó: sin esto el modelo daba por bueno un botón tapado
 * por un aviso de cookies, o volvía a pulsar a ciegas.
 */
export const NO_CHANGE_NOTE =
  'SIN_CAMBIOS: tras el clic la página no cambió (ni dirección, ni texto, ni formulario, ni pestañas). ' +
  'Puede que el clic no hiciera nada (algo encima, botón desactivado, otro elemento). ' +
  'No des por hecho que funcionó: mira la página con snapshot antes de repetirlo o de seguir.';

/**
 * Script for action=fill that verifies what ended up in the field.
 *
 * Autocomplete widgets (Renfe's station boxes, for one) react to the typed text and
 * can leave "MadridMadrid" or a stale suggestion in the input. A bare `fill` reports
 * success anyway, and the agent then searched with a broken origin and gave up. Now
 * the value is read back; when it differs it is cleared and typed again key by key
 * once, and the result states the final value so the agent can see a mismatch
 * instead of assuming it worked.
 */
/** Scopes whose last declared selection expectation failed. Enforced in code. */
const selectionLocked = new Set<string>();

export function buildFillScript(selector: string, value: string): string {
  return fillScriptFor(`page.locator(${JSON.stringify(selector)}).first()`, selector, value);
}

/**
 * The same read-back fill, for a field that was resolved by role, text or label rather
 * than by a CSS selector.
 *
 * There is no honest way to turn "the button labelled Destino" back into a selector, and
 * inventing one is how a fill ends up typing into the wrong box. The resolver hands over
 * the exact expression that found the element instead, and this script uses it.
 */
export function buildFillScriptFor(locatorJs: string, label: string, value: string): string {
  return fillScriptFor(locatorJs, label, value);
}

/** Body shared by both builders: fill once, read back, verify, never rewrite. */
function fillScriptFor(locatorJs: string, label: string, value: string): string {
  const val = JSON.stringify(value);
  const named = JSON.stringify(label);
  return `let loc = ${locatorJs};
const want = ${val};
const norm = (t) => String(t ?? '').trim().toLowerCase();
// Verificación LITERAL y estable: «100» no es «10.0» y «Abc42» no es «abc42».
// Si la página reformatea, se informa del valor final observado SIN atribuir
// equivalencia alguna, y nunca se reescribe.
const matches = (got) => String(got) === want;
let tag = '';
try { tag = await loc.evaluate((el) => el.tagName); } catch { tag = ''; }
// The model names what it sees, and what it sees is often the label: redirect to
// the labelled control instead of failing on an element that takes no text.
if (tag === 'LABEL') {
  try {
    const ctl = await loc.evaluateHandle((el) => el.control || el.querySelector('input, textarea, select'));
    if (ctl && ctl.asElement()) {
      loc = ctl.asElement();
      tag = await loc.evaluate((el) => el.tagName).catch(() => '');
    }
  } catch { /* keep the label and let the normal read-back report it */ }
}
// Resolution can also land on a control that only CONTAINS the field's name (a
// button called "Guardar alias" for a field labelled "Alias"): prefer the field
// the page itself labels with that name, but only when that field is UNIQUE - an
// ambiguous partial label retargets nothing and the read-back reports the miss.
if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
  try {
    const exact = page.getByLabel(${named}, { exact: true });
    let cand = (await exact.count()) === 1 ? exact.first() : null;
    if (!cand) {
      const partial = page.getByLabel(${named}, { exact: false });
      cand = (await partial.count()) === 1 ? partial.first() : null;
    }
    if (cand) {
      const ctag = await cand.evaluate((el) => el.tagName).catch(() => '');
      if (ctag === 'INPUT' || ctag === 'TEXTAREA' || ctag === 'SELECT') {
        loc = cand;
        tag = ctag;
      }
    }
  } catch { /* no unique labelled field: keep the original target */ }
}
if (tag === 'SELECT') {
  const opts = await loc.evaluate((el) => Array.from(el.options).map((o) => ({ t: o.text.trim(), v: o.value, d: o.disabled || (!!o.parentElement && o.parentElement.tagName === 'OPTGROUP' && o.parentElement.disabled) })));
  const w = norm(want);
  const live = opts.filter((o) => !o.d);
  let hit = live.find((o) => norm(o.t) === w) || live.find((o) => norm(o.v) === w);
  if (!hit) {
    const partial = live.filter((o) => w && norm(o.t).includes(w));
    if (partial.length === 1) hit = partial[0];
  }
  if (!hit) {
    return 'ATENCIÓN: la lista ' + ${named} + ' no tiene la opción "' + want + '". Opciones: ' + live.map((o) => '"' + o.t + '"').join(', ') + '.';
  }
  await loc.selectOption({ index: opts.indexOf(hit) });
  await page.waitForTimeout(200);
  const chosen = await loc.evaluate((el) => (el.options[el.selectedIndex] ? el.options[el.selectedIndex].text.trim() : ''));
  if (norm(chosen) !== norm(hit.t)) {
    return 'ATENCIÓN: la lista ' + ${named} + ' quedó en "' + chosen + '" en lugar de "' + hit.t + '".';
  }
  return 'filled ' + ${named} + ' (opción "' + hit.t + '")';
}
await loc.fill(want);
// Read-back con sondeo corto en vez de espera fija: la mayoría de campos quedan
// escritos al instante y la espera fija era el coste principal de cada fill.
// Una LECTURA FALLIDA no vale como verificación: got=null es «no lo sé», y
// «no lo sé» nunca se reporta como acierto.
let got = null;
for (let i = 0; i < 6; i++) {
  got = await loc.inputValue().catch(() => null);
  if (got !== null && matches(got)) break;
  // Con la última lectura nula ya no hay otro sondeo: devuelve INCIERTO sin pausa.
  // Si leímos un valor distinto, conserva la ventana anterior de estabilización.
  if (i < 5 || got !== null) await page.waitForTimeout(50);
}
if (got === null) {
  // Sin lectura real no hay verificación, y reescribir a ciegas puede REPETIR el
  // efecto (la escritura pudo aplicarse y lo que falla es la lectura). No se
  // reescribe: se informa resultado incierto.
  return 'ATENCIÓN: escribí en el campo ' + ${named} + ' pero no he podido leerlo de vuelta; resultado INCIERTO y no he repetido la escritura. Mira la página (snapshot) antes de seguir.';
}
// Una primera lectura buena no basta si la página corrige asíncrona (formateadores
// con debounce): verifica que el valor se mantiene estable antes de darlo por bueno.
await page.waitForTimeout(200);
{
  // El valor tiene que repetirse igual en dos lecturas para contar como estable;
  // si la página no para de corregirlo, el resultado es INCIERTO, no el último valor.
  let estable = false;
  for (let i = 0; i < 4 && !estable; i++) {
    const next = await loc.inputValue().catch(() => null);
    if (next === null) {
      return 'ATENCIÓN: el campo ' + ${named} + ' dejó de poder leerse tras escribir; resultado INCIERTO y no he repetido la escritura.';
    }
    if (next === got) {
      estable = true;
    } else {
      got = next;
      // La última divergencia ya no va seguida de otra lectura.
      if (i < 3) await page.waitForTimeout(150);
    }
  }
  if (!estable) {
    return 'ATENCIÓN: el valor del campo ' + ${named} + ' no se estabiliza tras escribir (la página sigue corrigiéndolo); resultado INCIERTO. Último valor leído: "' + got + '".';
  }
}
// La página pudo reformatear (máscara de fecha, agrupación de IBAN): se informa
// del valor FINAL observado sin atribuir equivalencia, y nunca se reescribe.
if (!matches(got)) {
  return 'El campo ' + ${named} + ' muestra "' + got + '" tras escribir "' + want + '" (la página le dio formato o lo corrigió). NO lo confirmo como equivalente; compruébalo antes de seguir.';
}
return 'filled ' + ${named};`;
}

/**
 * The secret fill channel (fill with `secret_key`) as a FIXED protocol, not a
 * text: the script returns one status TOKEN from a closed set and the tool
 * maps it to a fixed Spanish message. No page-derived string ever crosses -
 * there is nothing to censor, so no partial or escaped fragment of the value
 * can leak through an unknown string.
 *
 * Mechanics, hardened:
 *
 * - Origin binding on a STABLE element: the locator resolves ONCE to an
 *   element handle, and the origin check and the typing run on that same
 *   element in that same frame. A navigation or swap detaches the handle and
 *   every later operation throws, which aborts - it can never retarget the
 *   secret into a new frame. The check also runs again AFTER the write,
 *   before verification.
 * - NO keyboard retry: typing is focus-based and not atomic, so a page can
 *   redirect the remaining characters mid-type. A failed exact fill is a
 *   mismatch for a human, not a retry.
 * - The origin must be https (localhost excepted) on the key's canonical
 *   domain or a subdomain. No URL constructor: the vm sandbox this runs in
 *   has no URL global, so the href is parsed by hand.
 * - Every page operation sits in its own try/catch: Playwright errors can
 *   quote the typed value in their call logs, so no error text leaves here.
 * - Verification is honest: a read-back that cannot run is error_verify,
 *   never an invented match. The comparison is EXACT (a password's case and
 *   spaces are the password).
 */
export type SecretFillStatus =
  | 'filled'
  | 'rejected_origin'
  | 'aborted_after_write'
  | 'error_write'
  | 'error_verify'
  | 'mismatch';

export const SECRET_FILL_STATUSES: readonly SecretFillStatus[] = [
  'filled',
  'rejected_origin',
  'aborted_after_write',
  'error_write',
  'error_verify',
  'mismatch',
];

/** The fixed message for a status token. Inputs are the key's domain only. */
export function secretFillMessage(status: string, domain: string): string {
  switch (status as SecretFillStatus) {
    case 'filled':
      return 'Campo rellenado con el valor del vault (no mostrado).';
    case 'rejected_origin':
      return `RECHAZADO: el campo no está en ${domain} (origen distinto, ilegible o no seguro). No se ha escrito nada.`;
    case 'aborted_after_write':
      return (
        'ATENCIÓN: se intentó escribir el valor del vault y la página cambió durante la operación; ' +
        'se detuvo antes de verificar. Puede haber texto parcial en el campo: revísalo antes de continuar. ' +
        'El valor no se muestra.'
      );
    case 'error_write':
      return 'ATENCIÓN: no se pudo escribir en el campo (valor del vault, no mostrado).';
    case 'error_verify':
      return 'ATENCIÓN: se intentó escribir pero no se pudo verificar el contenido del campo (valor del vault, no mostrado).';
    case 'mismatch':
      return (
        'ATENCIÓN: el campo no quedó con el valor del vault. No se reintenta con el teclado por seguridad ' +
        '(el foco puede cambiar a mitad de la escritura). Revisa el campo (autocompletado, gestor de ' +
        'contraseñas) antes de continuar; el valor no se muestra por seguridad.'
      );
    default:
      // An unknown token says the channel was tampered or broke: fail closed.
      return 'ATENCIÓN: no se pudo verificar el campo (valor del vault, no mostrado).';
  }
}

/** Whether the status means the value actually landed in the field. */
export function secretFillOk(status: string): boolean {
  return status === 'filled';
}

export function buildFillScriptMasked(locatorJs: string, value: string, domain: string): string {
  const val = JSON.stringify(value);
  const dom = JSON.stringify(domain);
  return `const loc = ${locatorJs};
const want = ${val};
const expected = ${dom};
const parse = (href) => {
  const m = /^([a-z][a-z0-9+.-]*):\\/\\/([^/?#]*)/i.exec(String(href ?? ''));
  if (!m) return null;
  let h = m[2];
  const at = h.lastIndexOf('@');
  if (at !== -1) h = h.slice(at + 1);
  const colon = h.indexOf(':');
  if (colon !== -1) h = h.slice(0, colon);
  return { proto: m[1].toLowerCase(), host: h.toLowerCase() };
};
const onExpected = (u) => {
  if (!u) return false;
  const hh = u.host.replace(/^www\\./, '');
  const local = hh === 'localhost' || hh === '127.0.0.1';
  if (u.proto !== 'https' && !local) return false;
  return hh === expected || hh.endsWith('.' + expected);
};
let el;
try {
  el = await loc.elementHandle();
} catch {
  return 'error_write';
}
if (!el) return 'error_write';
const frameOk = async () => {
  try {
    return onExpected(parse(await el.evaluate(() => String(location.href))));
  } catch {
    return false;
  }
};
if (!(await frameOk())) return 'rejected_origin';
try {
  await el.fill(want);
} catch {
  // fill rejected before applying: no write was confirmed.
  return 'error_write';
}
// A write WAS attempted. From here on no message may claim nothing was written.
try {
  await page.waitForTimeout(300);
} catch {
  return 'aborted_after_write';
}
if (!(await frameOk())) return 'aborted_after_write';
let got;
try {
  got = await el.evaluate((e) => (e && typeof e.value === 'string' ? e.value : null));
} catch {
  return 'error_verify';
}
if (got === null) return 'error_verify';
if (got !== want) return 'mismatch';
return 'filled';`;
}

/**
 * After an action, check whether the page is a bot challenge or captcha, and if so stop
 * and hand it to the person. Returns text for the model to relay, or null on a normal page.
 *
 * The agent never tries to solve it: the first time, the user gets a screenshot in the
 * chat and the page in a visible window of the same profile; later checks while it is
 * still on screen only say that it is still waiting. The wording is honest about each
 * step that did not work, and tells the model not to report the task as done.
 */
export async function challengeNote(
  service: BrowserService,
  scope: string,
  sendImage?: (png: Buffer) => Promise<boolean>,
): Promise<{ text: string; kind: string } | null> {
  const found =
    typeof service.detectChallenge === 'function' ? await service.detectChallenge(scope) : null;
  if (!found) return null;
  let host = found.url;
  try {
    host = new URL(found.url).hostname;
  } catch {
    // keep the raw url
  }
  const head = `captcha_detectado (${found.kind}) en ${host}. No intento saltármelo.`;
  const tail =
    'No digas que la tarea está hecha: sigue bloqueada hasta que el usuario lo resuelva y lo confirme; entonces haz snapshot para comprobar que ya no aparece.';
  if (service.isVisible(scope)) {
    return {
      kind: found.kind,
      text: `${head} Sigue en pantalla esperando a que el usuario lo resuelva. ${tail}`,
    };
  }
  let sent = false;
  if (sendImage) {
    try {
      const shot = await service.screenshot(scope);
      sent = await sendImage(Buffer.from(shot.data, 'base64')).catch(() => false);
    } catch {
      sent = false;
    }
  }
  const shown = await service.handToUser(scope);
  const parts = [
    head,
    sent
      ? 'He enviado una captura al usuario.'
      : 'No pude enviar la captura al usuario; díselo tú.',
    shown
      ? 'He abierto la página en una ventana visible: debe resolverlo ahí y avisarte ("listo").'
      : 'No pude abrir la ventana visible; dile que abra esa página él mismo.',
    tail,
  ];
  return { kind: found.kind, text: parts.join(' ') };
}

/** Separator the approval text knows: element description, then the text of its card. */
export const CONTEXT_MARK = '\nCONTEXTO DEL ELEMENTO:\n';

/**
 * Pasado este tiempo entre la lectura del elemento para la pregunta (gateHint) y la
 * ejecución, hubo una espera humana: se vuelve a leer el elemento antes de actuar.
 */
export const TARGET_RECHECK_AFTER_MS = 2_000;

export function createBrowserTool(
  service: BrowserService,
  scopeOf: () => string,
  sendImage?: (png: Buffer) => Promise<boolean>,
): AgentTool<ReturnType<typeof BrowserParams>> & {
  gateHint: (args: Record<string, unknown>) => Promise<string>;
} {
  // Lo que leyó gateHint de cada elemento justo antes de preguntar, para comparar
  // al ejecutar (ver targetDrift).
  const hinted = new Map<string, { base: string; at: number }>();
  const hintKey = (scope: string, action: string, selector: string) =>
    `${scope}\u0000${action}\u0000${selector}`;
  const targetDrift = async (
    scope: string,
    record: Record<string, unknown>,
  ): Promise<string | null> => {
    const action = String(record.action ?? '');
    const selector = typeof record.selector === 'string' ? record.selector : '';
    if (
      !selector ||
      !['click', 'fill', 'press', 'choose', 'download', 'upload', 'drag'].includes(action)
    )
      return null;
    const key = hintKey(scope, action, selector);
    const seen = hinted.get(key);
    hinted.delete(key);
    // Sin lectura previa, o ejecutado al instante (no hubo espera de aprobación):
    // nada que comparar.
    if (!seen || Date.now() - seen.at < TARGET_RECHECK_AFTER_MS) return null;
    if (seen.base === UNREADABLE_TARGET) return null;
    const now = await service.describeTarget(scope, selector).catch(() => UNREADABLE_TARGET);
    if (now === seen.base) return null;
    const short = (s: string) => s.split('\n')[0]?.slice(0, 160) ?? '';
    return (
      `No he hecho ${action === 'click' ? 'clic' : 'la acción'}: el elemento aprobado ` +
      `(«${short(seen.base)}») cambió mientras esperaba la aprobación; ahora el mismo ` +
      `selector apunta a «${short(now)}». Vuelve a mirar la página (snapshot) y pide ` +
      'aprobación otra vez si sigue siendo lo que hay que hacer.'
    );
  };
  // drag tiene DOS extremos vinculados a la aprobación: lo arrastrado y donde se
  // suelta. Cada uno guarda su foto en gateHint y se recontrasta aquí; si cualquiera
  // de los dos cambió mientras esperaba el sí, no se arrastra nada.
  const destDrift = async (
    scope: string,
    record: Record<string, unknown>,
  ): Promise<string | null> => {
    if (String(record.action ?? '') !== 'drag') return null;
    const dest = typeof record.dest === 'string' ? record.dest.trim() : '';
    if (!dest) return null;
    const key = hintKey(scope, 'drag-dest', dest);
    const seen = hinted.get(key);
    hinted.delete(key);
    if (!seen || Date.now() - seen.at < TARGET_RECHECK_AFTER_MS) return null;
    if (seen.base === UNREADABLE_TARGET) return null;
    const now = await service.describeTarget(scope, dest).catch(() => UNREADABLE_TARGET);
    if (now === seen.base) return null;
    const short = (s: string) => s.split('\n')[0]?.slice(0, 160) ?? '';
    return (
      'No he arrastrado: el destino aprobado ' +
      `(«${short(seen.base)}») cambió mientras esperaba la aprobación; ahora «${dest}» ` +
      `apunta a «${short(now)}». Vuelve a mirar la página (snapshot) y pide aprobación otra vez.`
    );
  };
  const tool: AgentTool<ReturnType<typeof BrowserParams>> & {
    gateHint: (args: Record<string, unknown>) => Promise<string>;
  } = {
    name: 'browser',
    label: 'Browser',
    description: [
      'Control a real browser (prefer over computer: uses DOM).',
      'Flow: 1) action=open at site root (never guess deep URLs); visible: true if user wants to watch/hear (headless: no audio, nothing shown).',
      '2) action=snapshot to read page text and elements (ref/selector); full: true lists off-screen elements.',
      '3) action=click/fill/press/choose/pick via snapshot refs or visible text; action=back/tabs/close for navigation and tab management. download (selector) saves to Asistenta downloads (no executables); upload (selector, file in Documents/Desktop/Downloads) selects a file; the page may send it automatically. Both ask owner every time.',
      'Menus that only open on mouseover: action=hover on the trigger first, then click the item. Sortable lists/cards: action=drag (selector, dest).',
      'Scroll: omit the target to scroll the page; use direction plus unique CSS or a snapshot ref for a panel in the main document to move that panel; omit direction and give CSS, ref or visible text to bring an element into view.',
      '4) action=screenshot only for canvas/video/rendered UI (send=true to show user).',
      'BEFORE SAYING NOT THERE: scroll, click "Ver más"/"Siguiente", snapshot again until nothing new loads.',
      'Autocomplete/dropdowns: use action=choose (selector, text, option if ambiguous) or action=pick (from, with) instead of fill+click.',
      'Waiting: action=wait (or wait_for) with selector/text instead of blind delays. For one known iframe on the same origin, pass its exact CSS in frame; this only reads it.',
      'Logins/payments: never ask/type passwords or cards; fill secret_key (site:<domain>:<field>) for vault logins. Verify selections (snapshot/expect=) before continuing.',
      'Captchas: result "captcha_detectado" = stop, tell user (screenshot+visible window handed over); never bypass.',
      'Media: ads auto-skip; never click "Patrocinado"/"Ad". Never claim success on ok:false/unverified.',
    ].join('\n'),
    parameters: BrowserParams(),
    // Sequential: the page is one shared object, and two actions in flight at once
    // race on the same navigation.
    executionMode: 'sequential',
    // Read by the agent before the permission gate runs: the page's own words about the
    // element the model is about to act on.
    gateHint: async (args: Record<string, unknown>) => {
      expandRefArgs(args);
      const action = String(args.action ?? '');
      const selector = typeof args.selector === 'string' ? args.selector : '';
      // hover también describe su objetivo: sin esto la aprobación no mostraba el
      // elemento y el matcher de efectos se quedaba sin evidencia (_target vacío).
      if (
        !selector ||
        !['click', 'fill', 'press', 'choose', 'download', 'upload', 'drag', 'hover'].includes(
          action,
        )
      )
        return '';
      const base = await service.describeTarget(scopeOf(), selector);
      hinted.set(hintKey(scopeOf(), action, selector), { base, at: Date.now() });
      // drag: la aprobación cubre también el destino; se describe y se fotografía
      // para recontrastarlo al ejecutar (destDrift).
      let destHint = '';
      if (action === 'drag' && typeof args.dest === 'string' && args.dest.trim()) {
        const dest = args.dest.trim();
        const destBase = await service.describeTarget(scopeOf(), dest);
        hinted.set(hintKey(scopeOf(), 'drag-dest', dest), { base: destBase, at: Date.now() });
        destHint = `\nSoltar sobre: ${destBase}`;
      }
      // A selection (store, product, option) is judged by the card it belongs to, not by
      // the button's own label: show that card's text next to the element.
      let ctx =
        action === 'click' || action === 'choose'
          ? await service.describeContext(scopeOf(), selector).catch(() => '')
          : '';
      if (action === 'download') {
        ctx =
          'Descarga a la carpeta acotada de Asistenta (no a Descargas del PC): ' +
          'ejecutables y scripts se rechazan, tope 50 MB.';
      }
      if (action === 'upload') {
        const file = typeof args.file === 'string' ? args.file : '';
        // Pinta el fichero exacto (nombre, tamaño, ruta) y guarda la foto
        // anti-cambio: si cambia tras el sí, no sube (files.ts).
        ctx = file ? uploadApprovalLine(file) : 'Sin fichero: no se subirá nada.';
      }
      const target = ctx ? `${base}${destHint}${CONTEXT_MARK}${ctx}` : `${base}${destHint}`;
      // Only for targets that read like money: the confirmation shows what is being paid.
      if (!isPaymentText(target)) return target;
      const summary = await service.summarisePage(scopeOf()).catch(() => '');
      return summary ? `${target}\nRESUMEN DE LA PÁGINA:\n${summary}` : target;
    },
    execute: async (_id, args, signal) => {
      const scope = scopeOf();
      // Parada segura: esta herramienta ignoraba la señal de aborto y sus efectos
      // (un clic, un fill) llegaban DESPUÉS de cerrado el turno. Se mira al entrar
      // y justo antes de despachar la acción, tras las relecturas anti-cambio.
      const paradaSolicitada = (): Error =>
        new Error(
          'cancelada: la ejecución se paró antes de esta acción del navegador (parada solicitada)',
        );
      if (signal?.aborted) throw paradaSolicitada();
      const record = args as unknown as Record<string, unknown>;
      expandRefArgs(record);
      // El elemento que Nico aprobó tiene que ser el que recibe la acción. Si entre
      // la pregunta y la respuesta (una aprobación lenta) la página cambió y el mismo
      // selector apunta ahora a otro elemento, no se actúa: se avisa y se vuelve a mirar.
      const drift = await targetDrift(scope, record);
      if (drift) {
        return {
          content: [{ type: 'text', text: drift }],
          details: { action: String(record.action ?? ''), targetChanged: true },
        };
      }
      const driftDest = await destDrift(scope, record);
      if (driftDest) {
        return {
          content: [{ type: 'text', text: driftDest }],
          details: { action: String(record.action ?? ''), destChanged: true },
        };
      }
      if (
        selectionLocked.has(scope) &&
        ['click', 'choose', 'fill', 'press', 'download', 'upload', 'drag'].includes(
          String(args.action),
        )
      ) {
        throw new Error(
          'SELECCION_NO_CORROBORADA: la última selección no mostró el texto esperado. ' +
            'Acciones bloqueadas; informa de la discrepancia al usuario, o usa open/back para reiniciar.',
        );
      }
      if (args.action === 'open' || args.action === 'back') selectionLocked.delete(scope);

      // Justo antes del efecto: las relecturas de drift de arriba pueden tardar
      // (una aprobación lenta) y la parada pudo llegar mientras tanto.
      if (signal?.aborted) throw paradaSolicitada();

      switch (args.action) {
        case 'open': {
          const url = String(record.url ?? '');
          if (!url) throw new Error('la acción open necesita una url');
          const info = await service.open(scope, url, { visible: Boolean(record.visible) });
          log.info('browser open', {
            host: logHost(info.url),
            status: info.status,
            retryFromRoot: info.retryFromRoot ?? false,
          });
          const note = await challengeNote(service, scope, sendImage);
          const body = [`Opened ${info.url}\nTitle: ${info.title}\nHTTP ${info.status ?? '?'}`];
          if (info.retryFromRoot) {
            body.push('The deep url 404d, so this is the site root: navigate from here.');
          }
          if (info.note) body.push(info.note);
          if (note) body.unshift(note.text);
          return {
            content: [
              {
                type: 'text',
                text: `${body.join('\n')}${dialogsNote(service, scope)}${visibleNote(info.visible)}`,
              },
            ],
            details: note ? { ...info, captcha: note.kind } : info,
          };
        }

        case 'snapshot': {
          const text = await service.snapshot(scope, 120, { full: record.full === true });
          const note = await challengeNote(service, scope, sendImage);
          return {
            content: [
              {
                type: 'text',
                text: `${note ? `${note.text}\n` : ''}${text}${visibleNote(windowVisible(service, scope))}`,
              },
            ],
            details: {
              lines: text.split('\n').length,
              visible: windowVisible(service, scope),
              ...(note ? { captcha: note.kind } : {}),
            },
          };
        }

        case 'click': {
          const target = requireTarget(record);
          const result = await service.clickTarget(scope, target, {
            timeoutMs: readTimeout(record),
          });
          const note = await challengeNote(service, scope, sendImage);
          let said = describeTarget(result, { done: 'clicked', missing: 'hacer clic en' });
          if (result.ok && result.pageChanged === false) said += `\n${NO_CHANGE_NOTE}`;
          const expected = record.expect === undefined ? '' : String(record.expect);
          if (expected) {
            // Corroboración adaptativa: antes un sleep fijo de 800 ms y UNA sola
            // lectura. Ahora sondeo cada ~100 ms con el MISMO presupuesto de
            // 800 ms: si la página muestra lo esperado enseguida (lo habitual tras
            // un clic), se responde en ~100 ms en vez de 800. NO_CORROBORADA solo
            // se declara tras agotar el presupuesto, como antes, y la última
            // comprobación cae en el borde (equivalente a la lectura única vieja).
            const budgetMs = 800;
            const pollMs = 100;
            const t0 = Date.now();
            let corroborada = false;
            for (;;) {
              const remaining = budgetMs - (Date.now() - t0);
              if (remaining > 0)
                await new Promise((r) => setTimeout(r, Math.min(pollMs, remaining)));
              if (await service.pageShows(scope, expected).catch(() => false)) {
                corroborada = true;
                break;
              }
              if (Date.now() - t0 >= budgetMs) break;
            }
            if (corroborada) {
              said += `\nSELECCION_CORROBORADA: la página muestra "${expected}".`;
            } else {
              selectionLocked.add(scope);
              said += `\nSELECCION_NO_CORROBORADA: la página NO muestra "${expected}" tras el clic. Acciones bloqueadas.`;
            }
          }
          return {
            content: [
              {
                type: 'text',
                text: `${note ? `${note.text}\n` : ''}${said}${dialogsNote(service, scope)}${visibleNote(result.visible)}`,
              },
            ],
            details: { ...result, ...(note ? { captcha: note.kind } : {}) },
          };
        }

        case 'fill': {
          const target = requireTarget(record);
          const secretKey =
            record.secret_key === undefined ? undefined : String(record.secret_key).trim();
          let value: string;
          let canonicalKey: string | undefined;
          let secretDomain: string | undefined;
          if (secretKey !== undefined) {
            if (record.text !== undefined) {
              throw new Error('la acción fill acepta text o secret_key, no ambos');
            }
            const parsed = parseSiteKey(secretKey);
            if (!parsed) {
              throw new Error(
                'secret_key debe tener la forma site:<dominio>:<campo> ' +
                  '(p. ej. site:seg-social.es:password).',
              );
            }
            // Canonical form: casing in the argument cannot desync from the
            // vault, where keys live in convention lowercase.
            canonicalKey = siteKey(parsed.domain, parsed.field);
            secretDomain = parsed.domain;
            // The key is bound to its origin BEFORE the vault is touched:
            // typing a secret into the wrong page is the one failure no retry
            // undoes. The owning frame is checked again inside the script.
            const probe = await service
              .execJs(scope, 'return String(page.url());')
              .catch(() => null);
            const pageDomain = probe?.text ? normalizeDomain(probe.text) : null;
            if (
              !pageDomain ||
              (pageDomain !== secretDomain && !pageDomain.endsWith(`.${secretDomain}`))
            ) {
              throw new Error(
                `Rechazado: la página actual no es ${secretDomain}. ` +
                  'No se ha tocado el vault ni se ha escrito nada.',
              );
            }
            const stored = await vaultGet(canonicalKey);
            if (stored === undefined) {
              throw new Error(
                `El vault no tiene ningún secreto con la clave ${canonicalKey}. ` +
                  `Nico lo guarda con: pa vault set-stdin ${canonicalKey} (se escribe sin que se vea)`,
              );
            }
            value = stored;
          } else {
            value = String(record.text ?? '');
            if (!value) throw new Error('la acción fill necesita text');
          }
          // Resolved first, and through the same rescue chain as click: a stale
          // selector used to be the end of the turn. The fill itself still goes through
          // the read-back script, which is what catches an autocomplete that mangles
          // what was typed.
          const resolved = await service.resolveTarget(scope, target, {
            timeoutMs: readTimeout(record),
          });
          const secretDetails = canonicalKey ? { secret_key: canonicalKey } : { value };
          if (!resolved.ok) {
            // Secret path: the closed-channel rule covers every exit, so the
            // resolution payload (page-derived) does not cross either - fixed
            // message and allowlist details here as well.
            if (canonicalKey) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `No se encontró el campo para escribir el secreto (clave ${canonicalKey}, valor no mostrado).`,
                  },
                ],
                details: { secret_key: canonicalKey, visible: Boolean(resolved.visible) },
                isError: true,
              };
            }
            return {
              content: [
                {
                  type: 'text',
                  text: `${describeTarget(resolved, { done: 'filled', missing: 'encontrar el campo para escribir en' })}${dialogsNote(service, scope)}${visibleNote(resolved.visible)}`,
                },
              ],
              details: { ...resolved, ...secretDetails },
            };
          }
          if (canonicalKey && secretDomain) {
            // Dedicated secret channel, FIXED PROTOCOL: the script returns one
            // status token from a closed set and the message comes from a
            // fixed map - no page-derived string crosses, so there is nothing
            // to censor (a partial or escaped fragment of the value cannot
            // leak through an unknown string). Errors never propagate verbatim
            // (Playwright can quote the typed value in its call logs), details
            // are an allowlist, and nothing on this path logs code, value or
            // error.
            let status: string;
            try {
              const res: ExecJsResult = await service.execJs(
                scope,
                buildFillScriptMasked(resolved.locatorJs, value, secretDomain),
              );
              status = res.text.trim();
            } catch {
              throw new Error('No se pudo escribir el secreto (valor del vault, no mostrado).');
            }
            // An unknown token is never echoed anywhere: it could carry a
            // fragment of the value, so details record 'unknown' and the
            // message map fails closed.
            const known = SECRET_FILL_STATUSES.includes(status as SecretFillStatus)
              ? status
              : 'unknown';
            const ok = secretFillOk(known);
            return {
              content: [
                {
                  type: 'text',
                  text: `${secretFillMessage(status, secretDomain)}${resolved.how === 'selector' ? '' : ` (resolved as ${resolved.how})`}${visibleNote(resolved.visible)}`,
                },
              ],
              details: {
                secret_key: canonicalKey,
                status: known,
                visible: Boolean(resolved.visible),
                resolvedAs: resolved.how,
              },
              isError: !ok,
            };
          }
          const text = await service.execJs(
            scope,
            buildFillScriptFor(resolved.locatorJs, resolved.selector ?? target, value),
          );
          return {
            content: [
              {
                type: 'text',
                text: `${text.text}${resolved.how === 'selector' ? '' : ` (resolved as ${resolved.how})`}${dialogsNote(service, scope)}${visibleNote(resolved.visible)}`,
              },
            ],
            details: { ...resolved, ...secretDetails, filled: text.text },
          };
        }

        // Autocomplete / combobox fields (stations, cities, addresses): types, reads the
        // suggestions, picks one by text and reads the field back. Works on any page.
        case 'choose': {
          const selector = requireTarget(record);
          const value = String(record.text ?? '');
          if (!value) throw new Error('la acción choose necesita text');
          const option = record.option === undefined ? undefined : String(record.option);
          const r = await service.autocomplete(scope, selector, value, option);
          return {
            content: [{ type: 'text', text: `${r.message}${dialogsNote(service, scope)}` }],
            details: { selector, ok: r.ok, value: r.value, suggestions: r.suggestions },
          };
        }

        case 'press': {
          const target = requireTarget(record);
          const key = String(record.key ?? 'Enter');
          const result = await service.press(scope, target, key, {
            timeoutMs: readTimeout(record),
          });
          if (!result.ok) {
            return {
              content: [
                {
                  type: 'text',
                  text: `${result.reason ?? `No he podido encontrar el elemento "${target}".`}${dialogsNote(service, scope)}${visibleNote(result.visible)}`,
                },
              ],
              details: { ...result, target, key },
            };
          }
          const note = await challengeNote(service, scope, sendImage);
          const actionText = `pressed ${key} on ${result.how}`;
          return {
            content: [
              {
                type: 'text',
                text: `${note ? `${note.text}\n` : ''}${actionText}${dialogsNote(service, scope)}${visibleNote(result.visible)}`,
              },
            ],
            details: { ...result, target, key, ...(note ? { captcha: note.kind } : {}) },
          };
        }

        case 'hover': {
          const target = requireTarget(record);
          const result = await service.hoverTarget(scope, target, {
            timeoutMs: readTimeout(record),
          });
          return {
            content: [
              {
                type: 'text',
                text: result.ok
                  ? `hover over ${result.how}${visibleNote(result.visible)}`
                  : `${result.error ?? `No he podido encontrar el elemento "${target}".`}${dialogsNote(service, scope)}${visibleNote(result.visible)}`,
              },
            ],
            details: { ...result, target },
            isError: !result.ok,
          };
        }

        case 'drag': {
          const target = requireTarget(record);
          const dest = String(record.dest ?? '').trim();
          if (!dest) {
            throw new Error(
              'la acción drag necesita dest= (el elemento sobre el que soltar: selector o texto)',
            );
          }
          const result = await service.dragTarget(scope, target, dest, {
            timeoutMs: readTimeout(record),
          });
          return {
            content: [
              {
                type: 'text',
                text: result.ok
                  ? `Gesto de arrastre enviado a «${dest}». No he comprobado que la página guardara el cambio. Haz snapshot y comprueba el resultado antes de seguir o repetir.${visibleNote(result.visible)}`
                  : `${result.error ?? `No he podido arrastrar "${target}".`}${dialogsNote(service, scope)}${visibleNote(result.visible)}`,
              },
            ],
            details: { ...result, target, dest, outcomeVerified: false },
            isError: !result.ok,
          };
        }

        case 'wait':
        case 'wait_for': {
          const { selector, text } = waitTarget(record);
          if (!selector && !text) {
            throw new Error(
              'la accion wait necesita with= (un selector o el texto que esperas), ' +
                'por ejemplo with="#resultados" o with="Sin resultados"',
            );
          }
          const frame = record.frame === undefined ? undefined : String(record.frame).trim();
          const result =
            frame === undefined
              ? await service.waitFor(scope, { selector, text }, readTimeout(record))
              : await service.waitForInFrame(scope, frame, { selector, text }, readTimeout(record));
          const message =
            frame !== undefined && result.ok
              ? `Se comprobó «${result.waitedFor}» visible en el iframe «${frame}» (${result.waitedMs}ms).`
              : describeWait(result);
          return {
            content: [
              {
                type: 'text',
                text: `${message}${dialogsNote(service, scope)}${visibleNote(result.visible)}`,
              },
            ],
            details: { ...result },
          };
        }

        case 'screenshot': {
          const shot = await service.screenshot(scope, Boolean(record.fullPage), {
            mobile: record.mobile === true,
          });
          // The user asked to SEE it: the image only reaches the model unless it is
          // sent to the chat. The result says plainly whether it got there.
          let delivery = '';
          if (record.send) {
            if (!sendImage) {
              delivery = ' No se pudo enviar al usuario: este canal no admite imágenes.';
            } else {
              const ok = await sendImage(Buffer.from(shot.data, 'base64')).catch(() => false);
              delivery = ok
                ? ' Enviada al usuario.'
                : ' ERROR: no se pudo enviar la imagen al usuario; díselo.';
            }
          }
          const visible = windowVisible(service, scope);
          const mobileNote =
            record.mobile !== true
              ? ''
              : shot.mobile
                ? ' at phone width (390×844)'
                : ' (phone width not available with a visible window: this is the normal size)';
          return {
            content: [
              {
                type: 'text',
                text: `Screenshot of the current page${record.fullPage ? ' (full page)' : ''}${mobileNote}.${delivery}${visibleNote(visible)}`,
              },
              { type: 'image', mimeType: shot.mimeType, data: shot.data },
            ],
            details: {
              fullPage: Boolean(record.fullPage),
              mobile: shot.mobile === true,
              sent: delivery.includes('Enviada'),
              visible,
            },
          };
        }

        case 'media': {
          const what = String(record.what ?? 'state');
          // Media implies sound, and sound needs a real window, so every media call
          // promotes the session to visible. Done here rather than trusting the model
          // to pass visible: true, because the failure it prevents is the agent saying
          // it is playing music the user cannot hear.
          if (what === 'state') {
            const state = await service.mediaState(scope);
            const auto = service.adSkipStats(scope);
            return {
              content: [
                {
                  type: 'text',
                  text: `${JSON.stringify(state)}\nSaltados automaticamente: ${auto.skipped} en ${auto.polls} comprobaciones.`,
                },
              ],
              details: {
                ...state,
                autoSkipped: auto.skipped,
                autoPolls: auto.polls,
                visible: true,
              },
            };
          }
          if (what === 'skip_ad') {
            const result = await service.skipAdNow(scope);
            return {
              content: [
                {
                  type: 'text',
                  text:
                    result.clicked > 0
                      ? `Saltado: ${result.clicked} boton(es). (${result.total} en total esta sesion)`
                      : 'No hay ningun boton de saltar visible ahora mismo. Si el anuncio no es saltable, solo cabe esperar.',
                },
              ],
              details: { ...result, visible: true },
            };
          }
          const script = MEDIA_SCRIPTS[what];
          if (!script) throw new Error(`media no entiendo "${what}"`);
          const result = await service.execJs(
            scope,
            script.replace('__SECONDS__', String(Math.max(0, Number(record.to ?? 0)))),
            { visible: record.visible !== false },
          );
          return {
            content: [
              { type: 'text', text: `${result.text || '(sin datos)'}${visibleNote(true)}` },
            ],
            details: { what, timedOut: result.timedOut, visible: true },
          };
        }

        case 'download': {
          const target = requireTarget(record);
          const r = await service.download(scope, target, { timeoutMs: readTimeout(record) });
          if (!r.ok) {
            return {
              content: [{ type: 'text', text: `${r.error}${dialogsNote(service, scope)}` }],
              details: { ok: false, target, candidates: r.candidates },
            };
          }
          return {
            content: [
              {
                type: 'text',
                text:
                  `Descargado «${r.name}» (${Math.max(1, Math.round(r.size / 1024))} KB` +
                  `${r.host ? ` desde ${r.host}` : ''}) en la carpeta de descargas de Asistenta: ${r.path}` +
                  dialogsNote(service, scope),
              },
            ],
            details: { ok: true, name: r.name, path: r.path, size: r.size, host: r.host },
          };
        }

        case 'upload': {
          const target = requireTarget(record);
          const file = typeof record.file === 'string' ? record.file.trim() : '';
          if (!file) throw new Error('la acción upload necesita file (nombre o ruta del fichero)');
          // Cerca primero (sin gastar la foto) y foto anti-cambio después:
          // lo que sube es el fichero exacto que Nico vio en la pregunta.
          const pre = checkUpload(file);
          if (!pre.ok) {
            return {
              content: [{ type: 'text', text: `No subo «${file}»: ${pre.why}.` }],
              details: { ok: false, file },
            };
          }
          const approved = uploadStillAsApproved(file);
          if (!approved.ok) {
            return {
              content: [{ type: 'text', text: `No subo «${file}»: ${approved.why}.` }],
              details: { ok: false, file },
            };
          }
          const r = await service.upload(scope, target, approved.path, {
            timeoutMs: readTimeout(record),
          });
          return {
            content: [
              {
                type: 'text',
                text: r.ok
                  ? `Fichero «${approved.name}» puesto en el campo. No he comprobado si la página lo envió. Comprueba el estado en la página antes de pulsar Enviar o repetir.${dialogsNote(service, scope)}`
                  : `${r.error ?? 'No he podido subir el fichero.'}${dialogsNote(service, scope)}`,
              },
            ],
            details: {
              ok: r.ok,
              delivery: 'unverified',
              name: approved.name,
              size: approved.size,
              candidates: r.candidates,
            },
          };
        }

        case 'tabs':
          return executeTabs(service, scope, record);

        case 'scroll':
          return executeScroll(service, scope, record);

        case 'back': {
          const info = await service.back(scope);
          const visible = windowVisible(service, scope);
          return {
            content: [
              {
                type: 'text',
                text: `Now at ${info.url}\nTitle: ${info.title}${dialogsNote(service, scope)}${visibleNote(visible)}`,
              },
            ],
            details: { ...info, visible },
          };
        }

        case 'close': {
          await service.close(scope);
          return {
            content: [{ type: 'text', text: 'Browser closed. The profile is kept on disk.' }],
            details: { visible: false },
          };
        }

        default:
          throw new Error(`acción desconocida: ${String(args.action)}`);
      }
    },
  };
  const run = tool.execute;
  // Altas de cuenta: dominios cuya contraseña pendiente ya se escribió en cada sesión.
  const signupFills = new Map<string, Set<string>>();
  tool.execute = async (...a) => {
    const action = String(a[1]?.action ?? '');
    const scope = scopeOf();
    if (action === 'open' || action === 'close') signupFills.delete(scope);
    if (action === 'click' || action === 'press') {
      const block = await signupSubmitBlock(signupFills.get(scope) ?? new Set());
      if (block) {
        return {
          content: [{ type: 'text', text: block }],
          details: { action, signupApprovalRequired: true },
          isError: true,
        };
      }
    }
    let result: Awaited<ReturnType<typeof run>>;
    try {
      result = await run(...a);
    } catch (err) {
      // Falló, pero puede que ya hubiera navegado (un clic que llega a Gmail y luego
      // un timeout): el agente recoge esta página y el Gate la mira igual.
      if (action !== 'close')
        notePageAfterFailedCall(String(a[0] ?? ''), pageUrlOf(service, scopeOf()));
      throw err;
    }
    const signupDomain =
      action === 'fill'
        ? signupPasswordDomain((a[1] as { secret_key?: unknown }).secret_key)
        : null;
    const filledOk = action === 'fill' && !(result as { isError?: boolean }).isError;
    const signupDomains = !filledOk
      ? []
      : signupDomain
        ? [signupDomain]
        : await signupEmailDomains(
            (a[1] as { text?: unknown }).text,
            pageUrlOf(service, scope),
          ).catch(() => []);
    if (signupDomains.length > 0) {
      const set = signupFills.get(scope) ?? new Set<string>();
      for (const d of signupDomains) set.add(d);
      signupFills.set(scope, set);
      // La ventana del navegador también se ve en el escritorio: un clic de `computer` cuenta.
      armDesktopSignup(signupDomains);
    }
    return withPageUrl(service, scopeOf(), action, result);
  };
  return tool;
}

/** URL en la que está ahora la sesión de navegador de `scope`, o undefined. */
function pageUrlOf(service: BrowserService, scope: string): string | undefined {
  try {
    return (
      (service as { currentUrl?: (s: string) => string | undefined }).currentUrl?.(scope) ||
      undefined
    );
  } catch {
    return undefined;
  }
}

/**
 * Añade a `details` la URL en la que quedó la página (no al texto del modelo). El
 * Gate la mira al cerrar la llamada: un clic o un «atrás» que acaba en una web con
 * sesión iniciada mete contenido privado en el turno igual que abrirla con `url`.
 */
function withPageUrl<T extends { details?: unknown }>(
  service: BrowserService,
  scope: string,
  action: string,
  result: T,
): T {
  if (action === 'close') return result;
  const pageUrl = pageUrlOf(service, scope);
  if (!pageUrl) return result;
  const details =
    result.details && typeof result.details === 'object' ? (result.details as object) : {};
  return { ...result, details: { ...details, pageUrl } };
}

/**
 * What to act on: `selector` if the model was explicit, otherwise `with` or `text`.
 *
 * Every action accepts the same three names on purpose. A model that typed
 * `selector=Buscar` and a model that typed `with=Buscar` are both expressing the same
 * intent, and making one of them fail on a parameter name is a wasted turn.
 */
/**
 * A snapshot ref (`e12`) in selector / with / from becomes the selector that reaches its
 * node, before the gate reads the target and before the action runs, so both see the
 * same element. Idempotent.
 */
function expandRefArgs(record: Record<string, unknown>): void {
  for (const key of ['selector', 'with', 'from'] as const) {
    const value = record[key];
    if (typeof value === 'string') record[key] = expandRef(value);
  }
}

function requireTarget(record: Record<string, unknown>): string {
  const selector = String(record.selector ?? '').trim();
  if (selector) return selector;
  const withValue = String(record.with ?? '').trim();
  if (withValue) return withValue;
  const text = String(record.text ?? '').trim();
  if (text) return text;
  throw new Error(
    'esta acción necesita un objetivo: selector= (o with=) con un selector del snapshot ' +
      'o con el texto que se ve en la pantalla. Usa action=snapshot para verlos.',
  );
}

/**
 * Split the `wait` target into the two things it could mean.
 *
 * `#resultados` is a selector and `Sin resultados` is text; both are plausible readings
 * of the same argument, so a value that only looks like text is also tried as text and
 * the service reports which one matched.
 */
function waitTarget(record: Record<string, unknown>): { selector: string; text: string } {
  const explicit = String(record.selector ?? '').trim();
  if (explicit) return { selector: explicit, text: '' };
  const withValue = String(record.with ?? record.text ?? '').trim();
  if (!withValue) return { selector: '', text: '' };
  return looksLikeCssSelector(withValue)
    ? { selector: withValue, text: '' }
    : { selector: '', text: withValue };
}

/** The model-supplied timeout, or the service default when it did not say. */
function readTimeout(record: Record<string, unknown>): number | undefined {
  const raw = Number(record.timeoutMs);
  return Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

/**
 * Whether the user can see the browser.
 *
 * Tolerates a service that cannot answer, because a status line is not worth failing a
 * call over: the cost of being wrong is one slightly misleading word in the footer.
 */
function windowVisible(service: BrowserService, scope: string): boolean {
  try {
    return service.isVisible(scope);
  } catch {
    return false;
  }
}

/**
 * The same sentence on every result, so the model never has to remember whether this
 * chat's window is on screen.
 *
 * Without it the agent narrates "he abierto la página" to a user who is watching an
 * empty screen. With it, the model has the fact and can decide to reopen it visible or
 * to send a screenshot instead.
 */
function visibleNote(visible: boolean): string {
  return visible
    ? '\nVentana del navegador: VISIBLE. El usuario está viendo esto en su pantalla.'
    : '\nVentana del navegador: headless. El usuario no ve nada; si quiere verlo, ' +
        'reabre con visible: true o mándale una captura con send.';
}

/**
 * Text for a click/fill/press: what was done, or the failure the service already
 * wrote in Spanish with the closest candidates attached.
 */
function describeTarget(result: TargetResult, what: { done: string; missing: string }): string {
  if (!result.ok) return result.error ?? `No he podido ${what.missing} "${result.target}".`;
  return `${what.done} "${result.target}" (${result.how}) en ${result.waitedMs}ms.`;
}

/** Text for a wait: success says how long it took, failure says what is there instead. */
function describeWait(result: WaitResult): string {
  if (result.ok) {
    return `"${result.waitedFor}" ha aparecido y es visible (${result.waitedMs}ms). Ya puedes actuar sobre él.`;
  }
  return result.reason ?? `"${result.waitedFor}" no ha aparecido.`;
}

/**
 * Format any JS dialogs (alert/confirm/prompt/beforeunload) that were auto-dismissed
 * since the previous action. Tolerates mocks that omit `consumeDialogs` or return non-arrays.
 */
function dialogsNote(service: BrowserService, scope: string): string {
  let dialogs: DialogRecord[] | undefined;
  try {
    dialogs = service.consumeDialogs?.(scope);
  } catch {
    return '';
  }
  if (!Array.isArray(dialogs) || dialogs.length === 0) return '';
  const lines = dialogs.map((d) => {
    const msg = d.message ? `: "${d.message}"` : '';
    const def = d.defaultValue ? ` (default="${d.defaultValue}")` : '';
    return `- [${d.type}]${msg}${def} (${d.action})`;
  });
  return `\nDiálogos JS cerrados automáticamente (${dialogs.length}):\n${lines.join('\n')}`;
}

const SCROLL_DIRECTIONS = new Set<ScrollDirection>([
  'down',
  'up',
  'left',
  'right',
  'top',
  'bottom',
]);

async function executeTabs(
  service: BrowserService,
  scope: string,
  record: Record<string, unknown>,
) {
  const sub = String(record.sub ?? 'list');
  const preDialogs = sub === 'close' ? dialogsNote(service, scope) : '';
  let text: string;
  let details: Record<string, unknown>;
  switch (sub) {
    case 'list': {
      const tabs = await service.listTabs(scope);
      text =
        tabs.length === 0
          ? 'No hay pestañas abiertas.'
          : tabs
              .map(
                (t) =>
                  `[${t.index}]${t.active ? ' *' : '  '} ${t.url || 'about:blank'}${t.title ? ` — ${t.title}` : ''}`,
              )
              .join('\n');
      details = { sub, tabs, count: tabs.length };
      break;
    }
    case 'new': {
      const rawUrl = record.url === undefined ? '' : String(record.url).trim();
      const tab = await service.newTab(scope, rawUrl || undefined);
      text = `Opened tab [${tab.index}]: ${tab.url || 'about:blank'}${tab.title ? ` — ${tab.title}` : ''}`;
      details = { sub, tab };
      break;
    }
    case 'switch': {
      const idx = Number(record.index);
      if (record.index === undefined || !Number.isInteger(idx) || idx < 0) {
        throw new Error('la acción tabs con sub="switch" necesita index (entero >= 0)');
      }
      const tab = await service.switchTab(scope, idx);
      text = `Switched to tab [${tab.index}]: ${tab.url || 'about:blank'}${tab.title ? ` — ${tab.title}` : ''}`;
      details = { sub, tab };
      break;
    }
    case 'close': {
      const idx = record.index === undefined ? undefined : Number(record.index);
      if (idx !== undefined && (!Number.isInteger(idx) || idx < 0)) {
        throw new Error('index debe ser un número entero >= 0');
      }
      const closed = await service.closeTab(scope, idx);
      text = `Closed tab [${closed.closed}]; ${closed.remaining} tab(s) remaining.`;
      details = { sub, ...closed };
      break;
    }
    default:
      throw new Error(`tabs sub-acción desconocida: "${sub}". Usa list, new, switch o close.`);
  }
  const visible = windowVisible(service, scope);
  const dialogs = `${preDialogs}${dialogsNote(service, scope)}`;
  return {
    content: [{ type: 'text' as const, text: `${text}${dialogs}${visibleNote(visible)}` }],
    details: { ...details, visible },
  };
}

async function executeScroll(
  service: BrowserService,
  scope: string,
  record: Record<string, unknown>,
) {
  const rawDir = record.direction === undefined ? undefined : String(record.direction);
  if (rawDir !== undefined && !SCROLL_DIRECTIONS.has(rawDir as ScrollDirection)) {
    throw new Error(
      `direction inválida para scroll: "${rawDir}". Usa down, up, left, right, top o bottom.`,
    );
  }
  const direction = rawDir as ScrollDirection | undefined;
  const amount = record.amount === undefined ? undefined : Number(record.amount);
  if (amount !== undefined && (!Number.isFinite(amount) || amount < 0)) {
    throw new Error('amount debe ser un número >= 0');
  }
  const rawSel =
    typeof record.selector === 'string' && record.selector.trim()
      ? record.selector.trim()
      : typeof record.with === 'string' && record.with.trim()
        ? record.with.trim()
        : undefined;
  const result = await service.scroll(scope, { direction, amount, selector: rawSel });
  const label = direction ?? (rawSel ? 'into view' : 'down');
  const panelMetrics = `scrollX=${result.scrollX}, rango horizontal=${result.maxScrollX}px, scrollY=${result.scrollY}/${result.maxScrollY}`;
  let message =
    rawSel && direction
      ? `No se pudo comprobar el desplazamiento de «${rawSel}».`
      : `Scrolled (${label}): scrollX=${result.scrollX}, scrollY=${result.scrollY}/${result.maxScrollY}`;
  switch (result.targetScroll) {
    case 'moved':
      message = `Panel «${rawSel}» desplazado (${direction}): ${panelMetrics}`;
      break;
    case 'unchanged':
      message = `Panel «${rawSel}» sin movimiento (${direction}): ${panelMetrics}`;
      break;
    case 'opposite':
      message = `No se confirmó el sentido solicitado (${direction}) en «${rawSel}»: ${panelMetrics}`;
      break;
    case 'not_scrollable':
      message = `«${rawSel}» no es desplazable en el eje solicitado (${direction}): ${panelMetrics}`;
      break;
  }
  return {
    content: [
      {
        type: 'text' as const,
        text: `${message}${dialogsNote(service, scope)}${visibleNote(result.visible)}`,
      },
    ],
    details: {
      ...result,
      direction: direction ?? (rawSel ? undefined : 'down'),
      ...(amount !== undefined ? { amount } : {}),
      ...(rawSel ? { selector: rawSel } : {}),
    },
  };
}
