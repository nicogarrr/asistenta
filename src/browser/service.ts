import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import vm from 'node:vm';
import type { BrowserContext, Frame, Locator, Page } from 'playwright';
import { modoAhorro } from '../ahorro.js';
import { uniqueTmpPath } from '../fs-tmp.js';
import { log } from '../log.js';
import { isOwnerPrivateScope } from '../owner-scope.js';
import { paths } from '../paths.js';
import { foldAccents, sliceSafe, urlHostname } from '../text.js';
import { isFetchableResolved, isPublicIp } from '../tools/fetch.js';
import { withTimeout } from '../utils.js';
import { AD_ARGS, type AdSkipResult, type MediaState } from './ads.js';
import { type ChooseResult, chooseSuggestion } from './autocomplete.js';
import { type CdpDeps, ensureChromeDebugPort } from './chrome-cdp.js';
import { DOWNLOAD_MAX_BYTES, safeDownloadName } from './files.js';
import {
  DOMAIN_GRANTS_FILE,
  DOMAIN_SESSION_MS,
  type DomainGrant,
  isGrantOrigin,
  makeGrant,
  parseGrants,
  revokeGrant,
} from './grants.js';
import {
  type GuardProxy,
  guardProxyEnabled,
  type ProxyResolver,
  startGuardProxy,
} from './guard-proxy.js';
import { callPageAdClick, callPageMediaState, callPageScan, installPageScan } from './inpage.js';
import { type OpencodeDeps, opencodeEndpoint } from './opencode.js';
import {
  describeContext,
  describeLocator,
  describeTarget,
  pageSummary,
  UNREADABLE_TARGET,
} from './target.js';

/**
 * Real browser control, one persistent profile per chat.
 *
 * Why Playwright instead of driving the user's own Chrome over CDP: a real browser
 * gives the agent a DOM, selectors, network events and a login session that survives
 * a restart. That is the difference between "click at 440,347 and hope" and
 * `page.getByTestId('chat-list-search')`. Every previous attempt at browser work here
 * was coordinate-only, and coordinate-only on a page that reflows is what produced
 * the dead ends in the search bar.
 *
 * Three deliberate constraints:
 *
 * 1. One profile per chat, never shared. Cookies are the entire point of a persistent
 *    profile, and a shared one would make a logged-in session visible across chats.
 * 2. Navigation is approval-gated per domain, and a domain nobody approved cannot be
 *    reached at all — not by typing a URL, not by following a link, not by a redirect.
 * 3. The JavaScript sandbox gets `page` and `state` and nothing else: no `process`,
 *    no `require`, no `fs`. This is a tool that operates a browser, not a tool that
 *    runs arbitrary code on the host.
 */
export interface BrowserPolicy {
  /** A boolean yes without a duration covers one navigation, never a standing grant. */
  approve(scope: string, domain: string, reason: string, origin: string): Promise<DomainDecision>;
  /** Hosts that are refused without asking. */
  deniedHosts?: string[];
  /**
   * Allow localhost, private ranges and metadata hosts. Off by default and not wired to
   * any config: it exists so tests can browse a local fixture server.
   */
  allowPrivateHosts?: boolean;
  /**
   * Approve domains without asking.
   *
   * This is the browser half of "full control" and it exists because the gate was
   * never the thing asking. With full control on, `browser open youtube.com` passed
   * the gate and then stopped here, in a separate layer with its own prompt, so the
   * user got "¿Abro youtube.com?" for the thing they had just asked for. Turning this
   * on does not weaken the `deniedHosts` wall below: those are still refused outright,
   * because a refuse is not a prompt and a full-control mode that could talk past it
   * would not be a wall.
   *
   * Every auto-approval is logged, so "where did it go" is still answerable.
   */
  autoApprove?: boolean;
  /**
   * How often to look for an advert skip button on this page.
   *
   * 0 disables the poll. The default is on because an advert the user is watching
   * while the agent works is worse for them than for the agent: it costs them time and
   * attention, and it delays the thing they actually asked for.
   */
  adSkipIntervalMs?: number;
}

/**
 * Which browser to drive. 'chrome' and 'msedge' are the ones installed on this PC (a
 * real fingerprint, which anti-bot systems trust far more than Playwright's bundled
 * Chromium); 'chromium' is the bundled copy.
 */
export type BrowserChannel = 'chrome' | 'msedge' | 'chromium';

/** What a page shows, as far as telling a challenge from a normal page is concerned. */
export interface ChallengeSignals {
  url: string;
  title: string;
  text: string;
  /** Sources of the iframes that are on screen (invisible ones are filtered out first). */
  frames: string[];
}

export type ChallengeKind = 'cloudflare' | 'recaptcha' | 'hcaptcha' | 'verify_human';

// Anchored to the start of the title: a real interstitial is titled "Just a moment...",
// "Un momento...", "Attention Required! | Cloudflare". An article or product called
// "Un momento para recordar" or "Security check-in tips" is not one.
const CHALLENGE_TITLE =
  /^\s*(?:just\s+a\s+moment|un\s+momento|un\s+instante|attention\s+required|verifying\s+you\s+are\s+human|checking\s+your\s+browser|security\s+check|comprobaci[oó]n\s+de\s+seguridad)\s*(?:\.{2,}|…|!)?\s*(?:\|\s*cloudflare)?\s*$/i;
/** A challenge page is nearly empty; a long page that merely mentions captchas is content. */
const CHALLENGE_TEXT_MAX_LEN = 800;
const CHALLENGE_TEXT =
  /verify you are human|verifying you are human|verifica que eres (?:un )?humano|are you a robot|i'?m not a robot|no soy un robot|press (?:&|and) hold|unusual traffic|tr[aá]fico inusual|complete the security check|checking if the site connection is secure/i;

/** Host of a URL in lowercase, or '' when it does not parse. */
function lowerHost(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
}
const isHostOrSub = (host: string, base: string): boolean =>
  host === base || host.endsWith(`.${base}`);

// google.<tld> with a real TLD shape (com, es, co.uk, com.mx), any subdomain except sites.google.*
// (user-made pages, which can sit on any path).
const GOOGLE_HOST = /^(?!sites\.)(?:[a-z0-9-]+\.)*google\.(?:[a-z]{2,3}|(?:com|co)\.[a-z]{2})$/i;

/** Google's "unusual traffic" wall: google.<tld>/sorry/..., judged by host and path, not by substring. */
function isGoogleSorry(raw: string): boolean {
  try {
    const u = new URL(raw);
    return GOOGLE_HOST.test(u.hostname.replace(/\.$/, '')) && /^\/sorry\//.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Decide from what a page shows whether a person has to step in. Pure, so it is tested
 * without a browser.
 *
 * Conservative about frames on purpose: a page that merely embeds a Turnstile or
 * reCAPTCHA widget in a form is not blocking anyone, so a captcha frame only counts
 * when the page also reads like a challenge (title or text). Invisible frames are
 * dropped before this is called.
 */
export function classifyChallenge(sig: ChallengeSignals): ChallengeKind | null {
  const text = sig.text.slice(0, 3000);
  const frames = sig.frames.map((f) => f.toLowerCase());
  const hosts = frames.map(lowerHost);
  // A title with a site suffix ("Un momento - Mi blog") is a page, not an interstitial.
  const titled = CHALLENGE_TITLE.test(sig.title);
  const captchaFrame =
    hosts.some(
      (h) =>
        isHostOrSub(h, 'challenges.cloudflare.com') ||
        isHostOrSub(h, 'hcaptcha.com') ||
        isHostOrSub(h, 'recaptcha.net') ||
        isHostOrSub(h, 'google.com'),
    ) &&
    frames.some(
      (f) => f.includes('recaptcha') || /challenges\.cloudflare\.com|hcaptcha\.com/.test(f),
    );
  const worded =
    CHALLENGE_TEXT.test(text) && (sig.text.length <= CHALLENGE_TEXT_MAX_LEN || captchaFrame);
  const cloudflareFrame = hosts.some((h) => isHostOrSub(h, 'challenges.cloudflare.com'));
  if (cloudflareFrame && (titled || worded)) return 'cloudflare';
  if (titled && /cloudflare|cf-chl|ray id/i.test(text)) return 'cloudflare';
  if (isGoogleSorry(sig.url)) return 'recaptcha';
  if (
    frames.some(
      (f, i) =>
        (isHostOrSub(hosts[i] ?? '', 'google.com') && f.includes('/recaptcha')) ||
        isHostOrSub(hosts[i] ?? '', 'recaptcha.net'),
    )
  ) {
    if (worded || titled) return 'recaptcha';
  }
  if (hosts.some((h) => isHostOrSub(h, 'hcaptcha.com')) && (worded || titled)) return 'hcaptcha';
  if (titled || worded) return 'verify_human';
  return null;
}

/** Runs inside the page, so it is a string: nothing from this module exists there. */
const CHALLENGE_PROBE = `(() => {
  const frames = [];
  for (const f of document.querySelectorAll('iframe')) {
    const r = f.getBoundingClientRect();
    const src = f.src || '';
    if (r.width < 30 || r.height < 30 || /size=invisible/.test(src)) continue;
    frames.push(src);
  }
  return JSON.stringify({
    url: location.href,
    title: document.title || '',
    text: ((document.body && document.body.innerText) || '').slice(0, 3000),
    frames,
  });
})()`;

/** True when Playwright could not start the requested installed browser because it is absent. */
export function isMissingBrowserError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /distribution '[^']+' is not found|executable doesn't exist/i.test(msg);
}

export type BrowserBackend = 'playwright' | 'opencode';

export interface BrowserServiceOptions {
  policy: BrowserPolicy;
  /** Pruebas: resolvedor del proxy guardian (por defecto, el DNS del sistema). */
  guardProxyResolve?: ProxyResolver;
  /** Default 'chromium', so a bare service behaves as before; the daemon passes config. */
  channel?: BrowserChannel;
  /** Per-call ceiling for navigation and for evaluated code. */
  timeoutMs?: number;
  headless?: boolean;
  profilesDir?: string;
  /**
   * Clave de perfil compartido para un ámbito, o undefined si el ámbito tiene su
   * perfil propio. Los ámbitos con la misma clave usan UN solo perfil (y sus sesiones
   * iniciadas), de uno en uno: el perfil de Chrome se bloquea por proceso.
   */
  sharedProfileKey?: (scope: string) => string | undefined;
  /**
   * Puerto de depuración (solo 127.0.0.1) para los ámbitos con perfil compartido: se abre
   * (o reutiliza) un Chrome real con ese perfil y se conecta por CDP. 0 o ausente: se
   * lanza con Playwright como siempre. Pensado para el Chrome del dueño.
   */
  cdpPort?: number;
  /** Para pruebas: sustituye el arranque del Chrome con puerto. */
  cdpDeps?: CdpDeps;
  /**
   * Qué navegador usa el chat del dueño. 'playwright' (por defecto): la ruta de siempre
   * (Chrome con puerto y perfil dedicado, o el navegador propio). 'opencode': su Chrome
   * NORMAL a través de OpenCode Browse (extensión + relay local), con sus sesiones ya
   * abiertas. Si falla, se sigue por la ruta de siempre y se avisa. Los demás chats nunca
   * lo usan: su perfil sigue siendo propio y aislado.
   */
  backend?: BrowserBackend;
  /** Para pruebas y para PA_BROWSER_OPENCODE_URL. */
  opencode?: OpencodeDeps;
  /** Viewport for the headless page; defaults to a common laptop size. */
  viewport?: { width: number; height: number };
  /**
   * Un navegador SIN ventana que nadie usa en este tiempo se cierra solo (el perfil, con
   * sus sesiones iniciadas y los dominios aprobados, se queda en disco). Un Chromium
   * abierto «por si acaso» son varios procesos y cientos de MB todo el día, más el sondeo
   * de anuncios cada segundo. Las ventanas visibles (vídeo, Chrome del dueño por CDP) no
   * se tocan nunca. Por defecto 10 min; 0 lo desactiva.
   */
  idleCloseMs?: number;
}

/** Minutos sin uso tras los que se cierra un navegador sin ventana (ver `idleCloseMs`). */
export const BROWSER_IDLE_CLOSE_MS = 10 * 60_000;
/** Con `PA_AHORRO=1` (ver ahorro.ts): 3 min. */
export const BROWSER_IDLE_CLOSE_AHORRO_MS = 3 * 60_000;
/** El reposo por defecto según el modo ahorro. */
export function browserIdleCloseDefaultMs(env: NodeJS.ProcessEnv = process.env): number {
  return modoAhorro(env) ? BROWSER_IDLE_CLOSE_AHORRO_MS : BROWSER_IDLE_CLOSE_MS;
}

/** Result of one `exec_js`: text always, plus where the page ended up. */
export interface ExecJsResult {
  text: string;
  console: string[];
  /** True when the call was abandoned at the timeout while code was still running. */
  timedOut: boolean;
  /** Set when the code navigated somewhere new, so the model knows the page changed. */
  url?: string;
}

/** Result of one `open`, including whether the requested URL had to be abandoned. */
export interface OpenResult {
  url: string;
  title: string;
  /** HTTP status of the requested URL, not of whatever it ended up on. */
  status: number | null;
  /** Whether the window is on screen, so the model can tell the user what they will see. */
  visible: boolean;
  /** True when the requested URL failed and the site root was loaded instead. */
  retryFromRoot?: boolean;
  /** The root that was tried. */
  retryUrl?: string;
  /** Status of that root: the reason to believe the site itself is alive. */
  statusAfterRetry?: number | null;
  /** Plain-language explanation of anything that went wrong. */
  note?: string;
}

/**
 * One interactive element of the page, described well enough to act on it.
 *
 * `name` alone was not enough to drive a real page. The production failure that
 * prompted these fields was an agent that could not tell a filled field from an empty
 * one: the date box already said 03/10, nothing in the snapshot said so, and the agent
 * typed over it. `value` exists so "what does this field currently say" is one snapshot
 * read instead of a guess.
 */
export interface PageElement {
  /** Position in document order. The model can refer to an element as `[3]`. */
  index: number;
  tag: string;
  /** Readable class: input, button, link, option, tab, checkbox, select, combobox, other. */
  kind: string;
  /** Declared or implied ARIA role, which is what `getByRole` matches on. */
  role: string | null;
  /** Accessible name: aria-label, label, placeholder, title, or the visible text. */
  name: string;
  /** Current value of a form control, or null when the element has none. Sensitive
   *  fields (contraseña, tarjeta, OTP) llegan enmascarados como "***". */
  value: string | null;
  /** Campo sensible: su valor real nunca sale de la página (solo "relleno / vacío"). */
  sensitive?: boolean;
  /** Best-effort selector that addresses exactly this element. */
  selector: string;
  /** Short ref stamped on the node (`e7`), stable while the node stays in the page. */
  ref?: string;
  /** Inside the current viewport. */
  inView?: boolean;
  /** href of a link, as written in the page. */
  href?: string;
  /**
   * Suggestions currently open for THIS field. Reported per element because a panel is
   * only actionable through the field it belongs to, and a page can hold several
   * listboxes at once where only one of them is the one the model is driving.
   */
  openSuggestions: number;
}

/** One pass over the page: what is there, and which suggestion panels are open. */
export interface PageScan {
  title: string;
  url: string;
  /** Interactive elements in the DOM, before the cap. */
  total: number;
  /** Fields that have a suggestion panel open right now. */
  openSuggestions: number;
  /** Distinct panels currently on screen. */
  openPanels: number;
  /** Texts of those suggestions, in order, so the model can choose one by name. */
  suggestions: string[];
  /** The listed elements, capped. */
  elements: PageElement[];
  /** Links left out because the same name and href were already listed (dedupe scans). */
  duplicates?: number;
  /** Visible h1–h3 texts (facts scans). */
  headings?: string[];
  /** Visible text that reads like money, with a little of its context (facts scans). */
  prices?: string[];
  /** Opening of the main text, capped (facts scans). */
  text?: string;
  /**
   * What is inside the visible iframes (payment forms, booking widgets, embedded
   * logins). Their elements are addressed by visible name: the refs and selectors of a
   * frame mean nothing in the main document.
   */
  frames?: Array<{ url: string; elements: PageElement[] }>;
}

/** Result of waiting for something to appear. */
export interface WaitResult {
  ok: boolean;
  /** The selector or text that was waited for. */
  waitedFor: string;
  /** How long it actually took. Zero when it was already there. */
  waitedMs: number;
  /** Why it did not appear, with what is on the page instead. */
  reason?: string;
  /** Elements currently on screen, closest match first. */
  candidates: string[];
  visible: boolean;
}

/** One open browser tab in a session. */
export interface TabInfo {
  index: number;
  url: string;
  title: string;
  active: boolean;
}

/** A JS dialog (`alert`, `confirm`, `prompt`, `beforeunload`) captured and safely auto-dismissed. */
export interface DialogRecord {
  type: string;
  message: string;
  defaultValue?: string;
  action: 'dismissed';
  at: string;
}

export type ScrollDirection = 'down' | 'up' | 'left' | 'right' | 'top' | 'bottom';

export interface ScrollOptions {
  direction?: ScrollDirection;
  amount?: number;
  selector?: string;
}

export interface ScrollResult {
  scrollX: number;
  scrollY: number;
  maxScrollY: number;
  visible: boolean;
  /** Set only for directional scroll on a named panel; the metrics are that panel's. */
  targetScroll?: 'moved' | 'unchanged' | 'opposite' | 'not_scrollable';
  maxScrollX?: number;
}

/** Maximum number of open tabs kept alive per headless session. */
export const MAX_OPEN_TABS = 10;

/**
 * Video/media domains where the 1Hz automatic advert-skipper is allowed to poll.
 * Polling on arbitrary banking/docs/news sites wastes CPU and CDP round trips.
 */
export const AD_SKIP_DOMAINS: readonly string[] = [
  'youtube.com',
  'youtu.be',
  'twitch.tv',
  'dailymotion.com',
  'vimeo.com',
  'atresplayer.com',
  'mitele.es',
  'rtve.es',
];

/** True when `urlOrHost` belongs to one of the configured video/media ad-skip domains. */
export function isAdSkipHost(urlOrHost: string): boolean {
  const host = urlOrHost.includes('://') ? hostOf(urlOrHost) : urlOrHost.trim().toLowerCase();
  if (!host) return false;
  return AD_SKIP_DOMAINS.some((domain) => domainCovers(domain, host));
}

/** One entry of an open suggestion panel. */
export interface PickOption {
  /** Index within the option locator, so the click addresses the same node. */
  index: number;
  text: string;
}

/** Result of driving one autocomplete from focus to chosen value. */
export interface PickResult {
  ok: boolean;
  /** The value that was asked for. */
  label: string;
  /** The field it was typed into. */
  field: string;
  /** True when the field already held the value and nothing was typed. */
  alreadySet: boolean;
  /** What the field says now. */
  value: string;
  /** The suggestion that was pressed, or null when none was. */
  chosen: string | null;
  /** Every suggestion that was on screen, which is what makes a retry possible. */
  options: string[];
  waitedMs: number;
  reason?: string;
  visible: boolean;
}

/** Result of resolving a target to a locator, and optionally clicking it. */
export interface TargetResult {
  ok: boolean;
  /** What the model asked for. */
  target: string;
  /**
   * A CSS selector for the element, when one is known. Null when the element was found
   * by role, text or label, because those are not selectors and inventing one would be a
   * guess; `locatorJs` is what to use instead.
   */
  selector: string | null;
  /**
   * JavaScript expression that reproduces the locator, for `exec_js`. Always usable,
   * which is what makes "resolve now, act later" possible.
   */
  locatorJs: string;
  /** Which strategy matched, so the model can learn what works on this site. */
  how: string;
  /** Whether a click actually happened. Always false for a resolve-only call. */
  clicked: boolean;
  waitedMs: number;
  /** Failure text that names what was asked and what does exist. */
  error?: string;
  candidates: string[];
  visible: boolean;
  /**
   * Solo en un clic: si la página cambió después (dirección, texto, estructura,
   * formulario, una pestaña nueva). `false` = no cambió nada visible; `undefined` = no
   * se pudo medir o la comprobación está apagada (PA_CLIC_CAMBIOS=0).
   */
  pageChanged?: boolean;
}

/**
 * Huella barata de lo que se ve de una página: si dos huellas son iguales, el clic no
 * cambió nada que el modelo pueda notar. Idea de POKI (reescrita): «enviado» no es
 * «hecho»; un toque sin cambio observado se dice como tal.
 */
export const PAGE_PRINT_JS = `(() => {
  const h = (s) => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return (x >>> 0).toString(36); };
  const body = document.body;
  const text = body ? body.innerText || '' : '';
  const form = [...document.querySelectorAll('input, select, textarea')].map((e) => (e.type === 'checkbox' || e.type === 'radio') ? (e.checked ? '1' : '0') : String(e.value || '')).join('\u0001');
  const open = [...document.querySelectorAll('[aria-expanded="true"], [aria-selected="true"], [aria-pressed="true"], [aria-checked="true"], dialog[open], [aria-modal="true"]')].length;
  return [location.href, document.getElementsByTagName('*').length, h(text), h(form), open, Math.round(window.scrollY)].join('|');
})()`;

/** ¿La comprobación de «el clic cambió algo» está encendida? (PA_CLIC_CAMBIOS=0 la apaga.) */
export function clickChangeCheckOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.PA_CLIC_CAMBIOS ?? '').trim() !== '0';
}

/** Cuánto se espera, como mucho, a que un clic cambie la página antes de decir que no. */
const CLICK_CHANGE_WAIT_MS = 900;

/** Frames incluidos en la huella de cambio de un clic (tope de lecturas por sondeo). */
const MAX_PRINT_FRAMES = 2;

/**
 * Huella de la página para detectar cambios tras una acción: la del frame principal
 * y, acotado, la de hasta 2 frames hijos con su propio timeout corto (un clic dentro
 * de un iframe no cambiaba la huella principal y quemaba toda la espera de cambio).
 * Un frame que deja de ser legible NO es un cambio confirmado: toda la huella pasa
 * a ilegible (null). null = ilegible, nunca «cambió».
 */
export async function pagePrint(
  page: Page,
  budget?: { deadline: number; now?: () => number },
): Promise<string | null> {
  const now = budget?.now ?? Date.now;
  // UN ÚNICO plazo absoluto compartido por todas las etapas: cada una recibe lo
  // que queda en ese momento (no el presupuesto inicial), y si el plazo vence a
  // mitad, lo ya leído se descarta.
  const left = (): number =>
    budget === undefined ? Number.POSITIVE_INFINITY : budget.deadline - now();
  const cap = (ms: number): number =>
    budget === undefined ? ms : Math.max(1, Math.min(ms, left()));
  try {
    if (left() <= 0) return null;
    const main = await withTimeout(
      page.evaluate(PAGE_PRINT_JS) as Promise<string>,
      cap(1_500),
      'page print timed out',
    );
    if (left() <= 0) return null;
    const frames = childFrames(page).slice(0, MAX_PRINT_FRAMES);
    if (!frames.length) return main;
    const inner = await Promise.all(
      frames.map((f) =>
        withTimeout(f.evaluate(PAGE_PRINT_JS) as Promise<string>, cap(400), 'frame print').catch(
          () => null,
        ),
      ),
    );
    if (left() < 0) return null;
    if (inner.some((print) => print === null)) return null;
    return `${main}§${inner.join('§')}`;
  } catch {
    return null;
  }
}

/**
 * ¿Cambió algo tras el clic? Se mira varias veces durante un momento corto, porque
 * muchas páginas reaccionan tarde. true = cambió, false = no cambió, null = NO SE
 * PUDO MEDIR: una lectura fallida (huella ilegible) no es confirmación de cambio,
 * se reintenta hasta el plazo y solo si ninguna lectura sirvió se responde null.
 */
/** Número de pestañas, o null si no se puede contar: 0 no es una lectura válida. */
function countPages(page: Page): number | null {
  try {
    return page.context().pages().length;
  } catch {
    return null;
  }
}

/** El evento solo adelanta la comprobación de un cambio de conteo. */
function waitForTabChange(
  page: Page,
  pagesBefore: number | null,
  until: number,
  now: () => number,
): Promise<boolean> {
  const left = until - now();
  if (left <= 0) return Promise.resolve(false);
  const pause = Math.min(150, left);
  let context: BrowserContext | undefined;
  if (pagesBefore !== null) {
    try {
      context = page.context();
    } catch {
      // Sin contexto legible, conserva el sondeo de huella normal.
    }
  }
  if (!context || typeof context.on !== 'function' || typeof context.off !== 'function') {
    return new Promise((resolve) => setTimeout(() => resolve(false), pause));
  }
  const emitter = context;
  return new Promise((resolve) => {
    function finish(changed: boolean): void {
      clearTimeout(timer);
      emitter.off('page', onPage);
      resolve(changed);
    }
    function onPage(): void {
      if (until - now() <= 0) {
        finish(false);
        return;
      }
      const pages = countPages(page);
      if (pages !== null && pages !== pagesBefore && until - now() > 0) finish(true);
    }
    const timer = setTimeout(() => finish(false), pause);
    emitter.on('page', onPage);
  });
}

/**
 * ¿Cambió algo tras el clic? Se mira varias veces durante un momento corto, porque
 * muchas páginas reaccionan tarde. true = cambió, false = no cambió, null = NO SE
 * PUDO MEDIR: una lectura fallida (huella ilegible, o no poder contar pestañas) no
 * es confirmación de cambio; sin otra evidencia queda desconocido. Toda la medición
 * queda acotada al presupuesto: se comprueba el tiempo restante antes de esperar o
 * de iniciar cada lectura, incluso con un presupuesto menor que el intervalo.
 */
export async function measureChange(
  page: Page,
  before: string,
  pagesBefore: number | null,
  waitMs: number = CLICK_CHANGE_WAIT_MS,
  now: () => number = Date.now,
): Promise<boolean | null> {
  const until = now() + waitMs;
  let readable = false;
  for (;;) {
    const left = until - now();
    if (left <= 0) return readable ? false : null;
    if (pagesBefore !== null) {
      const pages = countPages(page);
      if (pages !== null && pages !== pagesBefore) return true;
    }
    // La lectura en curso comparte el mismo plazo absoluto; un resultado que llega
    // tarde se DESCARTA (ni su contenido ni su legibilidad cuentan): no vale aceptar
    // un cambio medido fuera del presupuesto.
    const print = await pagePrint(page, { deadline: until, now });
    if (until - now() < 0) return readable ? false : null;
    if (print !== null) {
      readable = true;
      if (print !== before) return true;
    }
    const leftAfter = until - now();
    if (leftAfter <= 0) return readable ? false : null;
    if (await waitForTabChange(page, pagesBefore, until, now)) return true;
  }
}

/** One resolution of a target: the locator plus the two ways of naming it again. */
interface Resolved {
  locator: Locator;
  how: string;
  /** JS expression, always present. */
  js: string;
  /** CSS selector, present when the match came from one. */
  selector: string | null;
}

/**
 * Hosts that are never worth asking about. These are the ones where an agent with a
 * browser is one navigation away from an irreversible or account-locking action, and
 * where "approve once" is the wrong shape of consent: logging into a bank is not the
 * same kind of act as reading a news site.
 */
const DEFAULT_DENIED = [
  'accounts.google.com',
  'login.microsoftonline.com',
  'appleid.apple.com',
  'id.apple.com',
  'paypal.com',
  'checkout.stripe.com',
  'secure.chase.com',
];

type DomainDecision = boolean | { approved: boolean; scope: 'once' | 'session' | 'always' };

interface NavigationTicket {
  onceUrl?: string;
  approvedRedirect?: string;
}

/** El fragmento no viaja en la solicitud; ruta, origen y consulta sí. */
function documentUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = '';
  return url.href;
}

// Solo mientras la sesión está viva. Permite revocar también en otras instancias
// del proceso para este mismo perfil e hilo, sin compartirles permisos al navegar.
interface SiteAccess {
  file: string;
  scope: string;
  temporary: Map<string, number>;
  pending: Set<{ origin: string }>;
}
const liveSites = new Set<SiteAccess>();

interface Session {
  context: BrowserContext;
  page: Page;
  /**
   * Whether the window is on screen and audible. Headless Chromium has no audio
   * output device at all, so a video "plays" silently and the model reports that it is
   * sounding when nothing can be heard. Media has to run in a visible window.
   */
  visible: boolean;
  /** The browser actually running; differs from the requested one after a fallback. */
  channel: BrowserChannel;
  /**
   * True ONLY when THIS session's Chromium was launched with `--proxy-server` pointing
   * at `#guardProxy`. CDP/OpenCode sessions connect to an external Chrome without the
   * guard proxy, so they MUST keep the `serverAddr()` DNS-rebinding check enabled even
   * when another scope in the same service launched a proxied Playwright session.
   */
  usesGuardProxy: boolean;
  /** Pages tracked as deliberate tabs (initial page, `newTab()`, or `context.on('page')`). */
  managedPages: WeakSet<Page>;
  /** Pages that already have console/dialog/close listeners attached. */
  wiredPages: WeakSet<Page>;
  /** Recently auto-dismissed JS dialogs (alert/confirm/prompt/beforeunload). */
  dialogs: DialogRecord[];
  /** Unread dialog index for `consumeDialogs()`. */
  dialogsReadIndex: number;
  /** Solo con CDP: suelta la conexión sin cerrar el Chrome del dueño. */
  release?: () => Promise<void>;
  /** Aviso pendiente para el siguiente resultado de `open`. */
  notice?: string;
  /** vm context holding `page`, `state` and what the agent put on it. */
  sandbox: vm.Context;
  /** Permisos temporales del hilo y comprobantes efímeros por pestaña. */
  sites: SiteAccess;
  navigation: Map<Frame, NavigationTicket>;
  revision: number;
  /** Serialises code evaluation: two scripts sharing JS state cannot overlap. */
  tail: Promise<unknown>;
  console: string[];
  /** The advert-skip poll, and what it has achieved on this page. */
  adSkip: {
    timer: ReturnType<typeof setTimeout> | null;
    intervalMs: number;
    /** Button presses, so "it skipped 3 adverts" is a fact and not a claim. */
    skipped: number;
    polls: number;
    lastAt: string | null;
    /** Set while the page is gone, so a stale timer cannot click on a new page. */
    generation: number;
  };
}

/** Hostname of a URL, or null when the string is not a URL. */
export function hostOf(url: string): string | null {
  // The trailing dot of a fully qualified name ("paypal.com.") is the same host to DNS
  // and to Chromium, so it must be the same host here: otherwise it walks past the
  // never-approve list and past every domain approval. urlHostname normalizes it.
  const host = urlHostname(url);
  return host === null ? null : host.replace(/^www\./, '');
}

/**
 * Whether `host` is `domain` or a subdomain of it.
 *
 * Exact matching would treat `web.whatsapp.com` as a different site from
 * `whatsapp.com`, and the agent would re-ask for approval on every redirect of the
 * same site. The check is anchored on a dot so `renfe.com` does not cover
 * `renfe.com.evil.net`.
 */
export function domainCovers(domain: string, host: string): boolean {
  const d = domain
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/^www\./, '');
  const h = host
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/^www\./, '');
  return h === d || h.endsWith(`.${d}`);
}

/**
 * Profile directory for a scope.
 *
 * The scope can be a chat key or a thread key with colons and a leading minus in it,
 * so it is hashed: 24 hex characters is collision-free at this scale and cannot
 * escape the profiles directory no matter what the scope contains.
 */
export function profileDirFor(scope: string, base = paths.browser): string {
  const hash = createHash('sha256').update(scope).digest('hex').slice(0, 24);
  return join(base, hash);
}

/** Perfil compartido por clave (el del dueño): fuera del hash por ámbito, con nombre propio. */
export function sharedProfileDir(key: string, base = paths.browser): string {
  const hash = createHash('sha256').update(`shared:${key}`).digest('hex').slice(0, 24);
  return join(base, `compartido-${hash}`);
}

/**
 * Clave del perfil compartido del dueño, solo para sus hilos del DM de Telegram
 * (`telegram:dm:<id>#<hilo>` o la clave real `telegram:<cuenta>:<id>#<hilo>`); undefined para cualquier otro ámbito o sin dueño.
 */
export function ownerBrowserProfileKey(
  scope: string,
  ownerUserId: number | null | undefined,
): string | undefined {
  if (ownerUserId === null || ownerUserId === undefined) return undefined;
  return scope.includes('#') && isOwnerPrivateScope(scope, ownerUserId) ? 'dueno' : undefined;
}

/** Quién tiene abierto cada perfil compartido, entre todos los servicios del proceso. */
const sharedProfileHolders = new Map<
  string,
  { service: { close(scope: string): Promise<void> }; scope: string }
>();

/**
 * Compare text the way a human does: without accents, without case, without the extra
 * spaces a DOM accumulates.
 *
 * This is what turns "Seleccionar Barcelona" and "seleccionar  barcelona" into the
 * same thing. Site labels are inconsistent about accents and casing even inside one
 * page, so an exact string match is a match that fails for no reason.
 */
export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Levenshtein distance, two rows, so a big page of candidates stays cheap. */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row.push(Math.min((row[j - 1] ?? 0) + 1, (prev[j] ?? 0) + 1, (prev[j - 1] ?? 0) + cost));
    }
    prev = row;
  }
  return prev[b.length] ?? b.length;
}

/**
 * How close two labels are, 0 to 1.
 *
 * Used only to order candidates in an error message and to pick a last-resort target,
 * never to decide that an exact match was found. A substring match is scored high but
 * not maximal, so "Barcelona" outranks "Barcelona Sants" when either could do.
 */
export function similarity(a: string, b: string): number {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const ratio = 1 - editDistance(x, y) / Math.max(x.length, y.length);
  if (x.includes(y) || y.includes(x)) {
    const shorter = Math.min(x.length, y.length) / Math.max(x.length, y.length);
    return Math.max(ratio, 0.7 + 0.29 * shorter);
  }
  return ratio;
}

/**
 * Whether a target is a selector or a piece of text the model read off the page.
 *
 * Both are always tried; this only decides which one goes first. `getByText('Buscar')`
 * beats `locator('Buscar')`, and a CSS typo is worth noticing before five other
 * strategies run.
 */
export function looksLikeCssSelector(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  if (/^(text|role|id|xpath|css|nth|internal:)[= ]/i.test(v)) return true;
  if (/^[a-z]*(:|\[|#|\.)/i.test(v)) return true;
  return v.includes('>');
}

/**
 * Pick the suggestion that matches what was asked for.
 *
 * Tiers, in order: identical string, identical ignoring accents and case, starts with,
 * contains. Within a tier the shortest wins, which is what separates "Barcelona" from
 * "Barcelona Sants": both contain the text, only one is the thing that was asked for.
 * Returns the index in `texts`, or -1 when nothing is close enough.
 */
export function rankSuggestion(texts: readonly string[], label: string): number {
  const want = label.trim();
  const target = normalizeText(label);
  if (!target) return -1;
  const tiers: Array<(text: string) => boolean> = [
    (text) => text.trim() === want,
    (text) => normalizeText(text) === target,
    (text) => normalizeText(text).startsWith(target),
    (text) => normalizeText(text).includes(target),
  ];
  for (const match of tiers) {
    const hits = texts
      .map((text, index) => ({ index, len: text.trim().length }))
      .filter(({ index }) => match(texts[index] ?? ''));
    if (!hits.length) continue;
    hits.sort((x, y) => x.len - y.len || x.index - y.index);
    return hits[0]?.index ?? -1;
  }
  return -1;
}

/**
 * Candidates at or above this score come first in an error message.
 *
 * Listing is informational, so it is deliberately lenient: a wrong name in a sentence
 * costs the model one wasted glance, while omitting the right name costs it the only
 * clue it had. Everything else is still listed after these, ranked, because three
 * plausible names beat one.
 */
const SIMILAR_ENOUGH = 0.34;

/**
 * Minimum length ratio for a substring to count as the same thing.
 *
 * "Comprar ahora" for a button that says "Comprar" is a truncation and worth a click.
 * "Seleccionar Barcelona" for a button that says "Barcelona" is a different instruction
 * with a shared word, and pressing it books the wrong city. Both cases look identical
 * to a substring test, so the ratio decides: half the length is someone being brief,
 * well under half is a coincidence.
 */
const SUBSTRING_RATIO = 0.5;

/** How close two names must be, for names that are not one inside the other. */
const CLOSE_ENOUGH = 0.72;

/**
 * Whether a candidate name is the thing that was asked for, closely enough to click it.
 *
 * Separate from `similarity` on purpose. Similarity ranks; this decides. Rescuing a
 * click by resemblance is only safe when the two names are nearly the same name, so the
 * substring case demands most of the length and the rest demands a small edit distance.
 */
export function isSameName(target: string, candidate: string): boolean {
  const x = normalizeText(target);
  const y = normalizeText(candidate);
  if (!x || !y) return false;
  if (x === y) return true;
  const shorter = Math.min(x.length, y.length);
  const longer = Math.max(x.length, y.length);
  if (x.includes(y) || y.includes(x)) return shorter / longer >= SUBSTRING_RATIO;
  return similarity(x, y) >= CLOSE_ENOUGH;
}

/**
 * The elements closest to what was asked for, as short quoted names.
 *
 * "No encontré 'Seleccionar Barcelona'" is a dead end: the model cannot tell whether it
 * should retype, use another selector, or give up. "Lo más parecido: 'Barcelona',
 * 'Barcelona Sants'" is a decision. Candidates that clear `SIMILAR_ENOUGH` lead; the
 * rest follow so the model still sees what is actually on the page when nothing is
 * close.
 */
export function closestCandidates(
  target: string,
  elements: readonly PageElement[],
  howMany = 6,
): string[] {
  const label = (el: PageElement): string => el.name || el.value || el.selector;
  const ranked = elements
    .map((el) => ({ el, score: similarity(target, `${el.name} ${el.value ?? ''}`) }))
    .sort((x, y) => y.score - x.score);
  const close = ranked.filter((r) => r.score >= SIMILAR_ENOUGH);
  const seen = new Set<PageElement>();
  const ordered = [...close, ...ranked].filter((r) => {
    if (seen.has(r.el)) return false;
    seen.add(r.el);
    return true;
  });
  return ordered.slice(0, howMany).map(({ el }) => label(el));
}

/** Roles tried, in order, when the model named a control instead of a selector. */
const RESCUE_ROLES = [
  'button',
  'link',
  'combobox',
  'textbox',
  'tab',
  'option',
  'checkbox',
  'menuitem',
  'switch',
  'gridcell',
  'radio',
] as const;

/**
 * Where an open suggestion panel keeps its items, most explicit first.
 *
 * `role=option` is the standard and it is first. Everything after it is a fallback for
 * the sites that never set a role, which is most of them, and the fallbacks are ordered
 * from "a listbox-ish container" to "anything that looks like a dropdown item" so the
 * panel that opened from the focused field wins over any unrelated list on the page.
 */
const OPTION_SELECTORS = [
  '[role=option]',
  '[role=menuitem]',
  '[role=listbox] li',
  '[role=listbox] [role=none]',
  'ul[role=listbox] > li',
  '[data-suggestion]',
  '[data-option]',
  '[class*=suggest] li',
  '[class*=suggestion] li',
  '[class*=autocomplete] li',
  '[class*=combobox] li',
  '[class*=dropdown] li',
  '[class*=option]',
  '[class*=Option]',
  '[class*=suggest]',
  '[class*=Suggest]',
  '[class*=autocomplete]',
  '[class*=Autocomplete]',
  '[class*=dropdown]',
  '[class*=Dropdown]',
];

/** Default wait. Long enough for a panel, short enough not to stall a turn. */
const WAIT_DEFAULT_MS = 3000;
/** Nobody waits longer than this for a panel to appear; above it something else is wrong. */
const WAIT_CEILING_MS = 30_000;
/** One probe of the page state. Short, so a slow guess does not eat the budget. */
const WAIT_SLICE_MS = 120;
/** Same idea for the rescue chain, where there are a dozen strategies to get through. */
const RESCUE_SLICE_MS = 250;

/** Child frames scanned and searched per page. */
const MAX_SCANNED_FRAMES = 4;

/** The page's child frames (not the main one, not detached). Tolerates a page without frames(). */
function childFrames(page: Page): Frame[] {
  if (typeof page.frames !== 'function') return [];
  const main = typeof page.mainFrame === 'function' ? page.mainFrame() : null;
  return page.frames().filter((f) => f !== main && !f.isDetached());
}

/**
 * Build a JS expression addressing `frame` via its real index in `page.frames()`,
 * avoiding index drift when earlier frames are detached or `mainFrame()` is not at 0.
 */
export function frameJsExpression(page: Pick<Page, 'frames'>, frame: Frame): string | null {
  if (typeof page.frames !== 'function') return null;
  const idx = page.frames().indexOf(frame);
  if (idx < 0) return null;
  return `page.frames()[${idx}]`;
}

/** Pause between passes while waiting for a strategy to find something visible. */
const RESCUE_POLL_MS = 100;

/**
 * The first strategy, in order, whose locator shows a visible element. Every strategy is
 * checked on each pass with no wait of its own, until the deadline.
 *
 * It used to wait up to RESCUE_SLICE_MS on EACH strategy in turn: the role strategies ate
 * the whole stage (9 x 250 ms against ~2 s) and text, label and placeholder never ran, so
 * anything that is not a button, link or field (a calendar day, a card) could not be
 * clicked by its text.
 */
async function firstVisible(attempts: RescueAttempt[], deadline: number): Promise<Resolved | null> {
  for (;;) {
    for (const attempt of attempts) {
      let locator: Locator;
      try {
        locator = attempt.make();
      } catch {
        continue;
      }
      if (await locator.isVisible().catch(() => false)) {
        return { locator, how: attempt.how, js: attempt.js, selector: attempt.selector };
      }
    }
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await new Promise((r) => setTimeout(r, Math.min(RESCUE_POLL_MS, left)));
  }
}

interface RescueAttempt {
  how: string;
  js: string;
  selector: string | null;
  make: () => Locator;
}

/**
 * The strategies of the rescue chain on one root (the page, or one of its frames).
 * `rootJs` is the expression that reproduces the root, so the resolved locator can be
 * re-created later (fill resolves a field and types into it afterwards).
 */
function rescueAttempts(
  root: Pick<Page, 'locator' | 'getByRole' | 'getByText' | 'getByLabel' | 'getByPlaceholder'>,
  rootJs: string,
  target: string,
  prefix: string,
): RescueAttempt[] {
  const name = JSON.stringify(target);
  const out: RescueAttempt[] = [];
  if (looksLikeCssSelector(target)) {
    out.push({
      how: `${prefix}selector`,
      js: `${rootJs}.locator(${name}).first()`,
      selector: prefix ? null : target,
      make: () => root.locator(target).first(),
    });
  }
  for (const role of RESCUE_ROLES) {
    out.push({
      how: `${prefix}role:${role}`,
      js: `${rootJs}.getByRole(${JSON.stringify(role)}, { name: ${name}, exact: false }).first()`,
      selector: null,
      make: () => root.getByRole(role, { name: target, exact: false }).first(),
    });
  }
  out.push({
    how: `${prefix}text`,
    js: `${rootJs}.getByText(${name}, { exact: false }).first()`,
    selector: null,
    make: () => root.getByText(target, { exact: false }).first(),
  });
  out.push({
    how: `${prefix}label`,
    js: `${rootJs}.getByLabel(${name}).first()`,
    selector: null,
    make: () => root.getByLabel(target).first(),
  });
  out.push({
    how: `${prefix}placeholder`,
    js: `${rootJs}.getByPlaceholder(${name}).first()`,
    selector: null,
    make: () => root.getByPlaceholder(target).first(),
  });
  return out;
}
/** Actionability for the final click. */
const CLICK_MS = 3000;
/** How long a widget gets to write the picked value into its own field. */
const VALUE_WAIT_MS = 1200;

/** Clamp a model-supplied wait into the range that is safe to spend on it. */
function waitBudget(timeoutMs: number | undefined): number {
  const raw = Number(timeoutMs ?? WAIT_DEFAULT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return WAIT_DEFAULT_MS;
  return Math.min(WAIT_CEILING_MS, Math.max(100, Math.round(raw)));
}

/** How long the rescue chain may spend before falling back to similarity. */
function resolveBudget(timeoutMs: number | undefined): number {
  return Math.max(RESCUE_SLICE_MS, waitBudget(timeoutMs));
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Drop options that are just other options glued together.
 *
 * A panel whose container carries the same class as its rows yields both "Barcelona" and
 * "Barcelona Barcelona Sants". Keeping the second would let a substring match press the
 * wrong one, which is exactly the failure this whole feature exists to remove.
 */
function pruneOptions(options: readonly PickOption[]): PickOption[] {
  return options.filter((option) => {
    const mine = normalizeText(option.text);
    return !options.some((other) => {
      if (other === option) return false;
      const theirs = normalizeText(other.text);
      return theirs.length > 0 && theirs.length < mine.length && mine.includes(theirs);
    });
  });
}

/**
 * Render the snapshot for driving.
 *
 * Line shape: `selector[kind][role] value="..." "accessible name" [index]`.
 *
 * The selector leads because that is what gets typed into the next call. The kind and
 * the role come next because they say what kind of control it is and are what
 * `getByRole` needs. `value` is there because "the date field already says 03/10" was
 * invisible to the model and it typed over it. The index at the end is the fallback for
 * when a selector does not work.
 */
export function formatSnapshot(scan: PageScan): string {
  const lines = scan.elements.map((el) => {
    const role = el.role && el.role !== el.kind ? `[${el.role}]` : `[${el.kind}]`;
    const value = el.value?.trim() ? ` value="${el.value.replace(/\s+/g, ' ')}"` : '';
    const safe = el.sensitive ? ' [sensible]' : '';
    const name = (el.name || el.selector).replace(/\s+/g, ' ').trim();
    // The panel count sits on the field's own line, because that is where the next
    // action goes. A count in the header would have to be matched back to a field by
    // reading, and the model would guess wrong as often as right.
    const open = (el.openSuggestions ?? 0) > 0 ? ` ABIERTO:${el.openSuggestions} opciones` : '';
    return `${el.selector}${role}${value} "${name}" [${el.index}]${safe}${open}`;
  });
  const head = [
    `${scan.title}\n${scan.url}`,
    `(${scan.elements.length} de ${scan.total} elementos interactivos)`,
  ];
  // Reported first as well as per field, because "a panel is open" is the fact that
  // decides what to do next and should be impossible to miss.
  if (scan.openSuggestions > 0) {
    const shown = scan.suggestions
      .slice(0, 12)
      .map((s) => `"${s}"`)
      .join(', ');
    head.push(
      `ATENCION: ${scan.openSuggestions} campo(s) con sugerencias abiertas ahora mismo` +
        (shown ? `: ${shown}` : '') +
        '. Elige con action=pick, o pulsa la que quieras.',
    );
  }
  return [...head, ...lines].join('\n');
}

/**
 * A snapshot ref (`e12`, `@e12`, `[e12]`) as the CSS selector that reaches its node.
 * Anything else comes back unchanged, so this is safe on every target the model passes.
 */
export function expandRef(target: string): string {
  const m = /^\[?@?(e\d{1,6})\]?$/i.exec(target.trim());
  return m?.[1] ? `[data-pa-ref="${m[1].toLowerCase()}"]` : target;
}

/** `PA_BROWSER_SNAPSHOT=verbose` brings back the long pre-compact snapshot. */
export function snapshotVerbose(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(verbose|largo|full|old|1|true)$/i.test((env.PA_BROWSER_SNAPSHOT ?? '').trim());
}

/** Elements the compact snapshot lists before it says «+N más». */
export const COMPACT_SNAPSHOT_ELEMENTS = 45;
const COMPACT_NAME_CHARS = 60;

/** The selector a compact line leads with: a short own selector, else the ref. */
function compactTarget(el: PageElement): string {
  const own = el.selector;
  const short =
    own.length <= 40 && !own.includes('nth-of-type') && !own.includes('>') && /[#[]/.test(own);
  return short || !el.ref ? own : el.ref;
}

/**
 * Pick what the compact snapshot shows: everything in the viewport first, then the rest
 * of the page in document order, up to `cap`. Display order stays document order.
 */
export function compactPick(elements: readonly PageElement[], cap: number): PageElement[] {
  if (elements.length <= cap) return [...elements];
  // A field with suggestions open always makes it: it decides the next step.
  const open = (el: PageElement) => (el.openSuggestions ?? 0) > 0;
  const must = elements.filter(open);
  const inView = elements.filter((el) => el.inView !== false && !open(el));
  const rest = elements.filter((el) => el.inView === false && !open(el));
  const chosen = new Set<PageElement>(must);
  for (const el of [...inView, ...rest]) {
    if (chosen.size >= cap) break;
    chosen.add(el);
  }
  return elements.filter((el) => chosen.has(el));
}

/**
 * The compact snapshot: what the page says (headings, prices, opening text) and what can
 * be done on it, one short line per element.
 *
 * Line shape: `ref[kind] value="..." "name"`, where ref is the element's own short
 * selector (`input#q`, `[data-testid="x"]`) or its stamped ref (`e12`) when it only had
 * a long nth-of-type path. Either goes straight into selector= on the next call. The
 * Wikipedia home page went from 16,159 characters to about a fifth of that.
 */
export function formatCompactSnapshot(
  scan: PageScan,
  opts: { cap?: number; full?: boolean; truncated?: boolean } = {},
): string {
  const cap = opts.full ? Number.POSITIVE_INFINITY : (opts.cap ?? COMPACT_SNAPSHOT_ELEMENTS);
  const shown = compactPick(scan.elements, cap);
  const clip = (s: string, n: number) => (s.length > n ? `${sliceSafe(s, n - 1)}…` : s);
  const out: string[] = [`${scan.title}\n${scan.url}`];
  if (scan.openSuggestions > 0) {
    const list = scan.suggestions
      .slice(0, 12)
      .map((s) => `"${s}"`)
      .join(', ');
    out.push(
      `ATENCION: ${scan.openSuggestions} campo(s) con sugerencias abiertas ahora mismo` +
        (list ? `: ${list}` : '') +
        '. Elige con action=pick, o pulsa la que quieras.',
    );
  }
  if (scan.headings?.length) out.push(`Encabezados: ${clip(scan.headings.join(' · '), 420)}`);
  if (scan.prices?.length) out.push(`Precios: ${scan.prices.map((p) => `«${p}»`).join(' ')}`);
  if (scan.text) out.push(`Texto: ${scan.text}`);
  out.push(`Elementos (${shown.length} de ${scan.total}; usa el ref como selector):`);
  for (const el of shown) {
    const kind = el.role && el.role !== el.kind ? el.role : el.kind;
    const value = el.value?.trim()
      ? ` value="${clip(el.value.replace(/\s+/g, ' '), COMPACT_NAME_CHARS)}"`
      : '';
    const safe = el.sensitive ? ' [sensible]' : '';
    const raw = (el.name || el.selector).replace(/\s+/g, ' ').trim();
    // A link with no words of its own (a logo, an image) is named by where it goes.
    const named = raw === kind && el.href ? el.href : raw;
    const name = clip(named, COMPACT_NAME_CHARS);
    const open = (el.openSuggestions ?? 0) > 0 ? ` ABIERTO:${el.openSuggestions} opciones` : '';
    const label = name === kind ? '' : ` "${name}"`;
    out.push(`${compactTarget(el)}[${kind}]${value}${label}${safe}${open}`);
  }
  for (const [i, frame] of (scan.frames ?? []).entries()) {
    out.push(
      `Dentro del iframe ${i + 1} (${clip(frame.url, 80)}): usa el nombre visible como selector, sin ref.`,
    );
    for (const el of frame.elements) {
      const kind = el.role && el.role !== el.kind ? el.role : el.kind;
      const value = el.value?.trim()
        ? ` value="${clip(el.value.replace(/\s+/g, ' '), COMPACT_NAME_CHARS)}"`
        : '';
      const safe = el.sensitive ? ' [sensible]' : '';
      const name = clip(
        (el.name || el.value || '').replace(/\s+/g, ' ').trim(),
        COMPACT_NAME_CHARS,
      );
      out.push(`  [${kind}]${value} "${name}"${safe}`);
    }
  }
  const hidden = scan.elements.length - shown.length;
  if (hidden > 0) {
    out.push(
      `(+${hidden}${opts.truncated ? ' o más' : ''} fuera de la vista: action=snapshot ` +
        'full=true para verlos; el texto visible también vale como selector)',
    );
  } else if (opts.truncated) {
    out.push('(la página tiene más elementos: action=snapshot full=true para verlos)');
  }
  return out.join('\n');
}

export class BrowserService {
  readonly #sessions = new Map<string, Session>();
  /** Proxy guardian (DNS rebinding): uno por servicio, perezoso, loopback y puerto efimero. */
  #guardProxy: Promise<GuardProxy> | null = null;
  /** Launches in flight, so concurrent callers for one scope share a single browser. */
  readonly #opening = new Map<string, Promise<Session>>();
  readonly #options: Required<
    Omit<
      BrowserServiceOptions,
      'policy' | 'sharedProfileKey' | 'cdpPort' | 'cdpDeps' | 'opencode' | 'guardProxyResolve'
    >
  > & {
    policy: BrowserPolicy;
    guardProxyResolve?: ProxyResolver;
    sharedProfileKey?: (scope: string) => string | undefined;
    cdpPort?: number;
    cdpDeps?: CdpDeps;
    opencode?: OpencodeDeps;
  };
  /** Último uso de cada ámbito (cualquier llamada que pide su sesión). */
  readonly #lastUse = new Map<string, number>();
  /** Esperas de aprobación en curso: mientras Nico decide, el navegador no se cierra. */
  readonly #busy = new Map<string, number>();
  /** Página que tenía un ámbito cuando se cerró por reposo, para avisar al reabrir. */
  readonly #idleClosed = new Map<string, string>();
  #reaper: ReturnType<typeof setInterval> | null = null;

  constructor(options: BrowserServiceOptions) {
    this.#options = {
      policy: options.policy,
      channel: options.channel ?? 'chromium',
      timeoutMs: options.timeoutMs ?? 45_000,
      headless: options.headless ?? true,
      profilesDir: options.profilesDir ?? paths.browser,
      guardProxyResolve: options.guardProxyResolve,
      sharedProfileKey: options.sharedProfileKey,
      cdpPort: options.cdpPort,
      cdpDeps: options.cdpDeps,
      backend: options.backend ?? 'playwright',
      opencode: options.opencode,
      viewport: options.viewport ?? { width: 1440, height: 900 },
      idleCloseMs: options.idleCloseMs ?? browserIdleCloseDefaultMs(),
    };
  }

  /** Arranca el barrido de reposo si hace falta: uno por servicio, solo con sesiones. */
  #armReaper(): void {
    const idle = this.#options.idleCloseMs;
    if (this.#reaper || idle <= 0 || this.#sessions.size === 0) return;
    const every = Math.min(60_000, Math.max(20, Math.floor(idle / 2)));
    this.#reaper = setInterval(() => this.#reapIdle(), every);
    this.#reaper.unref?.();
  }

  /** Cierra los navegadores sin ventana que llevan `idleCloseMs` sin usarse. */
  #reapIdle(now = Date.now()): void {
    const idle = this.#options.idleCloseMs;
    for (const [scope, session] of this.#sessions) {
      if (session.visible || this.#opening.has(scope) || (this.#busy.get(scope) ?? 0) > 0) continue;
      if (now - (this.#lastUse.get(scope) ?? now) < idle) continue;
      let url = '';
      try {
        url = session.page.url();
      } catch {
        // página ya cerrada: no hay nada que recordar
      }
      if (url && url !== 'about:blank') this.#idleClosed.set(scope, url);
      log.info('browser closed after idle', { scope, idleMin: Math.round(idle / 60_000) });
      void this.close(scope);
    }
    if (this.#sessions.size === 0 && this.#reaper) {
      clearInterval(this.#reaper);
      this.#reaper = null;
    }
  }

  /** Whether this chat has a live browser. Cheap: no filesystem, no launch. */
  isOpen(scope: string): boolean {
    const session = this.#sessions.get(scope);
    if (!session) return false;
    try {
      return !session.page.isClosed();
    } catch {
      return false;
    }
  }

  /** Whether the active session for `scope` routes traffic through `#guardProxy`. */
  usesGuardProxy(scope: string): boolean {
    return this.#sessions.get(scope)?.usesGuardProxy ?? false;
  }

  /** All dialogs captured & auto-dismissed in the current session. */
  recentDialogs(scope: string): DialogRecord[] {
    return [...(this.#sessions.get(scope)?.dialogs ?? [])];
  }

  /** Return and mark as read any newly auto-dismissed dialogs since the previous call. */
  consumeDialogs(scope: string): DialogRecord[] {
    const session = this.#sessions.get(scope);
    if (!session || session.dialogsReadIndex >= session.dialogs.length) return [];
    const unread = session.dialogs.slice(session.dialogsReadIndex);
    session.dialogsReadIndex = session.dialogs.length;
    return unread;
  }

  /** Evict a closed/crashed session from memory without throwing. */
  #evictDeadSession(scope: string, session: Session): void {
    if (this.#sessions.get(scope) !== session) return;
    this.#sessions.delete(scope);
    liveSites.delete(session.sites);
    this.#lastUse.delete(scope);
    if (session.adSkip.timer) {
      clearTimeout(session.adSkip.timer);
      session.adSkip.timer = null;
    }
    for (const [dir, holder] of sharedProfileHolders) {
      if (holder.service === this && holder.scope === scope) sharedProfileHolders.delete(dir);
    }
    log.info('browser dead session evicted', { scope });
  }

  /** Attach console, dialog auto-dismiss, and close auto-eviction handlers to a page once. */
  #attachPageListeners(scope: string, session: Session, page: Page): void {
    if (session.wiredPages.has(page)) return;
    session.wiredPages.add(page);
    const captured = session.console;
    page.on('console', (msg) => {
      if (captured.length >= 50) return;
      captured.push(`${msg.type()}: ${msg.text().slice(0, 500)}`);
    });
    page.on('dialog', (dialog) => {
      const record: DialogRecord = {
        type: dialog.type(),
        message: dialog.message().slice(0, 300),
        ...(dialog.defaultValue() ? { defaultValue: dialog.defaultValue().slice(0, 120) } : {}),
        action: 'dismissed',
        at: new Date().toISOString(),
      };
      if (session.dialogs.length >= 20) {
        session.dialogs.shift();
        session.dialogsReadIndex = Math.max(0, session.dialogsReadIndex - 1);
      }
      session.dialogs.push(record);
      log.info('browser dialog auto-dismissed', { scope, type: record.type });
      void dialog.dismiss().catch(() => undefined);
    });
    page.on('close', () => {
      if (this.#sessions.get(scope) !== session) return;
      if (session.page === page) {
        const remaining = session.context.pages().filter((p) => p !== page && !p.isClosed());
        const next = remaining.at(-1);
        if (next) {
          session.page = next;
          this.#attachPageListeners(scope, session, next);
          return;
        }
        this.#evictDeadSession(scope, session);
      }
    });
  }

  /**
   * Whether the window is on screen, so the tool can tell the model whether the user
   * can watch it work.
   *
   * Reporting this on every result is the whole point: a headless browser is invisible
   * to the user, and an agent that cannot tell the difference will happily narrate
   * "he abierto la página" while nothing appears on the screen. Never creates a session.
   */
  isVisible(scope: string): boolean {
    return this.#sessions.get(scope)?.visible ?? false;
  }

  /**
   * Get or create the browser for a conversation.
   *
   * `visible` switches a headless session to a real on-screen window. It is sticky:
   * once a conversation has asked for a visible window it keeps it, because a page
   * with a playing video cannot go back to headless without losing the playback and
   * the sound with it.
   */
  async #session(scope: string, opts?: { visible?: boolean }): Promise<Session> {
    this.#lastUse.set(scope, Date.now());
    // Two tool calls for the same chat arriving together would both miss the map and
    // both launch on the same profile directory: the second launch dies on the profile
    // lock, or worse, wins and leaves the first Chromium running with nobody to close it.
    // Every caller for a scope waits on the one launch in flight.
    for (;;) {
      const pending = this.#opening.get(scope);
      if (!pending) break;
      await pending.catch(() => undefined);
    }
    const opening = this.#openSession(scope, opts);
    this.#opening.set(scope, opening);
    try {
      return await opening;
    } finally {
      if (this.#opening.get(scope) === opening) this.#opening.delete(scope);
      // Un arranque lento no cuenta como reposo.
      this.#lastUse.set(scope, Date.now());
      this.#armReaper();
    }
  }

  /**
   * Pestañas emergentes huérfanas (`about:blank` no gestionadas) y exceso por encima de
   * `MAX_OPEN_TABS`. Ya NO destruye ciegamente pestañas legítimas abiertas con
   * `target="_blank"` o `new_tab`, para que la navegación multi-pestaña funcione.
   * Con ventana visible no se toca nada: esas pestañas son de Nico.
   */
  async #closeExtraPages(session: Session): Promise<void> {
    if (session.visible || session.page.isClosed() !== false) return;
    const allPages = session.context.pages().filter((p) => !p.isClosed());
    const toClose: Page[] = [];
    const kept: Page[] = [];
    for (const p of allPages) {
      if (p === session.page) {
        kept.push(p);
        continue;
      }
      let url = '';
      try {
        url = p.url();
      } catch {
        url = '';
      }
      const isBlankStray = (!url || url === 'about:blank') && !session.managedPages.has(p);
      if (isBlankStray) {
        toClose.push(p);
      } else {
        kept.push(p);
      }
    }
    // Cap total open tabs so popup storms cannot grow memory unboundedly.
    if (kept.length > MAX_OPEN_TABS) {
      const overflow = kept.filter((p) => p !== session.page).slice(0, kept.length - MAX_OPEN_TABS);
      toClose.push(...overflow);
    }
    if (toClose.length === 0) return;
    await Promise.all(toClose.map((p) => p.close().catch(() => undefined)));
    log.info('browser closed extra pages', { count: toClose.length });
  }

  async #openSession(scope: string, opts?: { visible?: boolean }): Promise<Session> {
    const wantVisible = opts?.visible ?? !this.#options.headless;
    const existing = this.#sessions.get(scope);
    if (existing) {
      let pageClosed = false;
      try {
        pageClosed = existing.page.isClosed();
      } catch {
        pageClosed = true;
      }
      if (pageClosed) {
        log.info('browser evicting closed session before reuse', { scope });
        await this.close(scope);
      } else if (wantVisible && !existing.visible) {
        // Relaunch rather than promoting a running context: Chromium cannot change
        // headless-ness in place, and a page mid-playback has to reload anyway. The
        // profile on disk keeps the login.
        log.info('browser relaunching visible', { scope });
        await this.close(scope);
      } else {
        await this.#closeExtraPages(existing);
        return existing;
      }
    }

    const sharedKey = this.#options.sharedProfileKey?.(scope);
    const dir = sharedKey
      ? sharedProfileDir(sharedKey, this.#options.profilesDir)
      : profileDirFor(scope, this.#options.profilesDir);
    mkdirSync(dir, { recursive: true });
    // Un perfil compartido solo lo puede tener abierto un navegador a la vez: si otro
    // ámbito (u otro servicio) lo tiene, se cierra antes. Sus inicios de sesión quedan
    // en disco, así que el otro ámbito lo reabre ya con la sesión puesta.
    if (sharedKey) {
      const holder = sharedProfileHolders.get(dir);
      if (holder && (holder.service !== this || holder.scope !== scope)) {
        log.info('browser shared profile handed over', { from: holder.scope, to: scope });
        await holder.service.close(holder.scope);
      }
    }
    const launchOptions = {
      headless: !wantVisible,
      acceptDownloads: true,
      viewport: this.#options.viewport,
      // Playwright adds --enable-automation by default; it only draws an infobar and
      // sets a flag sites can read, so it goes.
      ignoreDefaultArgs: ['--enable-automation'],
      // Hiding the automation flag costs nothing and keeps sites from serving a
      // degraded "we think you are a bot" page to the agent's own browser.
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        // A visible window is for media, and media that refuses to start because no
        // hand touched the page is exactly the "it says it is playing and it is not"
        // failure. This is a personal browser on the user's own machine, not a kiosk.
        '--autoplay-policy=no-user-gesture-required',
      ],
      // Ceiling on the launch itself. Page timeouts are set separately below because
      // launchPersistentContext has no navigation-timeout option.
      timeout: this.#options.timeoutMs,
      // Todo el trafico del navegador pasa por el proxy guardian: el nombre se resuelve una
      // sola vez, en Node, y solo se conecta a IP publicas (DNS rebinding). Se exenta con
      // allowPrivateHosts (sandbox QA) y con PA_BROWSER_GUARD_PROXY=0. OJO: un Chrome del
      // dueño al que nos conectamos por CDP no se lanza aqui y no pasa por el proxy.
      ...(!this.#options.policy.allowPrivateHosts && guardProxyEnabled()
        ? { proxy: { server: (await this.#startGuardProxy()).url } }
        : {}),
    };
    const { context, channel, release, notice, usesGuardProxy } = await this.#launch(
      scope,
      dir,
      launchOptions,
      sharedKey,
    );
    let page: Page;
    try {
      context.setDefaultTimeout(this.#options.timeoutMs);
      context.setDefaultNavigationTimeout(this.#options.timeoutMs);
      // Con CDP el Chrome es el del dueño: pestaña nueva, sin secuestrar la que tenga abierta.
      page = (release ? undefined : context.pages()[0]) ?? (await context.newPage());
      // Page-side code is plain JS read at runtime, so it is installed rather than
      // serialised out of this module, which the bundler would have renamed.
      await installPageScan(page);
    } catch (err) {
      // The context is not in the map yet, so nothing else would ever close it: the
      // Chromium would hold the profile lock and every later launch for this chat would
      // fail until the daemon restarts.
      await context.close().catch(() => undefined);
      throw err;
    }
    const idleUrl = this.#idleClosed.get(scope);
    this.#idleClosed.delete(scope);
    const idleNote = idleUrl
      ? `El navegador se había cerrado solo tras ${Math.round(this.#options.idleCloseMs / 60_000)} min sin uso (para ahorrar recursos; la sesión iniciada sigue). La última página era ${idleUrl}.`
      : undefined;
    const managedPages = new WeakSet<Page>();
    managedPages.add(page);
    const session: Session = {
      context,
      page,
      visible: wantVisible || release !== undefined,
      channel,
      usesGuardProxy,
      managedPages,
      wiredPages: new WeakSet<Page>(),
      dialogs: [],
      dialogsReadIndex: 0,
      release,
      notice: [notice, idleNote].filter(Boolean).join(' ') || undefined,
      // Code generation disabled: the sandbox may call the functions it is given, but
      // it cannot build new code from strings or wasm, which removes the eval/Function
      // side of the escape surface.
      sandbox: vm.createContext({}, { codeGeneration: { strings: false, wasm: false } }),
      sites: { file: resolve(this.#grantsFile()), scope, temporary: new Map(), pending: new Set() },
      navigation: new Map(),
      revision: 0,
      tail: Promise.resolve(),
      console: [],
      adSkip: {
        timer: null,
        intervalMs: Math.max(250, this.#options.policy.adSkipIntervalMs ?? 1000),
        skipped: 0,
        polls: 0,
        lastAt: null,
        generation: 0,
      },
    };
    this.#sessions.set(scope, session);
    liveSites.add(session.sites);
    if (sharedKey) sharedProfileHolders.set(dir, { service: this, scope });

    context.on('close', () => {
      this.#evictDeadSession(scope, session);
    });
    context.on('page', (newPage) => {
      session.managedPages.add(newPage);
      this.#attachPageListeners(scope, session, newPage);
      void installPageScan(newPage).catch(() => undefined);
    });
    this.#attachPageListeners(scope, session, page);

    this.#installPolicy(scope, session);
    this.#startAdSkip(scope, session);
    log.info('browser opened', {
      scope,
      headless: this.#options.headless,
      channel,
      usesGuardProxy,
    });
    return session;
  }

  /**
   * Start the browser, preferring the installed one.
   *
   * An installed Chrome/Edge gets its own profile directory (`<dir>-chrome`): a profile
   * written by Playwright's bundled Chromium can be newer than the installed browser,
   * and Chrome refuses or resets a profile from a newer version. The cost is that a
   * session logged in under the old bundled profile does not carry over once.
   * If the requested browser is not installed the bundled one starts instead, with the
   * original profile, and the fallback is logged. Any other launch error is real and
   * propagates (for example a profile lock held by another process).
   */
  async #launch(
    scope: string,
    dir: string,
    launchOptions: Parameters<typeof import('playwright').chromium.launchPersistentContext>[1],
    sharedKey?: string,
  ): Promise<{
    context: BrowserContext;
    channel: BrowserChannel;
    release?: () => Promise<void>;
    notice?: string;
    usesGuardProxy: boolean;
  }> {
    // Carga diferida: playwright pesa ~85 ms de arranque y solo se usa al abrir el navegador.
    const { chromium } = await import('playwright');
    const port = this.#options.cdpPort;
    let notice: string | undefined;
    if (sharedKey && this.#options.backend === 'opencode') {
      // Chrome normal del dueño por OpenCode Browse: sus pestañas de agente van en segundo plano.
      try {
        const endpoint = await opencodeEndpoint(this.#options.opencode);
        const browser = await chromium.connectOverCDP(endpoint, {
          timeout: this.#options.timeoutMs,
        });
        const context = browser.contexts()[0];
        if (!context) {
          await browser.close().catch(() => undefined);
          throw new Error('OpenCode Browse no tiene ningún Chrome conectado.');
        }
        const before = new Set(context.pages());
        return {
          context,
          channel: 'chrome',
          usesGuardProxy: false,
          // Cierra solo las pestañas que abrió Asistenta y suelta la conexión; Chrome sigue abierto.
          release: async () => {
            for (const pg of context.pages()) {
              if (!before.has(pg)) await pg.close().catch(() => undefined);
            }
            await browser.close();
          },
        };
      } catch (err) {
        const motivo = err instanceof Error ? err.message.split('\n')[0] : 'error desconocido';
        log.warn('browser opencode unavailable, using default path', { scope });
        notice = `No pude usar tu Chrome con OpenCode Browse (${motivo}); sigo con el navegador de siempre.`;
      }
    }
    if (sharedKey && port) {
      // Chrome real del dueño: perfil dedicado, puerto solo en loopback, sesión que persiste.
      try {
        const profile = `${dir}-cdp`;
        mkdirSync(profile, { recursive: true });
        const endpoint = await ensureChromeDebugPort(profile, port, this.#options.cdpDeps);
        const browser = await chromium.connectOverCDP(endpoint, {
          timeout: this.#options.timeoutMs,
        });
        const context = browser.contexts()[0];
        if (!context) {
          await browser.close().catch(() => undefined);
          throw new Error('Chrome no tiene ninguna ventana de perfil abierta.');
        }
        return {
          context,
          channel: this.#options.channel === 'chromium' ? 'chrome' : this.#options.channel,
          usesGuardProxy: false,
          release: () => browser.close(),
        };
      } catch (err) {
        // Sin Chrome o sin respuesta: se sigue con el perfil propio (#1879) y se avisa.
        const motivo = err instanceof Error ? err.message.split('\n')[0] : 'error desconocido';
        log.warn('browser cdp unavailable, using own profile', { scope });
        notice = [
          notice,
          `No pude abrir tu Chrome con puerto (${motivo}); uso el navegador propio de Asistenta con tu perfil compartido.`,
        ]
          .filter(Boolean)
          .join(' ');
      }
    }
    const usesGuardProxy = Boolean(launchOptions?.proxy);
    const wanted = this.#options.channel;
    if (wanted !== 'chromium') {
      try {
        const profile = `${dir}-${wanted}`;
        mkdirSync(profile, { recursive: true });
        const context = await chromium.launchPersistentContext(profile, {
          ...launchOptions,
          channel: wanted,
        });
        return { context, channel: wanted, notice, usesGuardProxy };
      } catch (err) {
        if (!isMissingBrowserError(err)) throw err;
        log.warn('browser channel not installed, using bundled chromium', { scope, wanted });
      }
    }
    return {
      context: await chromium.launchPersistentContext(dir, launchOptions),
      channel: 'chromium',
      notice,
      usesGuardProxy,
    };
  }

  /**
   * Is the current page a bot challenge or captcha that a person has to solve?
   *
   * Never tries to get past it: the answer exists so the caller can stop and hand the
   * page to the user instead of pretending the task went through. Returns null for a
   * normal page and also when the page cannot be inspected (mid-navigation), because a
   * guess either way would be worse than saying nothing.
   */
  async detectChallenge(
    scope: string,
  ): Promise<{ kind: ChallengeKind; url: string; title: string } | null> {
    const session = this.#sessions.get(scope);
    if (!session) return null;
    try {
      // A click or open may still be mid-navigation; the challenge page itself loads fast.
      await session.page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => {});
      const raw = (await session.page.evaluate(CHALLENGE_PROBE)) as string;
      const sig = JSON.parse(raw) as ChallengeSignals;
      const kind = classifyChallenge(sig);
      return kind ? { kind, url: sig.url, title: sig.title } : null;
    } catch {
      return null;
    }
  }

  /**
   * Put the current page in front of the user: same profile, visible window, same URL,
   * so they can solve the challenge by hand and the clearance cookie lands in the
   * profile the agent keeps using. Returns false when nothing could be reopened.
   */
  async handToUser(scope: string): Promise<boolean> {
    const session = this.#sessions.get(scope);
    if (!session) return false;
    // Already on screen: reopening would reload the page under the user's hands.
    if (session.visible) return true;
    const url = session.page.url();
    try {
      await this.open(scope, url, { visible: true });
      return true;
    } catch (err) {
      log.warn('browser could not be shown to the user', { scope, err });
      // The headless window was closed to make room for the visible one. Without a
      // display the visible launch fails and leaves the conversation with no browser
      // (and sometimes a profile lock), so put the headless one back, best effort.
      await this.#restoreHeadless(scope, url);
      return false;
    }
  }

  async #restoreHeadless(scope: string, url: string): Promise<void> {
    if (this.#sessions.has(scope)) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.open(scope, url, { visible: false });
        return;
      } catch (err) {
        log.warn('browser could not be restored after a failed visible launch', {
          scope,
          attempt,
          err,
        });
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }

  // ---- grants that survive a restart ---------------------------------------

  #grantsFile(): string {
    return join(this.#options.profilesDir, DOMAIN_GRANTS_FILE);
  }

  // Una copia por sesión resucitaba un permiso revocado desde otra instancia
  // al cerrar el navegador. Solo se escribe al conceder o revocar de verdad.
  #readGrants(): Record<string, unknown> {
    const file = this.#grantsFile();
    if (!existsSync(file)) return {};
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Formato de permisos de navegador no válido');
    }
    return parsed as Record<string, unknown>;
  }

  #saveGrants(scope: string, grants: unknown[]): void {
    const all = { ...this.#readGrants(), [scope]: grants };
    mkdirSync(this.#options.profilesDir, { recursive: true });
    const tmp = uniqueTmpPath(this.#grantsFile());
    try {
      writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
      renameSync(tmp, this.#grantsFile());
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
  }

  /** Solo decisiones «Siempre» vigentes, no visitas sueltas ni permisos de sesión. */
  listDomainGrants(scope: string): DomainGrant[] {
    try {
      return parseGrants(this.#readGrants()[scope]);
    } catch {
      return [];
    }
  }

  /** Lectura estricta para que el comando no dé por vacía una lista ilegible. */
  #entries(scope: string): unknown[] {
    const records = this.#readGrants()[scope];
    if (records === undefined) return [];
    if (!Array.isArray(records)) throw new Error('Lista de sitios no válida');
    return records;
  }

  #activeSites(scope: string): SiteAccess[] {
    const file = resolve(this.#grantsFile());
    return [...liveSites].filter((s) => s.scope === scope && s.file === file);
  }

  /** Inspección del dueño. No abre un perfil, no llama a la red ni guarda visitas. */
  sitePermissions(scope: string) {
    const now = Date.now();
    const sites = new Map<string, { scope: 'always' | 'session'; expiresAt: number }>();
    for (const session of this.#activeSites(scope)) {
      for (const [origin, expiresAt] of session.temporary) {
        if (expiresAt > now && expiresAt > (sites.get(origin)?.expiresAt ?? 0)) {
          sites.set(origin, { scope: 'session', expiresAt });
        }
      }
    }
    for (const grant of parseGrants(this.#entries(scope), now)) {
      sites.set(grant.origin, { scope: grant.scope, expiresAt: grant.expiresAt });
    }
    return [...sites]
      .map(([origin, entry]) => ({ origin, ...entry }))
      .sort((a, b) => a.origin.localeCompare(b.origin));
  }

  get automaticNavigation(): boolean {
    return this.#options.policy.autoApprove === true;
  }

  /**
   * Solo el origen nombrado en este hilo. No usar revokeDomain: su contrato
   * incluye subdominios y todos los puertos. Las entradas ajenas se conservan
   * tal cual, también si alguna no se entiende o está caducada.
   */
  revokeOrigin(scope: string, origin: string): boolean {
    if (!isGrantOrigin(origin)) return false;
    let removed = false;
    for (const session of this.#activeSites(scope)) {
      if (session.temporary.delete(origin)) removed = true;
      for (const pending of session.pending) {
        if (pending.origin === origin) {
          session.pending.delete(pending);
          removed = true;
        }
      }
    }
    const records = this.#entries(scope);
    const keep = records.filter(
      (item) =>
        !(
          item &&
          typeof item === 'object' &&
          'origin' in item &&
          item.origin === origin &&
          'scope' in item &&
          item.scope === 'always'
        ),
    );
    if (keep.length !== records.length) {
      this.#saveGrants(scope, keep);
      removed = true;
    }
    return removed;
  }

  /** Revoca también permisos temporales. No confirma el borrado si falla el disco. */
  revokeDomain(scope: string, host: string): string[] {
    const session = this.#sessions.get(scope);
    const grants = new Map(parseGrants(this.#readGrants()[scope]).map((g) => [g.origin, g]));
    const removed = revokeGrant(grants, host, domainCovers);
    if (removed.length) this.#saveGrants(scope, [...grants.values()]);
    if (session) {
      session.revision++;
      for (const key of session.sites.temporary.keys()) {
        const site = urlHostname(key);
        if (site && domainCovers(host, site)) {
          session.sites.temporary.delete(key);
          if (!removed.includes(site)) removed.push(site);
        }
      }
    }
    if (removed.length) log.info('browser domain grant revoked', { scope, removed });
    return removed.sort();
  }

  // ---- automatic advert skipping -------------------------------------------

  /**
   * Poll the page for a skip button and press it.
   *
   * This is the difference between "the agent can skip adverts" and "the user does not
   * watch adverts while the agent works". The model-driven version was already in
   * place and it was not enough: it fires on the agent's schedule, and every step
   * between noticing and clicking costs a tool call, a token round trip and a model
   * decision. On a six-second pre-roll that arrives after the pre-roll.
   *
   * So the watcher is not optional and the model is not in the loop. It only presses
   * the narrow set of selectors in `ads.ts`, it never clicks anything else, and it
   * runs on a timer rather than on the model's schedule, so it costs no tokens.
   */
  #startAdSkip(scope: string, session: Session): void {
    if (session.adSkip.intervalMs <= 0) return;
    const tick = async (): Promise<void> => {
      // The session was closed or replaced while this timer was pending: this poll
      // would evaluate against whatever page is there now, so it stops for good.
      if (this.#sessions.get(scope) !== session) return;
      let pageUrl = '';
      try {
        if (session.page.isClosed()) return;
        pageUrl = session.page.url();
      } catch {
        return;
      }
      // Strictly gate 1Hz ad-skip polling to video/media domains so ordinary websites
      // pay zero renderer/CDP polling overhead.
      if (isAdSkipHost(pageUrl)) {
        session.adSkip.polls++;
        try {
          const result = await callPageAdClick<typeof AD_ARGS, AdSkipResult>(session.page, AD_ARGS);
          if (result.clicked > 0) {
            session.adSkip.skipped += result.clicked;
            session.adSkip.lastAt = new Date().toISOString();
            log.info('ad skipped', { buttons: result.clicked });
          }
        } catch (err) {
          // Navigating pages make evaluate throw. That is the normal case, not an error
          // worth surfacing: the next tick tries again.
          log.debug('ad skip poll skipped', { err });
        }
      }
      session.adSkip.timer = setTimeout(() => void tick(), session.adSkip.intervalMs);
      session.adSkip.timer.unref?.();
    };
    session.adSkip.timer = setTimeout(() => void tick(), session.adSkip.intervalMs);
    session.adSkip.timer.unref?.();
  }

  /**
   * What the automatic skipper has achieved, for the model to report and for tests.
   */
  adSkipStats(scope: string): { polls: number; skipped: number; lastAt: string | null } {
    const session = this.#sessions.get(scope);
    return session
      ? {
          polls: session.adSkip.polls,
          skipped: session.adSkip.skipped,
          lastAt: session.adSkip.lastAt,
        }
      : { polls: 0, skipped: 0, lastAt: null };
  }

  /** Poll now, outside the schedule. Used by the `media` action's skip_ad. */
  async skipAdNow(scope: string): Promise<{ clicked: number; adShowing: boolean; total: number }> {
    const session = await this.#session(scope);
    session.adSkip.polls++;
    const result = await callPageAdClick<typeof AD_ARGS, AdSkipResult>(session.page, AD_ARGS);
    if (result.clicked > 0) {
      session.adSkip.skipped += result.clicked;
      session.adSkip.lastAt = new Date().toISOString();
      log.info('ad skipped', { buttons: result.clicked });
    }
    return { ...result, total: session.adSkip.skipped };
  }

  /** Read the media state of the page in one evaluate. */
  async mediaState(scope: string): Promise<MediaState> {
    const session = await this.#session(scope);
    return callPageMediaState<typeof AD_ARGS, MediaState>(session.page, AD_ARGS);
  }

  /**
   * Domain enforcement at the network layer, not only at navigation.
   *
   * The rule is deliberately asymmetric, and the asymmetry is the design:
   *
   * - A *navigation* to a host nobody approved is asked about first, then blocked on
   *   refusal. That is the move the human cares about: where the agent may go.
   * - A navigation to a host on the sensitive list is refused outright.
   * - **Subresources load from any host, including the sensitive ones.** The first
   *   version of this aborted them too, and that is exactly why YouTube rendered as a
   *   blank rectangle for twenty minutes: every YouTube page pulls its sign-in widget
   *   from accounts.google.com, and killing that request kills the app's whole initial
   *   script chain. A page loading its own login widget is not the agent logging into
   *   a bank; treating the two as one act broke every site with a sign-in button. The
   *   residual risk - a page rendering a login form the agent could then type into - is
   *   handled by the gate's credential rules and by the system prompt's absolute ban on
   *   typing passwords, not by blanking the page.
   * - The sensitive list still refuses everything the agent *navigates* to: open, a
   *   link click, a redirect. That is the real threat and it stays closed.
   *
   * What this does not do is block exfiltration over a subresource: a page the agent
   * reads could beacon to a third party. Closing that completely means breaking every
   * CDN-backed site, so it is a stated trade-off rather than a pretence. The gate is
   * about where the agent *acts*, and every approval and refusal is logged.
   */
  /** A plain object whose constructor lives in the sandbox realm, not in ours. */
  #newSandboxState(sandbox: vm.Context): unknown {
    return vm.runInContext('({})', sandbox, { timeout: 1000 });
  }

  #installPolicy(scope: string, session: Session): void {
    const denied = [...(this.#options.policy.deniedHosts ?? []), ...DEFAULT_DENIED];
    /** host -> true si es público; se reutiliza para todos sus subrecursos. */
    const privateHosts = new Map<string, boolean>();
    // Cualquier respuesta (subrecurso, redireccion) que llegue de una IP local o privada
    // envenena el host: las siguientes peticiones a ese nombre se abortan en la ruta.
    session.context.on('response', (response) => {
      if (this.#options.policy.allowPrivateHosts || session.usesGuardProxy) return;
      const host = urlHostname(response.url());
      if (!host) return;
      void response
        .serverAddr()
        .then((peer) => {
          if (peer && !isPublicIp(peer.ipAddress)) {
            privateHosts.set(host, false);
            log.warn('browser connected to a local or private address behind a public name', {
              scope,
              host,
            });
          }
        })
        .catch(() => undefined);
    });
    void session.context.route('**/*', async (route) => {
      const request = route.request();
      const host = urlHostname(request.url());
      if (!host) return route.abort();

      const isDocument = request.isNavigationRequest() && request.resourceType() === 'document';
      // Local y privado se rechaza para TODO (documentos, xhr, fetch, iframes,
      // imágenes): una página pública podía pedir http://127.0.0.1:... y golpear
      // paneles locales (confused deputy). Se cachea por host: resolver DNS en
      // cada subrecurso haría la navegación mucho más lenta.
      if (!this.#options.policy.allowPrivateHosts) {
        let ok = privateHosts.get(host);
        if (ok === undefined) {
          ok = await isFetchableResolved(request.url());
          privateHosts.set(host, ok);
        }
        if (!ok) {
          log.warn('browser request to a local or private address refused', { scope, host });
          return route.abort();
        }
      }
      const blocked = denied.some((d) => domainCovers(d.trim(), host));
      if (blocked && isDocument) {
        log.warn('browser navigation to sensitive host refused', { scope, host });
        return route.abort();
      }
      // Everything else - scripts, styles, fonts, images, media, xhr - loads normally,
      // including from sensitive hosts. See the rationale above.
      if (!isDocument) return route.continue();

      // Only a top-level navigation is a destination the user has an opinion about.
      // An advert iframe is a document navigation too, and it was the single biggest
      // source of pointless prompts: every pre-roll on YouTube opens
      // tpc.googlesyndication.com in a frame, so the user was asked to approve an ad
      // server mid-song. A frame cannot navigate the user's browser anywhere new.
      // request.frame() throws for a navigation issued before its frame exists -
      // exactly what a popup / target=_blank navigation is. That used to escape as
      // an unhandled rejection and kill the daemon, and the new tab never opened.
      // A frame that does not exist yet is by definition a new top-level page.
      let frame: Frame | null = null;
      try {
        frame = request.frame();
      } catch {
        frame = null;
      }
      const isTopLevel =
        frame === null ||
        frame === session.page.mainFrame() ||
        session.context
          .pages()
          .some(
            (p) => !p.isClosed() && typeof p.mainFrame === 'function' && frame === p.mainFrame(),
          );
      if (!isTopLevel) return route.continue();

      const ticket = frame ? session.navigation.get(frame) : undefined;
      // Una sola solicitud de la navegación original, después del veto de
      // host/IP. Un salto, popup u otro documento sigue su propia política.
      if (ticket?.onceUrl && ticket.onceUrl === documentUrl(request.url())) {
        ticket.onceUrl = undefined;
        return route.continue();
      }

      // A click or a redirect can move the browser somewhere the agent never named,
      // so approval is requested here rather than trusting open to be the only way in.
      // Aborting silently left a clicked link hanging until it timed out, which reads
      // to the model as "the click did nothing".
      const ok = await this.#allowHost(
        scope,
        session,
        host,
        request.url(),
        `La página quiere llevarte a ${host}.`,
      );
      if (!ok) {
        log.warn('browser navigation to unapproved domain refused', { scope, host });
        return route.abort();
      }
      if (ticket && ok === 'once') ticket.approvedRedirect = documentUrl(request.url());
      return route.continue();
    });
  }

  /**
   * Ask, or not, about one host. One place so the rule cannot differ between `open`
   * and a click that navigates.
   */
  async #allowHost(
    scope: string,
    session: Session,
    host: string,
    url: string,
    reason: string,
  ): Promise<'once' | 'remembered' | false> {
    const origin = new URL(url).origin;
    if (this.#granted(scope, session, origin)) return 'remembered';
    if (this.#options.policy.autoApprove) {
      // El control total no es una pulsación de «Siempre». Al desactivarlo
      // no debe quedar una lista de destinos que el dueño nunca confirmó.
      log.info('browser domain auto-approved', { scope, host, reason: 'full control' });
      return 'once';
    }
    const revision = session.revision;
    const request = { origin };
    session.sites.pending.add(request);
    let current = false;
    this.#busy.set(scope, (this.#busy.get(scope) ?? 0) + 1);
    let choice: DomainDecision;
    try {
      choice = await this.#options.policy.approve(scope, host, reason, origin);
    } finally {
      current = session.sites.pending.delete(request);
      this.#busy.set(scope, (this.#busy.get(scope) ?? 1) - 1);
      this.#lastUse.set(scope, Date.now());
    }
    if (!current || this.#sessions.get(scope) !== session || revision !== session.revision)
      return false;
    if (choice === true) return 'once'; // Interfaz antigua: un sí no especifica duración.
    if (!choice || choice.approved !== true) return false;
    if (choice.scope === 'once') return 'once';
    const grant = makeGrant(host, Date.now(), origin);
    if (!grant) return false;
    if (choice.scope === 'session') {
      session.sites.temporary.set(origin, Date.now() + DOMAIN_SESSION_MS);
    } else if (choice.scope === 'always') {
      try {
        const grants = this.listDomainGrants(scope).filter((g) => g.origin !== origin);
        this.#saveGrants(scope, [...grants, grant]);
      } catch {
        // La visita se aprobó; la siguiente volverá a preguntar.
        session.notice = 'No he podido guardar el permiso del sitio. Solo vale para esta visita.';
        log.warn('browser domain grant not saved', { scope, host });
        return 'once';
      }
    } else return false;
    log.info('browser domain approved', { scope, host, duration: choice.scope });
    return 'remembered';
  }

  #granted(scope: string, session: Session, origin: string): boolean {
    const now = Date.now();
    for (const [site, until] of session.sites.temporary) {
      if (until <= now) session.sites.temporary.delete(site);
    }
    return (
      session.sites.temporary.has(origin) ||
      this.listDomainGrants(scope).some((g) => g.origin === origin)
    );
  }

  /**
   * Navigate. The domain must be approved first: this is the only place the agent can
   * choose a new destination, and it is the moment the human decides.
   *
   * A 404 or a 5xx gets one automatic retry from the site root, because a dead deep
   * link is nearly always a URL the model made up: `renfe.com/es/es/inspirate/
   * experiencias/renfe-al-dia/rio` came straight out of a language model's memory and
   * does not exist. Burning a turn on that is avoidable, and the site root almost always
   * answers. The result says so (`retryFromRoot`), so the model knows it is now on the
   * home page and must not describe it as the page it asked for.
   */
  async open(scope: string, url: string, opts?: { visible?: boolean }): Promise<OpenResult> {
    const result = await this.#openInner(scope, url, opts);
    const session = this.#sessions.get(scope);
    // Aviso de una línea (p. ej. «no pude abrir tu Chrome, uso el navegador de Asistenta»),
    // una sola vez por sesión.
    if (session?.notice) {
      result.note = [session.notice, result.note].filter(Boolean).join(' ');
      session.notice = undefined;
    }
    return result;
  }

  async #validatePublicUrl(url: string): Promise<string> {
    const host = urlHostname(url);
    if (!host) throw new Error(`no es una URL valida: ${url}`);

    // Before the approval prompt: the user must never be asked "¿Abro localhost?"
    // for something that would let the agent reach this machine's own services or
    // the cloud metadata endpoint.
    if (!this.#options.policy.allowPrivateHosts && !(await isFetchableResolved(url))) {
      throw new Error(
        `no abro ${host}: es una direccion local o privada (localhost, red interna, metadatos). ` +
          'El navegador solo abre sitios publicos http(s).',
      );
    }

    const denied = [...(this.#options.policy.deniedHosts ?? []), ...DEFAULT_DENIED];
    const blocked = denied.find((d) => domainCovers(d.trim(), host));
    if (blocked) {
      throw new Error(
        `no abro ${host}: esta en la lista de sitios sensibles (${blocked.trim()}). ` +
          'Si de verdad lo necesitas, quitalo de la lista de denegados.',
      );
    }
    return host;
  }

  async #navigateSessionPage(
    scope: string,
    session: Session,
    url: string,
    host: string,
    once: boolean,
  ): Promise<OpenResult> {
    // open/newTab consultan antes de goto. Su propia ruta de documento no
    // debe volver a preguntar ni conceder por ello el dominio a otra pestaña.
    const frame = session.page.mainFrame?.();
    if (frame && session.navigation.has(frame)) throw new Error('Ya hay una navegación en curso');
    const ticket: NavigationTicket = { onceUrl: once ? documentUrl(url) : undefined };
    if (frame) session.navigation.set(frame, ticket);
    let response: Awaited<ReturnType<Page['goto']>>;
    try {
      response = await session.page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: this.#options.timeoutMs,
      });
    } finally {
      if (frame) session.navigation.delete(frame);
    }
    // DNS rebinding: la guarda de arriba resolvio el nombre en Node, pero Chromium lo
    // resuelve por su cuenta al conectar. La IP a la que de verdad se conecto manda: si
    // es local o privada, se descarta la pagina y no se devuelve nada de ella.
    // (Solo se omite cuando ESTA sesión usa el proxy guardian; una sesión CDP sin proxy
    // mantiene la comprobación aunque otra sesión del mismo servicio use el proxy.)
    if (!this.#options.policy.allowPrivateHosts && !session.usesGuardProxy) {
      const peer = await response?.serverAddr().catch(() => null);
      if (peer && !isPublicIp(peer.ipAddress)) {
        await this.close(scope);
        throw new Error(
          `no abro ${host}: el navegador acabo conectando a una direccion local o privada (${peer.ipAddress}) aunque el nombre parecia publico (DNS rebinding).`,
        );
      }
    }
    const finalHost = urlHostname(session.page.url()) ?? host;
    const finalUrl = session.page.url();
    const changedOrigin =
      finalHost !== host ||
      (urlHostname(finalUrl) !== null && new URL(finalUrl).origin !== new URL(url).origin);
    // A redirect to a different host is a new destination: the approval was for the
    // URL the agent asked about, not for whatever it lands on.
    if (
      changedOrigin &&
      !this.#granted(scope, session, new URL(finalUrl).origin) &&
      ticket.approvedRedirect !== documentUrl(finalUrl)
    ) {
      await this.close(scope);
      throw new Error(
        `${host} redirigio a ${finalHost}, que no esta autorizado. Pregunta al usuario antes de continuar.`,
      );
    }

    const status = response?.status() ?? null;
    const base = { url: session.page.url(), title: await session.page.title(), status };
    if (status === null) {
      return {
        ...base,
        visible: session.visible,
        note: `${url} no devolvio ninguna respuesta (HTTP desconocido). Puede ser una pagina que solo carga con JavaScript, o un host que no contesta.`,
      };
    }
    if (status !== 404 && status < 500) {
      return { ...base, visible: session.visible };
    }

    const root = `${new URL(url).origin}/`;
    log.info('browser open failed, retrying from root', { scope, url, status, root });
    const retry = await session.page
      .goto(root, { waitUntil: 'domcontentloaded', timeout: this.#options.timeoutMs })
      .catch(() => null);
    const rootStatus = retry?.status() ?? null;
    const title = await session.page.title();
    if (rootStatus !== null && rootStatus < 400) {
      return {
        url: session.page.url(),
        title,
        status,
        visible: session.visible,
        retryFromRoot: true,
        retryUrl: root,
        statusAfterRetry: rootStatus,
        note: `${url} devolvio HTTP ${status}: esa URL no existe. He abierto la pagina principal del sitio (${root}, HTTP ${rootStatus}) en su lugar. Estas en la home, no en la pagina que pediste: sigue desde aqui con un snapshot.`,
      };
    }
    return {
      url: session.page.url(),
      title,
      status,
      visible: session.visible,
      retryFromRoot: false,
      retryUrl: root,
      statusAfterRetry: rootStatus,
      note: `${url} devolvio HTTP ${status} y la pagina principal (${root}) tampoco ha cargado (HTTP ${rootStatus ?? 'sin respuesta'}). El sitio no esta respondiendo o esa URL no es real. No sigas por aqui: prueba con otra pagina, o di al usuario que el sitio no carga.`,
    };
  }

  async #openInner(scope: string, url: string, opts?: { visible?: boolean }): Promise<OpenResult> {
    const host = await this.#validatePublicUrl(url);
    const session = await this.#session(scope, { visible: opts?.visible });
    const allowed = await this.#allowHost(
      scope,
      session,
      host,
      url,
      `Abrir ${host} en el navegador.`,
    );
    if (!allowed) throw new Error(`el usuario no autorizo el dominio ${host}`);
    return this.#navigateSessionPage(scope, session, url, host, allowed === 'once');
  }

  /**
   * A compact text view of the page: title, url, the interactive elements with their
   * role, their current value and a selector, plus any open suggestion panel.
   *
   * This is the locator-first discovery step. The model reads this instead of a
   * screenshot and then targets elements by selector, which is what stops coordinate
   * guessing from being the default way to operate a page.
   *
   * It is written for driving, not only for reading. Every line names the kind of
   * control, carries its ARIA role so `getByRole` can be used, shows the value a field
   * currently holds, and ends with the element's index so the model can refer to it by
   * position when a selector does not work. Open suggestions are announced before the
   * list, because "there are 4 suggestions open right now" is the fact that decides
   * the next action.
   */
  /** What the element behind `selector` is and does, for the permission gate. */
  async describeTarget(scope: string, rawSelector: string): Promise<string> {
    const session = await this.#session(scope);
    const selector = expandRef(rawSelector);
    const literal = await describeTarget(session.page, selector, 1_000, 1_000);
    if (literal !== UNREADABLE_TARGET) return literal;
    // The model may name the element by the text it reads on screen. The action resolves
    // that through the rescue chain (role, text, label, similarity); the gate has to
    // read the SAME element, not report the name as unreadable.
    const found = await this.#resolveLocator(session, selector, 4_000).catch(() => null);
    if (!found) return UNREADABLE_TARGET;
    return describeLocator(found.locator);
  }

  /** The card/row text around the element, for the gate question (see describeContext). */
  async describeContext(scope: string, selector: string): Promise<string> {
    const session = await this.#session(scope);
    const found = await this.#resolveLocator(session, selector, 3_000).catch(() => null);
    return found ? describeContext(found.locator) : '';
  }

  /**
   * Deterministic check of a declared expectation: does the visible text of the page
   * (after a selection) contain `expected`? Case and accent insensitive substring.
   * It checks only that the declared text is present, not that it means what the task
   * needs.
   */
  async pageShows(scope: string, expected: string): Promise<boolean> {
    const session = await this.#session(scope);
    const text = await session.page
      .locator('body')
      .innerText({ timeout: 2_000 })
      .catch(() => '');
    return textIncludes(text, expected);
  }

  /** Amounts and address lines on the current page, for a payment confirmation. */
  async summarisePage(scope: string): Promise<string> {
    const session = await this.#session(scope);
    return pageSummary(session.page);
  }

  /**
   * The page for the model. Compact by default (see formatCompactSnapshot);
   * `full` lists every element instead of the viewport-first slice, and
   * PA_BROWSER_SNAPSHOT=verbose brings back the old long format unchanged.
   */
  async snapshot(scope: string, limit = 120, opts: { full?: boolean } = {}): Promise<string> {
    if (snapshotVerbose()) {
      const scan = await this.elements(scope, limit);
      return formatSnapshot(scan);
    }
    const session = await this.#session(scope);
    const capped = Math.max(1, Math.min(600, opts.full ? Math.max(limit, 200) : limit));
    const scan = await callPageScan<{ max: number; dedupe: boolean; facts: boolean }, PageScan>(
      session.page,
      { max: capped, dedupe: true, facts: true },
    );
    const inFrames = await this.#scanChildFrames(session.page);
    if (inFrames.length) scan.frames = inFrames;
    return formatCompactSnapshot(scan, {
      full: opts.full,
      truncated: scan.elements.length >= capped,
    });
  }

  /** The structured version of the snapshot, for anything that wants the fields. */
  async elements(scope: string, limit = 120): Promise<PageScan> {
    const session = await this.#session(scope);
    return this.#scan(session, limit);
  }

  /**
   * The interactive elements inside the page's child frames. A page that embeds its form
   * in an iframe (payment, booking widget, login) looked empty to the model: the scan only
   * ran in the main document. Bounded (4 frames, 40 elements each) and best effort: a frame
   * that is detached, hidden or refuses the scan is skipped, never an error.
   */
  async #scanChildFrames(page: Page): Promise<Array<{ url: string; elements: PageElement[] }>> {
    const frames = childFrames(page);
    const out: Array<{ url: string; elements: PageElement[] }> = [];
    for (const frame of frames) {
      if (out.length >= MAX_SCANNED_FRAMES) break;
      try {
        const scan = await callPageScan<{ max: number }, PageScan>(frame, { max: 40 });
        const elements = scan.elements.filter((el) => el.name || el.value);
        if (elements.length) out.push({ url: frame.url(), elements });
      } catch {
        // Frame went away or is not scannable.
      }
    }
    return out;
  }

  /** One pass over the page. */
  async #scan(session: Session, limit: number): Promise<PageScan> {
    const capped = Math.max(1, Math.min(600, limit));
    return callPageScan<{ max: number }, PageScan>(session.page, { max: capped });
  }

  /**
   * Turn whatever the model said into a locator, trying strategies in order.
   *
   * This is the rescue chain, and the order is the whole design:
   *
   * 1. The literal selector, when the target looks like one. Nothing beats the thing the
   *    model was given by the page itself.
   * 2. ARIA roles, by accessible name. This is how a real accessibility tree is meant
   *    to be driven and it survives class-name churn.
   * 3. Visible text, then the label of a form control.
   * 4. Accent- and case-insensitive similarity against everything on screen.
   *
   * The production trace had twelve calls and one selector failure, and the single
   * selector failure ended the turn. A chain that ends with "the closest thing on the
   * page is 'Barcelona'" turns most of those wasted turns into a click.
   *
   * Each strategy gets a slice of the budget rather than the whole of it, so a slow
   * first guess cannot eat the time the later ones need, and the last stage keeps a
   * reserved share so a page with nothing remotely similar does not spend the whole
   * wait proving it, twelve slow times over, and then never get asked.
   */
  async #resolveLocator(
    session: Session,
    rawTarget: string,
    budgetMs: number,
  ): Promise<Resolved | null> {
    const page = session.page;
    const target = expandRef(rawTarget);
    const attempts: Array<{
      how: string;
      js: string;
      selector: string | null;
      make: () => Locator;
    }> = [];

    // Every strategy carries the JavaScript expression that reproduces it, because a
    // caller may act on the result later rather than right now - `fill` resolves a
    // field and then types into it. `Locator.toString()` is a debug rendering
    // ("locator('#a').first()"), not a selector, and feeding that back into
    // `page.locator(...)` fails; the expression below is what actually works.
    attempts.push(...rescueAttempts(page, 'page', target, ''));

    const stageDeadline = Date.now() + Math.max(RESCUE_SLICE_MS, budgetMs - budgetMs / 3);
    if (childFrames(page).length === 0) {
      const hit = await firstVisible(attempts, stageDeadline);
      if (hit) return hit;
      return this.#resolveBySimilarity(session, target);
    }

    // With child frames the old order charged every iframe-resident target the whole
    // main-document stage (~2/3 of the budget, twice per fill). The main document
    // still wins - it gets a first pass and a last pass around the frames - but an
    // element that only exists in a frame now costs a slice, not the whole stage.
    // Trade-off, accepted: a main element that appears LATE (lazy load) with the same
    // name as a frame element now loses to the frame one; before it always won.
    const quickMain = await firstVisible(attempts, Date.now() + RESCUE_SLICE_MS);
    if (quickMain) return quickMain;
    const inFrame = await this.#resolveInFrames(page, target);
    if (inFrame) return inFrame;
    const lateMain = await firstVisible(attempts, stageDeadline);
    if (lateMain) return lateMain;

    return this.#resolveBySimilarity(session, target);
  }

  /** The same rescue chain, per child frame, with a short wait: the frame is already loaded. */
  async #resolveInFrames(page: Page, target: string): Promise<Resolved | null> {
    const frames = childFrames(page);
    for (let i = 0; i < frames.length && i < MAX_SCANNED_FRAMES; i++) {
      const frame = frames[i] as Frame;
      const rootJs = frameJsExpression(page, frame);
      if (!rootJs) continue;
      const hit = await firstVisible(
        rescueAttempts(frame, rootJs, target, `iframe ${i + 1}: `),
        Date.now() + RESCUE_SLICE_MS,
      );
      if (hit) return hit;
    }
    return null;
  }

  /**
   * Last stage: find the element on screen whose text looks most like the target.
   *
   * The fuzzy comparison happens on the host, where accents and case can be handled
   * once, properly, and where it is testable; the click still goes through Playwright
   * with its actionability checks, using the selector the scan computed for that node.
   *
   * The bar here is `isSameName`, not the looser one used for error messages: a button
   * whose text merely shares a word with the requested text is not the requested
   * button, and a click on the wrong control books the wrong thing.
   *
   * Name and value are scored separately rather than glued together. Glued, a field
   * labelled "Destino" holding "Barcelona" reads as "Destino Barcelona" and swallows
   * any request that mentions Barcelona, which is how a request to press
   * "Seleccionar Barcelona" ends up pressing an input field.
   */
  async #resolveBySimilarity(session: Session, target: string): Promise<Resolved | null> {
    const scan = await this.#scan(session, 200).catch(() => null);
    if (!scan?.elements.length) return null;
    const ranked = scan.elements
      .map((el) => ({
        el,
        score: Math.max(similarity(target, el.name), el.value ? similarity(target, el.value) : 0),
      }))
      .sort((x, y) => y.score - x.score);
    const best = ranked[0];
    if (!best) return null;
    const sameName =
      isSameName(target, best.el.name) ||
      (best.el.value ? isSameName(target, best.el.value) : false);
    if (!sameName) return null;
    return {
      locator: session.page.locator(best.el.selector).first(),
      how: `similar:"${best.el.name || best.el.value}"`,
      js: `page.locator(${JSON.stringify(best.el.selector)}).first()`,
      selector: best.el.selector,
    };
  }

  /** Locate without acting. Used by `fill`, which must not click to find its field. */
  async resolveTarget(
    scope: string,
    target: string,
    opts?: { timeoutMs?: number },
  ): Promise<TargetResult> {
    const session = await this.#session(scope);
    const started = Date.now();
    const found = await this.#resolveLocator(session, target, resolveBudget(opts?.timeoutMs));
    if (!found) return this.#missingTarget(session, target, started, 'encontrar');
    return {
      ok: true,
      target,
      selector: found.selector,
      locatorJs: found.js,
      how: found.how,
      clicked: false,
      waitedMs: Date.now() - started,
      candidates: [],
      visible: session.visible,
    };
  }

  /**
   * Click whatever the model named, by selector or by the text it read on screen.
   *
   * A failure here returns `ok: false` with the closest existing candidates instead of
   * throwing. That is deliberate: a thrown tool error ended a real turn with
   * `stopReason: error` and the user got nothing, while a returned message keeps the
   * conversation alive and gives the model something to act on.
   */
  async clickTarget(
    scope: string,
    target: string,
    opts?: { timeoutMs?: number },
  ): Promise<TargetResult> {
    const session = await this.#session(scope);
    const started = Date.now();
    const found = await this.#resolveLocator(session, target, resolveBudget(opts?.timeoutMs));
    if (!found) return this.#missingTarget(session, target, started, 'hacer clic en');
    const measure = clickChangeCheckOn();
    // null = no se pudieron contar: la medición sigue por huella y, sin otra
    // evidencia de pestañas nuevas, esa vía queda simplemente desconocida.
    const pagesBefore = measure ? countPages(session.page) : null;
    const before = measure ? await pagePrint(session.page) : null;
    const clicked = await found.locator
      .click({ timeout: CLICK_MS })
      .then(() => true)
      .catch(() => false);
    if (!clicked) return this.#missingTarget(session, target, started, 'hacer clic en');
    const measured =
      measure && before !== null
        ? await measureChange(session.page, before, pagesBefore)
        : undefined;
    // null = no se pudo medir: se reporta como undefined («no se sabe»), nunca como cambio.
    const pageChanged = measured === null ? undefined : measured;
    return {
      ok: true,
      target,
      selector: found.selector,
      locatorJs: found.js,
      how: found.how,
      clicked: true,
      waitedMs: Date.now() - started,
      candidates: [],
      visible: session.visible,
      ...(pageChanged === undefined ? {} : { pageChanged }),
    };
  }

  /**
   * Hover over the resolved target. Menus that open on mouseover (most desktop
   * navigation) never react to a click on the trigger: the click lands while the
   * submenu is still hidden and the item under it gets the event, or nothing does.
   */
  async hoverTarget(
    scope: string,
    target: string,
    opts?: { timeoutMs?: number },
  ): Promise<TargetResult> {
    const session = await this.#session(scope);
    const started = Date.now();
    const found = await this.#resolveLocator(session, target, resolveBudget(opts?.timeoutMs));
    if (!found) return this.#missingTarget(session, target, started, 'pasar el ratón por');
    const hovered = await found.locator
      .hover({ timeout: CLICK_MS })
      .then(() => true)
      .catch(() => false);
    if (!hovered) return this.#missingTarget(session, target, started, 'pasar el ratón por');
    return {
      ok: true,
      target,
      selector: found.selector,
      locatorJs: found.js,
      how: found.how,
      clicked: false,
      waitedMs: Date.now() - started,
      candidates: [],
      visible: session.visible,
    };
  }

  /**
   * Drag the resolved target onto another element (sortable lists, kanban cards,
   * sliders that do not react to keyboard). Real mouse moves, not a synthetic
   * dragstart: the sortable widgets that broke real tasks listen to pointer or
   * mouse events, and several intermediate moves are what make them re-sort.
   * A resolved gesture is not proof of a saved result. HTML5 widgets can paint
   * a preview in dragover and then reject drop. This method does not inspect
   * the app's commit or manufacture a drop event.
   */
  async dragTarget(
    scope: string,
    target: string,
    dest: string,
    opts?: { timeoutMs?: number },
  ): Promise<TargetResult> {
    const session = await this.#session(scope);
    const started = Date.now();
    const found = await this.#resolveLocator(session, target, resolveBudget(opts?.timeoutMs));
    if (!found) return this.#missingTarget(session, target, started, 'arrastrar');
    const foundDest = await this.#resolveLocator(session, dest, resolveBudget(opts?.timeoutMs));
    if (!foundDest) return this.#missingTarget(session, dest, started, 'soltar sobre');
    try {
      await found.locator.dragTo(foundDest.locator, {
        timeout: CLICK_MS,
        steps: 12,
      });
    } catch (err) {
      return {
        ok: false,
        target,
        selector: found.selector,
        locatorJs: found.js,
        how: found.how,
        clicked: false,
        waitedMs: Date.now() - started,
        candidates: [],
        visible: session.visible,
        error: `No he podido arrastrar «${target}» hasta «${dest}»: ${messageOf(err)}`,
      };
    }
    return {
      ok: true,
      target,
      selector: found.selector,
      locatorJs: found.js,
      how: found.how,
      clicked: false,
      waitedMs: Date.now() - started,
      candidates: [],
      visible: session.visible,
    };
  }

  /**
   * Press a key on the resolved target directly via Playwright without JS string interpolation.
   */
  async press(
    scope: string,
    target: string,
    key: string,
    opts?: { timeoutMs?: number },
  ): Promise<{
    ok: boolean;
    how: string;
    candidates?: string[];
    reason?: string;
    visible: boolean;
  }> {
    const session = await this.#session(scope);
    const started = Date.now();
    const found = await this.#resolveLocator(session, target, resolveBudget(opts?.timeoutMs));
    if (!found) {
      const missing = await this.#missingTarget(session, target, started, 'pulsar en');
      return {
        ok: false,
        how: missing.how,
        candidates: missing.candidates,
        reason: missing.error,
        visible: session.visible,
      };
    }
    try {
      await found.locator.press(key);
    } catch (err) {
      const candidates = await this.#scan(session, 60)
        .then((scan) => closestCandidates(target, scan.elements))
        .catch(() => [] as string[]);
      return {
        ok: false,
        how: found.how,
        candidates,
        reason: `No he podido pulsar "${key}" en "${target}": ${messageOf(err)}`,
        visible: session.visible,
      };
    }
    return {
      ok: true,
      how: found.how,
      visible: session.visible,
    };
  }

  /**
   * Descarga pulsando el elemento: el fichero va a la carpeta acotada de
   * Asistenta (`<perfiles>/descargas/<ámbito>/`), nunca a una ruta del
   * modelo, con el nombre saneado (sin ejecutables) y tope de tamaño. La
   * aprobación por acción la pone la Gate antes de llegar aquí.
   */
  async download(
    scope: string,
    target: string,
    opts?: { timeoutMs?: number },
  ): Promise<
    | { ok: true; name: string; path: string; size: number; host: string | null }
    | { ok: false; error: string; candidates: string[] }
  > {
    const session = await this.#session(scope);
    const started = Date.now();
    const found = await this.#resolveLocator(session, target, resolveBudget(opts?.timeoutMs));
    if (!found) {
      const missing = await this.#missingTarget(session, target, started, 'descargar con');
      return { ok: false, error: missing.error ?? 'no encontrado', candidates: missing.candidates };
    }
    const timeout = Math.min(120_000, Math.max(5_000, opts?.timeoutMs ?? 30_000));
    const downloadPromise = session.page.waitForEvent('download', { timeout });
    // Si el clic no descarga nada, la espera caduca: que no quede una
    // promesa rechazada sin dueño colgando del proceso.
    downloadPromise.catch(() => undefined);
    const clicked = await found.locator
      .click({ timeout: CLICK_MS })
      .then(() => true)
      .catch(() => false);
    if (!clicked) {
      const missing = await this.#missingTarget(session, target, started, 'descargar con');
      return { ok: false, error: missing.error ?? 'no encontrado', candidates: missing.candidates };
    }
    let download: Awaited<typeof downloadPromise>;
    try {
      download = await downloadPromise;
    } catch {
      return {
        ok: false,
        error:
          'El clic no produjo ninguna descarga. Mira la página con snapshot: puede que ' +
          'primero haya que elegir formato o confirmar algo.',
        candidates: [],
      };
    }
    const name = safeDownloadName(download.suggestedFilename());
    if (!name) {
      await download.cancel().catch(() => undefined);
      return {
        ok: false,
        error:
          `La página intentó descargar «${download.suggestedFilename()}», que parece un ` +
          'ejecutable o script: no lo guardo. Si es un programa que quieres, descárgalo tú.',
        candidates: [],
      };
    }
    const dir = join(this.#options.profilesDir, 'descargas', profileDirFor(scope, ''));
    mkdirSync(dir, { recursive: true });
    let dest = join(dir, name);
    for (let i = 2; existsSync(dest); i++) {
      const dot = name.lastIndexOf('.');
      dest = join(
        dir,
        dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`,
      );
    }
    const failure = await download.failure().catch(() => null);
    if (failure) return { ok: false, error: `La descarga falló: ${failure}`, candidates: [] };
    await download.saveAs(dest);
    const size = statSync(dest).size;
    if (size > DOWNLOAD_MAX_BYTES) {
      rmSync(dest, { force: true });
      return {
        ok: false,
        error: `La descarga pasaba del tope de ${DOWNLOAD_MAX_BYTES / (1024 * 1024)} MB: la he borrado sin guardarla.`,
        candidates: [],
      };
    }
    let host: string | null = null;
    try {
      host = new URL(download.url()).hostname;
    } catch {}
    log.info('browser download saved', { scope, name, size, host });
    return { ok: true, name, path: dest, size, host };
  }

  /**
   * Sube un fichero ya cercado y aprobado (la cerca y la foto anti-cambio
   * viven en `files.ts`/la herramienta) al input de fichero nombrado.
   */
  async upload(
    scope: string,
    target: string,
    filePath: string,
    opts?: { timeoutMs?: number },
  ): Promise<{ ok: boolean; error?: string; candidates: string[] }> {
    const session = await this.#session(scope);
    const started = Date.now();
    const found = await this.#resolveLocator(session, target, resolveBudget(opts?.timeoutMs));
    if (!found) {
      const missing = await this.#missingTarget(session, target, started, 'subir a');
      return { ok: false, error: missing.error, candidates: missing.candidates };
    }
    // Sites hide the real input[type=file] and style a label or button instead:
    // the model names what it sees, so redirect to the associated control before
    // giving up - but only when the association is UNIQUE (a label's own control,
    // or exactly one file input inside / referenced by the element). An arbitrary
    // first candidate could receive a private file meant for somewhere else.
    const fileHandle = await found.locator
      .evaluateHandle((el) => {
        if (el instanceof HTMLInputElement && el.type === 'file') return el;
        if (
          el instanceof HTMLLabelElement &&
          el.control instanceof HTMLInputElement &&
          el.control.type === 'file'
        ) {
          return el.control;
        }
        const inner = el.querySelectorAll?.('input[type=file]');
        if (inner && inner.length === 1) return inner[0];
        const id = el.getAttribute?.('for');
        const byId = id ? document.getElementById(id) : null;
        if (byId instanceof HTMLInputElement && byId.type === 'file') return byId;
        return null;
      })
      .catch(() => null);
    const fileInput = fileHandle ? fileHandle.asElement() : null;
    try {
      if (fileInput) await fileInput.setInputFiles(filePath, { timeout: CLICK_MS });
      else await found.locator.setInputFiles(filePath, { timeout: CLICK_MS });
    } catch (err) {
      return {
        ok: false,
        error:
          `No he podido poner el fichero en «${target}»: ${messageOf(err)}. ` +
          'Puede que ese elemento no sea un campo de fichero; mira la página con snapshot.',
        candidates: [],
      };
    }
    log.info('browser upload set', { scope, target });
    return { ok: true, candidates: [] };
  }

  /** La huella de la página, o null si no se puede leer (navegando, cerrada…). */
  /** The failure text: what was asked for, and what does exist. */ /** The failure text: what was asked for, and what does exist. */
  async #missingTarget(
    session: Session,
    target: string,
    started: number,
    verb: string,
  ): Promise<TargetResult> {
    let candidates: string[] = [];
    try {
      candidates = closestCandidates(target, (await this.#scan(session, 60)).elements);
    } catch {
      // A page that navigated mid-call cannot be scanned. The message still has to say
      // something useful, so it falls through to the "nothing to list" form below.
    }
    const what = candidates.length
      ? `Lo más parecido en la página ahora mismo: ${candidates.map((c) => `"${c}"`).join(', ')}.`
      : 'No hay elementos interactivos visibles en la página ahora mismo (puede haber cambiado o todavía estar cargando).';
    return {
      ok: false,
      target,
      selector: null,
      locatorJs: '',
      how: 'none',
      clicked: false,
      waitedMs: Date.now() - started,
      error: `No he podido ${verb} "${target}" con ningún selector ni texto. ${what} Vuelve a hacer action=snapshot: los selectores cambian al navegar.`,
      candidates,
      visible: session.visible,
    };
  }

  /** Read one explicitly selected, direct, same-origin iframe. No rescue or navigation. */
  async waitForInFrame(
    scope: string,
    frameSelector: string,
    target: { selector: string; text: string },
    timeoutMs = 3000,
  ): Promise<WaitResult> {
    const session = await this.#session(scope);
    const page = session.page;
    const started = performance.now();
    const until = started + waitBudget(timeoutMs);
    const label = (target.selector || target.text).trim();
    const left = () => until - performance.now();
    const unavailable = (why: string): WaitResult => ({
      ok: false,
      waitedFor: label,
      waitedMs: Math.round(performance.now() - started),
      reason: `No comprobado en el iframe «${frameSelector}»: ${why}.`,
      candidates: [],
      visible: session.visible,
    });
    if (!frameSelector || !label || (target.selector && target.text)) {
      return unavailable('hacen falta el selector CSS de un iframe y un solo objetivo');
    }
    // Keep the original element AND document in this execution context, not an
    // ID/URL we would re-resolve after a replacement. contentDocument uses the
    // browser's same-origin boundary; no CDP read, navigation or policy override.
    const pendingAnchor = page.evaluateHandle((selector) => {
      const matches = document.querySelectorAll(selector);
      const el = matches.length === 1 ? matches.item(0) : null;
      if (!(el instanceof HTMLIFrameElement) || !el.isConnected) return null;
      const rect = el.getBoundingClientRect();
      if (
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        rect.width <= 0 ||
        rect.height <= 0
      )
        return null;
      const doc = el.contentDocument;
      if (
        !doc ||
        !doc.location ||
        !/^https?:$/.test(doc.location.protocol) ||
        doc.location.origin !== location.origin
      )
        return null;
      return { owner: document, el, doc };
    }, frameSelector);
    const anchor = await withTimeout(
      pendingAnchor,
      Math.max(1, left()),
      'iframe inspection timed out',
    ).catch(() => null);
    if (!anchor) {
      void pendingAnchor.then((handle) => handle.dispose()).catch(() => {});
      return unavailable('no se pudo identificar un único marco visible del mismo origen');
    }
    try {
      while (left() > 0) {
        if (session.page !== page) return unavailable('cambió la pestaña activa');
        const state = await withTimeout(
          anchor.evaluate(
            async (original, { frameSelector, target, remainingMs, sliceMs }) => {
              if (!original) return 'invalid';
              const readUntil = performance.now() + remainingMs;
              const { el, doc } = original;
              const sameFrame = () => {
                const matches = document.querySelectorAll(frameSelector);
                return (
                  original.owner === document &&
                  el.isConnected &&
                  matches.length === 1 &&
                  matches.item(0) === el &&
                  el.contentDocument === doc &&
                  doc.location?.origin === location.origin
                );
              };
              if (!sameFrame()) return 'unknown';
              const visible = (node: Element): boolean => {
                const r = node.getBoundingClientRect();
                return (
                  r.width > 0 &&
                  r.height > 0 &&
                  node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
                );
              };
              if (!visible(el)) return 'unknown';
              // Unlike a bounding box or checkVisibility, this uses the browser's
              // rendered intersection through the viewport and clipping ancestors.
              const painted = (node: Element): Promise<IntersectionObserverEntry | null> =>
                new Promise((resolve) => {
                  const view = node.ownerDocument.defaultView;
                  const sampleMs = Math.min(sliceMs, readUntil - performance.now());
                  if (!view || sampleMs <= 0) return resolve(null);
                  const options: IntersectionObserverInit & {
                    trackVisibility: boolean;
                    delay: number;
                  } = { trackVisibility: true, delay: 100 };
                  const observer = new view.IntersectionObserver(([entry]) => {
                    observer.disconnect();
                    clearTimeout(timer);
                    resolve(
                      entry?.isIntersecting &&
                        'isVisible' in entry &&
                        entry.isVisible &&
                        entry.intersectionRect.width > 0 &&
                        entry.intersectionRect.height > 0
                        ? entry
                        : null,
                    );
                  }, options);
                  const timer = setTimeout(() => {
                    observer.disconnect();
                    resolve(null);
                  }, sampleMs);
                  observer.observe(node);
                });
              const geometry = (r: DOMRectReadOnly) => [r.x, r.y, r.width, r.height].join(',');
              const probe = async (node: Element) => {
                const frameBox = geometry(el.getBoundingClientRect());
                const nodeBox = geometry(node.getBoundingClientRect());
                const [frame, entry] = await Promise.all([painted(el), painted(node)]);
                if (!sameFrame() || !visible(el)) return 'unknown';
                if (
                  performance.now() >= readUntil ||
                  !frame ||
                  !entry ||
                  !node.isConnected ||
                  !visible(node) ||
                  frameBox !== geometry(frame.boundingClientRect) ||
                  frameBox !== geometry(el.getBoundingClientRect()) ||
                  nodeBox !== geometry(entry.boundingClientRect) ||
                  nodeBox !== geometry(node.getBoundingClientRect())
                )
                  return 'missing';
                return entry.intersectionRect;
              };
              if (target.selector) {
                const node = doc.querySelector(target.selector);
                if (!node || !visible(node)) return 'missing';
                const clipped = await probe(node);
                if (typeof clipped === 'string') return clipped;
                return doc.querySelector(target.selector) === node ? 'found' : 'missing';
              }
              const body = doc.body;
              if (!body) return 'missing';
              const normalize = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
              const expected = normalize(target.text);
              // A parent's visible sliver is not proof that its text is visible.
              // Conservatively require an unclipped single text run. Text split
              // across nodes can instead be checked by an explicit selector.
              const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
              const range = doc.createRange();
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (performance.now() >= readUntil) break;
                const text = node.textContent ?? '';
                if (!normalize(text).includes(expected)) continue;
                const parent = node.parentElement;
                if (!parent || !visible(parent)) continue;
                range.selectNodeContents(node);
                const rect = range.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) continue;
                const clipped = await probe(parent);
                if (clipped === 'unknown') return clipped;
                // A miss applies only to this copy in the same pinned document.
                if (
                  clipped === 'missing' ||
                  node.parentElement !== parent ||
                  node.textContent !== text ||
                  geometry(rect) !== geometry(range.getBoundingClientRect())
                )
                  continue;
                const { left, right, top, bottom } = clipped;
                if (
                  rect.left < left ||
                  rect.right > right ||
                  rect.top < top ||
                  rect.bottom > bottom
                )
                  continue;
                // The parent can itself clip its text while retaining a visible box.
                const hit = doc.elementFromPoint(
                  (rect.left + rect.right) / 2,
                  (rect.top + rect.bottom) / 2,
                );
                if (hit && (hit === parent || parent.contains(hit))) return 'found';
              }
              return 'missing';
            },
            { frameSelector, target, remainingMs: Math.max(0, left()), sliceMs: WAIT_SLICE_MS },
          ),
          Math.max(1, left()),
          'iframe read timed out',
        ).catch(() => 'unknown' as const);
        if (left() <= 0) break;
        if (state === 'invalid') {
          return unavailable('no se pudo identificar un único marco visible del mismo origen');
        }
        if (state === 'unknown' || session.page !== page) {
          return unavailable('el marco se ocultó, cambió o no se pudo volver a identificar');
        }
        if (state === 'found') {
          return {
            ok: true,
            waitedFor: label,
            waitedMs: Math.round(performance.now() - started),
            candidates: [],
            visible: session.visible,
          };
        }
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, Math.min(WAIT_SLICE_MS, left()))),
        );
      }
      return unavailable('no se confirmó el objetivo visible dentro del plazo');
    } finally {
      // Releasing the handle cannot delay the already classified result.
      void anchor.dispose().catch(() => {});
    }
  }

  /**
   * Wait until something exists and is visible.
   *
   * The Renfe failure was not a bad selector, it was a panel that had not been painted
   * yet: the field was clicked, the model looked immediately, and concluded there were
   * no suggestions. Polling the real state for a bounded time is the difference between
   * that and a working search, and it costs one tool call instead of five.
   *
   * A miss is not an error. The model is told how long it waited and what is on the
   * page instead, because "it never appeared" without that is an unusable answer.
   */
  async waitFor(
    scope: string,
    target: { selector?: string | null; text?: string | null },
    timeoutMs = 3000,
  ): Promise<WaitResult> {
    const session = await this.#session(scope);
    const started = Date.now();
    const wanted: Array<{ label: string; make: () => Locator }> = [];
    const selector = expandRef(target.selector?.trim() ?? '');
    const text = target.text?.trim() ?? '';
    if (selector) {
      wanted.push({ label: selector, make: () => session.page.locator(selector).first() });
    }
    if (text) {
      wanted.push({ label: text, make: () => session.page.getByText(text).first() });
    }
    if (!wanted.length) {
      return {
        ok: false,
        waitedFor: '',
        waitedMs: 0,
        reason: 'la acción wait necesita with= (un selector o un texto que esperar)',
        candidates: [],
        visible: session.visible,
      };
    }

    const budget = waitBudget(timeoutMs);
    for (const want of wanted) {
      const deadline = Math.min(started + budget, Date.now() + budget);
      while (Date.now() < deadline) {
        const slice = Math.min(WAIT_SLICE_MS, deadline - Date.now());
        let locator: Locator;
        try {
          locator = want.make();
        } catch (err) {
          return {
            ok: false,
            waitedFor: want.label,
            waitedMs: Date.now() - started,
            reason: `"${want.label}" no es un selector válido: ${messageOf(err)}`,
            candidates: [],
            visible: session.visible,
          };
        }
        const visible = await locator
          .waitFor({ state: 'visible', timeout: Math.max(1, slice) })
          .then(() => true)
          .catch(() => false);
        if (visible) {
          return {
            ok: true,
            waitedFor: want.label,
            waitedMs: Date.now() - started,
            candidates: [],
            visible: session.visible,
          };
        }
      }
    }

    const label = wanted.map((w) => w.label).join(' o ');
    const elements = await this.#scan(session, 60).then(
      (scan) => scan.elements,
      () => [] as PageElement[],
    );
    const candidates = closestCandidates(text || selector, elements);
    const now = elements.slice(0, 6).map((el) => el.name);
    return {
      ok: false,
      waitedFor: label,
      waitedMs: Date.now() - started,
      reason:
        `"${label}" no ha aparecido ni estaba visible en ${Date.now() - started}ms. ` +
        (candidates.length
          ? `Lo más parecido: ${candidates.map((c) => `"${c}"`).join(', ')}. `
          : '') +
        'Elementos visibles ahora mismo: ' +
        (now.length ? now.map((n) => `"${n}"`).join(', ') : '(ninguno)') +
        '.',
      candidates,
      visible: session.visible,
    };
  }

  /**
   * Drive one autocomplete from empty field to chosen value: focus, wait for the panel,
   * read the panel again, press the one that matches.
   *
   * This is the single most common way a real page beats an agent, and every step of it
   * used to be a separate tool call with its own failure mode. Four calls for one
   * dropdown is four chances to conclude "there is nothing there" from a panel that had
   * not rendered yet.
   *
   * Two properties make it safe to call blind:
   *
   * - Idempotent. A field that already holds the value is left alone and reported as
   *   already done, so a retry after an interruption costs nothing.
   * - Honest about failure. When nothing matches, the options that did appear come back
   *   in the message, because a retry is only possible if the model knows what to pick
   *   from.
   */
  async pick(
    scope: string,
    opts: { label: string; from: string; timeoutMs?: number },
  ): Promise<PickResult> {
    const session = await this.#session(scope);
    const started = Date.now();
    const label = opts.label.trim();
    const fail = (reason: string, options: string[] = [], value = ''): PickResult => ({
      ok: false,
      label,
      field: opts.from,
      alreadySet: false,
      value,
      chosen: null,
      options,
      waitedMs: Date.now() - started,
      reason,
      visible: session.visible,
    });
    if (!label) return fail('la acción pick necesita la etiqueta a elegir en with=');

    const found = await this.#resolveLocator(session, opts.from, resolveBudget(6000));
    if (!found) {
      const scan = await this.#scan(session, 60).catch(() => null);
      const candidates = scan ? closestCandidates(opts.from, scan.elements) : [];
      return fail(
        `No encuentro el campo "${opts.from}" para escribir "${label}". ` +
          (candidates.length
            ? `Lo más parecido en la página: ${candidates.map((c) => `"${c}"`).join(', ')}.`
            : 'Haz action=snapshot para ver los campos disponibles.'),
        [],
      );
    }
    const field = found.locator;

    // Already there? Say so and do nothing: retyping a chosen station can reopen the
    // panel and change the value the user actually picked.
    const current = await this.#readValue(field);
    if (normalizeText(current) === normalizeText(label)) {
      return {
        ok: true,
        label,
        field: opts.from,
        alreadySet: true,
        value: current,
        chosen: null,
        options: [],
        waitedMs: Date.now() - started,
        visible: session.visible,
      };
    }

    await field.click({ timeout: CLICK_MS }).catch(() => {});
    await field.fill('').catch(() => {});
    // Typed key by key rather than pasted: the panels that matter listen to
    // keystrokes, and `fill` fires a single input event that many of them ignore.
    await field.pressSequentially(label, { delay: 30 }).catch(async () => {
      await field.fill(label);
    });

    const panel = await this.#waitForOptions(session, waitBudget(opts?.timeoutMs ?? 3000));
    const texts = panel.options.map((o) => o.text);
    if (!texts.length) {
      return fail(
        `He escrito "${label}" en ${opts.from} pero no ha aparecido ninguna sugerencia. ` +
          'Puede que el campo no tenga autocompletado, o que las sugerencias ya se hayan ' +
          'cerrado. Mira el snapshot para ver como se llama el campo.',
        [],
        await this.#readValue(field),
      );
    }

    const at = rankSuggestion(texts, label);
    if (at < 0) {
      const listed = texts.map((t) => `"${t}"`).join(', ');
      return fail(
        `Ninguna de las sugerencias que aparecen contiene "${label}". ` +
          `Las que si hay: [${listed}]. Elige una de esas, o continua con lo que haya marcado.`,
        texts,
        await this.#readValue(field),
      );
    }

    const chosen = panel.options[at];
    await session.page
      .locator(panel.selector)
      .nth(chosen?.index ?? 0)
      .click({ timeout: CLICK_MS });
    const value = await this.#waitForValue(session, field, label);
    if (normalizeText(value) !== normalizeText(label)) {
      return fail(
        `He pulsado la sugerencia "${chosen?.text ?? ''}" pero el campo ${opts.from} se ha quedado con "${value}" en lugar de "${label}".`,
        texts,
        value,
      );
    }
    return {
      ok: true,
      label,
      field: opts.from,
      alreadySet: false,
      value,
      chosen: chosen?.text ?? label,
      options: texts,
      waitedMs: Date.now() - started,
      visible: session.visible,
    };
  }

  /** Current text of a field, whether it is an input or a div pretending to be one. */
  async #readValue(field: Locator): Promise<string> {
    const value = await field
      .first()
      .inputValue({ timeout: 800 })
      .catch(() => null);
    if (typeof value === 'string') return value;
    const text = await field
      .first()
      .textContent({ timeout: 800 })
      .catch(() => '');
    return (text ?? '').replace(/\s+/g, ' ').trim();
  }

  /**
   * Poll for an open suggestion panel and read what is in it.
   *
   * The selector that produced the panel comes back with it, so the click that follows
   * addresses exactly the node that was read instead of a second guess. Nesting is
   * flattened: on sites that name the wrapper after the option, one match yields both
   * "Madrid" and "Madrid Madrid-Chamartín", and the second of those can win a substring
   * match against "Barcelona" on a different panel. Supersets are dropped.
   */
  async #waitForOptions(
    session: Session,
    timeoutMs: number,
  ): Promise<{ selector: string; options: PickOption[] }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const selector of OPTION_SELECTORS) {
        const locator = session.page.locator(selector);
        const count = await locator.count().catch(() => 0);
        if (!count) continue;
        const found: PickOption[] = [];
        for (let i = 0; i < count; i++) {
          const text = (
            await locator
              .nth(i)
              .innerText({ timeout: 500 })
              .catch(() => '')
          )
            .replace(/\s+/g, ' ')
            .trim();
          if (text) found.push({ index: i, text });
        }
        const options = pruneOptions(found);
        if (options.length) return { selector, options };
      }
      await session.page.waitForTimeout(WAIT_SLICE_MS).catch(() => {});
    }
    return { selector: OPTION_SELECTORS[0] ?? '[role=option]', options: [] };
  }

  /** Give the widget a moment to write the chosen value into its own field. */
  async #waitForValue(session: Session, field: Locator, want: string): Promise<string> {
    const deadline = Date.now() + VALUE_WAIT_MS;
    let value = await this.#readValue(field);
    while (normalizeText(value) !== normalizeText(want) && Date.now() < deadline) {
      await session.page.waitForTimeout(100).catch(() => {});
      value = await this.#readValue(field);
    }
    return value;
  }

  /**
   * Screenshot of the page. PNG at the viewport size keeps the token cost sane.
   * `mobile` captures at phone width and puts the viewport back afterwards.
   */
  async screenshot(
    scope: string,
    fullPage = false,
    opts: { mobile?: boolean } = {},
  ): Promise<{ mimeType: string; data: string; mobile?: boolean }> {
    const session = await this.#session(scope);
    const shot = await screenshotPage(session.page, fullPage, opts.mobile === true);
    return { mimeType: 'image/png', data: shot.buf.toString('base64'), mobile: shot.mobile };
  }

  /**
   * Run agent-written JavaScript with `page` and `state` in scope.
   *
   * The sandbox is a per-chat vm context and `state` is a plain object living in it,
   * so `state.x = 1` in one call is still there in the next. That is the whole
   * persistence mechanism, and it is explicit on purpose: the code runs inside an
   * async IIFE so `await` and `return` work, and a `var` inside a function is
   * invisible to the caller. An earlier version promised that "variables persist
   * between calls", which was simply false — the IIFE scope swallowed them — so the
   * contract now names `state` instead of implying magic.
   *
   * The timeout abandons the promise rather than killing it, because Playwright
   * operations are not cancellable from outside. A hung call therefore leaves a
   * pending operation behind, which is exactly why the serialiser matters: one leaked
   * call must not end up queued in front of every later one.
   */
  /** Type into an autocomplete field, pick a suggestion by text and verify the value. */
  async autocomplete(
    scope: string,
    selector: string,
    text: string,
    option?: string,
  ): Promise<ChooseResult> {
    const session = await this.#session(scope);
    return chooseSuggestion(session.page, selector, text, option);
  }

  async execJs(scope: string, code: string, opts?: { visible?: boolean }): Promise<ExecJsResult> {
    const session = await this.#session(scope, { visible: opts?.visible });
    const script = new vm.Script(`(async () => {\n${code}\n})()`);

    const run = async (): Promise<ExecJsResult> => {
      session.console.length = 0;
      const context = session.sandbox as Record<string, unknown>;
      context.page = session.page;
      // Created once per session and never replaced, so a locator handle or a parsed
      // result stashed by the model survives to the next call. It is built INSIDE the
      // sandbox realm on purpose: a host-created plain object leaks the host Function
      // constructor through state.constructor.constructor, which is a well known way
      // out of a node:vm sandbox. Creating it here closes that route - the sandbox has
      // code generation disabled, so the sandbox Function cannot build code either.
      //
      // Honest limitation: page is still a live host object and Playwright returns host
      // objects from every call, so an escape through
      // page.getByRole(...).constructor.constructor is NOT closed here. Closing it
      // needs a child process with a mediated protocol. Until that lands, the system
      // prompt forbids touching .constructor and every browser call is logged.
      context.state ??= this.#newSandboxState(context);
      context.console = {
        log: (...args: unknown[]) => {
          if (session.console.length < 50) {
            session.console.push(
              args
                .map((a) => String(a))
                .join(' ')
                .slice(0, 500),
            );
          }
        },
      };

      const before = session.page.url();
      let timedOut = false;
      try {
        const promise = script.runInContext(context, {
          // Bounds synchronous code only; an infinite `while` dies here.
          timeout: this.#options.timeoutMs,
        }) as unknown;
        let timer: NodeJS.Timeout | undefined;
        const guard = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error(`el codigo del navegador paso de ${this.#options.timeoutMs}ms`));
          }, this.#options.timeoutMs);
        });
        let value: unknown;
        try {
          value = await Promise.race([Promise.resolve(promise), guard]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        // A click that navigated is reported explicitly. Without this the model keeps
        // reading the previous page's elements after the browser has moved, which is
        // how "I clicked and nothing happened, so I clicked again" happens.
        const after = session.page.url();
        return {
          text: formatValue(value),
          console: [...session.console],
          timedOut,
          url: after === before ? undefined : after,
        };
      } catch (err) {
        // A thrown error inside the sandbox is information the model needs verbatim
        // (a Playwright timeout names the selector that failed), so it is returned as
        // the tool result rather than swallowed into a generic failure.
        return {
          text: `error: ${err instanceof Error ? err.message : String(err)}`,
          console: [...session.console],
          timedOut,
        };
      }
    };

    // Serialised: two scripts sharing one JS context cannot run concurrently.
    const next = session.tail.then(run, run);
    session.tail = next.catch(() => {});
    return next;
  }

  /** Wait until any in-flight browser launch for `scope` finishes. */
  async #awaitOpening(scope: string): Promise<void> {
    for (;;) {
      const pending = this.#opening.get(scope);
      if (!pending) break;
      await pending.catch(() => undefined);
    }
  }

  /** List all open (non-closed) tabs in the session's browser context. */
  async listTabs(scope: string): Promise<TabInfo[]> {
    await this.#awaitOpening(scope);
    if (!this.#sessions.has(scope)) return [];
    const session = await this.#session(scope);
    const pages = session.context.pages().filter((p) => !p.isClosed());
    return Promise.all(
      pages.map(async (p, index) => {
        let url = '';
        try {
          url = p.url();
        } catch {
          url = '';
        }
        return {
          index,
          url,
          title: await p.title().catch(() => ''),
          active: p === session.page,
        };
      }),
    );
  }

  /** Open a new browser tab (capped at MAX_OPEN_TABS), make it active, and optionally navigate. */
  async newTab(scope: string, url?: string): Promise<TabInfo> {
    const host = url !== undefined ? await this.#validatePublicUrl(url) : undefined;
    const session = await this.#session(scope);
    const openPages = session.context.pages().filter((p) => !p.isClosed());
    if (openPages.length >= MAX_OPEN_TABS) {
      throw new Error(
        `Máximo de ${MAX_OPEN_TABS} pestañas abiertas alcanzado. Cierra una antes de abrir otra.`,
      );
    }
    let once = false;
    if (host !== undefined && url !== undefined) {
      const allowed = await this.#allowHost(
        scope,
        session,
        host,
        url,
        `Abrir ${host} en el navegador.`,
      );
      if (!allowed) throw new Error(`el usuario no autorizo el dominio ${host}`);
      once = allowed === 'once';
    }
    const prevPage = session.page;
    const page = await session.context.newPage();
    session.managedPages.add(page);
    this.#attachPageListeners(scope, session, page);
    if (typeof page.addInitScript === 'function' && typeof page.addScriptTag === 'function') {
      await installPageScan(page).catch(() => undefined);
    }
    session.page = page;
    if (url !== undefined && host !== undefined) {
      try {
        await this.#navigateSessionPage(scope, session, url, host, once);
      } catch (err) {
        if (this.#sessions.get(scope) === session) {
          if (!page.isClosed()) await page.close().catch(() => undefined);
          if (!prevPage.isClosed()) session.page = prevPage;
        }
        throw err;
      }
    }
    const pages = session.context.pages().filter((p) => !p.isClosed());
    const idx = pages.indexOf(page);
    return {
      index: idx >= 0 ? idx : Math.max(0, pages.length - 1),
      url: page.url(),
      title: await page.title().catch(() => ''),
      active: session.page === page,
    };
  }

  /** Switch the active session page to the open tab at `index` and bring it to front. */
  async switchTab(scope: string, index: number): Promise<TabInfo> {
    await this.#awaitOpening(scope);
    if (!this.#sessions.has(scope)) {
      throw new Error('No hay ningún navegador abierto en esta sesión.');
    }
    const session = await this.#session(scope);
    const pages = session.context.pages().filter((p) => !p.isClosed());
    if (!Number.isInteger(index) || index < 0 || index >= pages.length) {
      throw new Error(
        `Índice de pestaña fuera de rango (${index}); abiertas: ${pages.length} (0-${Math.max(0, pages.length - 1)}).`,
      );
    }
    const target = pages[index];
    if (!target) {
      throw new Error(`No existe la pestaña en el índice ${index}.`);
    }
    session.managedPages.add(target);
    this.#attachPageListeners(scope, session, target);
    session.page = target;
    if (typeof target.bringToFront === 'function') {
      await target.bringToFront();
    }
    return {
      index,
      url: target.url(),
      title: await target.title().catch(() => ''),
      active: true,
    };
  }

  /** Close the tab at `index` (or active tab), switching to a remaining page or evicting session. */
  async closeTab(scope: string, index?: number): Promise<{ closed: number; remaining: number }> {
    await this.#awaitOpening(scope);
    const session = this.#sessions.get(scope);
    if (!session) {
      throw new Error('No hay ningún navegador abierto en esta sesión.');
    }
    this.#lastUse.set(scope, Date.now());
    const pages = session.context.pages().filter((p) => !p.isClosed());
    if (pages.length === 0) {
      await this.close(scope);
      throw new Error('No hay pestañas abiertas para cerrar.');
    }
    let targetIndex: number;
    if (index === undefined) {
      const activeIdx = pages.indexOf(session.page);
      targetIndex = activeIdx >= 0 ? activeIdx : 0;
    } else {
      if (!Number.isInteger(index) || index < 0 || index >= pages.length) {
        throw new Error(
          `Índice de pestaña fuera de rango (${index}); abiertas: ${pages.length} (0-${Math.max(0, pages.length - 1)}).`,
        );
      }
      targetIndex = index;
    }
    const target = pages[targetIndex];
    if (!target) {
      throw new Error(`No existe la pestaña en el índice ${targetIndex}.`);
    }
    await target.close().catch(() => undefined);
    const remaining = session.context.pages().filter((p) => p !== target && !p.isClosed());
    if (remaining.length === 0) {
      if (this.#sessions.get(scope) === session) {
        await this.close(scope);
      }
      return { closed: targetIndex, remaining: 0 };
    }
    if (session.page === target || session.page.isClosed()) {
      const next = remaining.at(-1);
      if (next) {
        session.managedPages.add(next);
        this.#attachPageListeners(scope, session, next);
        session.page = next;
      }
    }
    return { closed: targetIndex, remaining: remaining.length };
  }

  /** Scroll the active page or a scrollable/target element. */
  async scroll(scope: string, opts: ScrollOptions = {}): Promise<ScrollResult> {
    const session = await this.#session(scope);
    const direction: ScrollDirection = opts.direction ?? 'down';
    const amount =
      opts.amount !== undefined && Number.isFinite(opts.amount) && opts.amount > 0
        ? Math.round(opts.amount)
        : 600;
    const rawSelector = opts.selector?.trim();
    if (rawSelector) {
      return this.#scrollSelector(session, rawSelector, opts.direction, amount);
    }
    const metrics = await session.page.evaluate(
      ({ dir, px }) => {
        const doc = document.scrollingElement || document.documentElement || document.body;
        const maxY = doc ? Math.max(0, doc.scrollHeight - window.innerHeight) : 0;
        if (dir === 'down') window.scrollBy({ top: px, behavior: 'instant' });
        else if (dir === 'up') window.scrollBy({ top: -px, behavior: 'instant' });
        else if (dir === 'right') window.scrollBy({ left: px, behavior: 'instant' });
        else if (dir === 'left') window.scrollBy({ left: -px, behavior: 'instant' });
        else if (dir === 'top') {
          window.scrollTo({ left: window.scrollX, top: 0, behavior: 'instant' });
        } else if (dir === 'bottom') {
          window.scrollTo({ left: window.scrollX, top: maxY, behavior: 'instant' });
        }
        return {
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          maxScrollY: Math.round(maxY),
        };
      },
      { dir: direction, px: amount },
    );
    return { ...metrics, visible: session.visible };
  }

  async #scrollSelector(
    session: Session,
    rawSelector: string,
    direction: ScrollDirection | undefined,
    amount: number,
  ): Promise<ScrollResult> {
    const target = expandRef(rawSelector);
    if (direction !== undefined) {
      // Check exact CSS cardinality and act in the same document task. A separate
      // count followed by a locator could select another panel after a rerender.
      const containerResult = await session.page
        .evaluate(
          ({ css, dir, px }) => {
            let matches: NodeListOf<Element>;
            try {
              matches = document.querySelectorAll(css);
            } catch {
              return 'invalid' as const;
            }
            if (matches.length === 0) return 'missing' as const;
            if (matches.length !== 1) return 'ambiguous' as const;
            const el = matches.item(0);
            if (
              el === document.documentElement ||
              el === document.body ||
              el === document.scrollingElement
            ) {
              return 'viewport' as const;
            }
            const style = getComputedStyle(el);
            const horizontal = dir === 'left' || dir === 'right';
            const overflow = horizontal ? style.overflowX : style.overflowY;
            const maxX = () => Math.max(0, el.scrollWidth - el.clientWidth);
            const maxY = () => Math.max(0, el.scrollHeight - el.clientHeight);
            const metrics = (targetScroll: ScrollResult['targetScroll']) => ({
              targetScroll,
              scrollX: Math.round(el.scrollLeft),
              scrollY: Math.round(el.scrollTop),
              maxScrollX: Math.round(maxX()),
              maxScrollY: Math.round(maxY()),
            });
            if (
              !el.getClientRects().length ||
              style.visibility === 'hidden' ||
              style.visibility === 'collapse' ||
              !/^(auto|scroll|overlay)$/.test(overflow) ||
              (horizontal ? maxX() : maxY()) <= 0
            ) {
              return metrics('not_scrollable');
            }
            const before = horizontal ? el.scrollLeft : el.scrollTop;
            if (dir === 'down') el.scrollBy({ top: px, behavior: 'instant' });
            else if (dir === 'up') el.scrollBy({ top: -px, behavior: 'instant' });
            else if (dir === 'right') el.scrollBy({ left: px, behavior: 'instant' });
            else if (dir === 'left') el.scrollBy({ left: -px, behavior: 'instant' });
            else if (dir === 'top') el.scrollTo({ top: 0, behavior: 'instant' });
            else if (dir === 'bottom') el.scrollTo({ top: maxY(), behavior: 'instant' });
            const delta = (horizontal ? el.scrollLeft : el.scrollTop) - before;
            const sign = dir === 'left' || dir === 'up' || dir === 'top' ? -1 : 1;
            return metrics(delta === 0 ? 'unchanged' : delta * sign > 0 ? 'moved' : 'opposite');
          },
          { css: target, dir: direction, px: amount },
        )
        .catch(() => {
          throw new Error(`No se pudo comprobar el desplazamiento de «${rawSelector}».`);
        });
      if (typeof containerResult === 'string') {
        const reasons = {
          invalid: 'no es CSS válido',
          missing: 'no coincide literalmente con ningún elemento del documento principal',
          ambiguous: 'coincide con varios elementos del documento principal',
          viewport: 'es la página, no un panel; quita selector para desplazar la página',
        };
        throw new Error(`No se desplazó nada: «${rawSelector}» ${reasons[containerResult]}.`);
      }
      return { ...containerResult, visible: session.visible };
    }
    // Bringing a target into view is a separate gesture, requested without a direction.
    const found = await this.#resolveLocator(session, target, resolveBudget(undefined));
    if (!found) {
      throw new Error(`No se encontró el elemento "${rawSelector}" para hacer scroll.`);
    }
    await found.locator.scrollIntoViewIfNeeded();
    const metrics = await session.page.evaluate(() => {
      const doc = document.scrollingElement || document.documentElement || document.body;
      const maxY = doc ? Math.max(0, doc.scrollHeight - window.innerHeight) : 0;
      return {
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
        maxScrollY: Math.round(maxY),
      };
    });
    return { ...metrics, visible: session.visible };
  }

  /** Go back. Returns where the browser ended up, which may be nowhere. */
  async back(scope: string): Promise<{ url: string; title: string }> {
    const session = await this.#session(scope);
    await session.page.goBack({ timeout: this.#options.timeoutMs }).catch(() => null);
    return { url: session.page.url(), title: await session.page.title() };
  }

  /**
   * Close one browser. The profile stays on disk on purpose: that is where the logged
   * in session lives, and throwing it away on every close would mean logging in again
   * for every task.
   */
  /** URL de la página en la que está ahora la sesión, o undefined si no hay ninguna. */
  currentUrl(scope: string): string | undefined {
    try {
      return this.#sessions.get(scope)?.page.url() || undefined;
    } catch {
      return undefined;
    }
  }

  async close(scope: string, strict = false): Promise<void> {
    const session = this.#sessions.get(scope);
    if (!session) return;
    this.#sessions.delete(scope);
    liveSites.delete(session.sites);
    this.#lastUse.delete(scope);
    // The poll holds a reference to the session and would keep evaluating against a
    // closed context, throwing on every tick for as long as the daemon runs.
    if (session.adSkip.timer) {
      clearTimeout(session.adSkip.timer);
      session.adSkip.timer = null;
    }
    for (const [dir, holder] of sharedProfileHolders) {
      if (holder.service === this && holder.scope === scope) sharedProfileHolders.delete(dir);
    }
    await (session.release ? session.release() : session.context.close()).catch((err: unknown) => {
      log.warn('browser close failed', { err });
      if (strict) throw new Error('No se pudo confirmar el cierre del navegador.', { cause: err });
    });
    log.info('browser closed', { scope });
  }

  /** Close everything, so no Chromium outlives the daemon and holds its profile lock. */
  #startGuardProxy(): Promise<GuardProxy> {
    this.#guardProxy ??= startGuardProxy({ resolve: this.#options.guardProxyResolve });
    return this.#guardProxy;
  }

  async closeAll(strict = false): Promise<void> {
    try {
      await Promise.all([...this.#sessions.keys()].map((scope) => this.close(scope, strict)));
    } finally {
      // El proxy se cierra aunque falle el cierre estricto de una sesion.
      if (this.#guardProxy) {
        const proxy = this.#guardProxy;
        this.#guardProxy = null;
        await (await proxy.catch(() => null))?.close().catch(() => undefined);
      }
      if (this.#reaper) clearInterval(this.#reaper);
      this.#reaper = null;
    }
  }

  /** Domains approved for a chat, for the turn summary and for tests. */
  grantedDomains(scope: string): string[] {
    return this.listDomainGrants(scope).map((g) => g.host);
  }
}

/**
 * Render whatever the script returned.
 *
 * Objects are summarised rather than dumped: a raw Playwright handle serialises to a
 * page of internal fields the model cannot use, while the useful part (a list of
 * texts, a count, a URL) fits on one line. Depth is capped so a self-referential page
 * object cannot blow up the context.
 */
export function formatValue(value: unknown, depth = 0): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string') return value.length > 8000 ? `${value.slice(0, 8000)}...` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'function') return '[function]';
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.slice(0, 40).map((v) => formatValue(v, depth + 1));
    const more = value.length > 40 ? `, ...+${value.length - 40} mas` : '';
    return `[${items.join(', ')}${more}]`;
  }
  if (typeof value === 'object') {
    if (depth > 2) return '{...}';
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 40);
    const body = entries.map(([k, v]) => `${k}: ${formatValue(v, depth + 1)}`).join(', ');
    return `{${body}}`;
  }
  return String(value);
}

const fold = (v: string): string => foldAccents(v).replace(/\s+/g, ' ');

/** Case/accent/whitespace insensitive "contains". Empty `needle` is never a match. */
export function textIncludes(haystack: string, needle: string): boolean {
  const n = fold(needle).trim();
  return n.length > 0 && fold(haystack).includes(n);
}

/** Tamaño de un móvil normal (iPhone 12–15) para ver cómo queda una página en el teléfono. */
export const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

interface ShotPage {
  viewportSize(): { width: number; height: number } | null;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  screenshot(opts: { type: 'png'; fullPage: boolean; scale: 'css' }): Promise<Buffer>;
}

/**
 * Captura con `mobile`: ancho de móvil y vuelta al tamaño de antes, también si falla.
 * Sin tamaño fijo (ventana visible) no se toca: devuelve `mobile: false` y la captura normal.
 */
export async function screenshotPage(
  page: ShotPage,
  fullPage: boolean,
  mobile: boolean,
): Promise<{ buf: Buffer; mobile: boolean }> {
  const before = mobile ? page.viewportSize() : null;
  if (!before) {
    return { buf: await page.screenshot({ type: 'png', fullPage, scale: 'css' }), mobile: false };
  }
  await page.setViewportSize({ ...MOBILE_VIEWPORT });
  try {
    return { buf: await page.screenshot({ type: 'png', fullPage, scale: 'css' }), mobile: true };
  } finally {
    await page.setViewportSize(before).catch(() => undefined);
  }
}
