/**
 * Sesiones web del panel: el token maestro (PA_WEB_TOKEN) ya no vive en el
 * navegador. Se presenta una vez en el intercambio (`POST /api/sesion`, o la
 * firma de Telegram en `POST /api/miniapp`) y el servidor entrega una cookie
 * de sesión opaca:
 *
 *   pa_sesion=<32 bytes aleatorios>; HttpOnly; SameSite=Strict; Path=/;
 *   Max-Age=30 días; Secure (https, o loopback, que los navegadores tratan
 *   como contexto seguro)
 *
 * En el servidor solo se guarda el SHA-256 de cada sesión con su caducidad
 * (en memoria: reiniciar el daemon cierra las sesiones y hay que canjear el
 * token otra vez, que es justo lo que se quiere si el PC se reinicia).
 * HttpOnly = el JavaScript de la página no puede leerla (un XSS no se la
 * lleva); SameSite=Strict + la cabecera propia `X-Asistenta-Panel` en las
 * mutaciones = otra web no puede usarla para mandar órdenes (CSRF).
 * Excepción documentada: la Mini App enmarcada por Telegram Web
 * (web.telegram.org) es cross-site y Strict no viajaría en el iframe; ahí el
 * canje pide SameSite=None; Secure y la defensa CSRF pasa a ser solo la
 * cabecera propia, que un formulario cross-site no puede poner.
 *
 * El Bearer sigue valiendo para lo que no es navegador (atajos del iPhone,
 * scripts): es una credencial presentada a propósito, no guardada por una
 * página. Lo que desaparece es el token maestro en URL (`?token=`) y en
 * localStorage.
 *
 * Rate-limit anti fuerza bruta: dos cubos por IP, uno para el intercambio
 * (sesion/miniapp) y otro para Bearer/gateway rechazados, para que un atajo
 * con el token viejo no bloquee la entrada del dueño por cookie y viceversa.
 * 10 fallos en 5 minutos → 429 con Retry-After hasta que la ventana pasa.
 * Los intentos ya bloqueados no alargan la ventana.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const COOKIE_SESION = 'pa_sesion';
export const SESION_MAX_AGE_S = 30 * 24 * 3600;
export const LIMITE_FALLOS = 10;
export const LIMITE_VENTANA_MS = 5 * 60_000;
/** Cabecera propia anti-CSRF: obligatoria en mutaciones autenticadas por cookie. */
export const CABECERA_PANEL = 'x-asistenta-panel';

function hashSesion(valor: string): string {
  return createHash('sha256').update(valor, 'utf8').digest('hex');
}

/** Lee una cookie de la cabecera Cookie sin decodificar de más. */
export function leerCookie(cabecera: string | undefined, nombre: string): string | null {
  if (!cabecera) return null;
  for (const parte of cabecera.split(';')) {
    const i = parte.indexOf('=');
    if (i === -1) continue;
    if (parte.slice(0, i).trim() !== nombre) continue;
    const valor = parte.slice(i + 1).trim();
    return valor === '' ? null : valor;
  }
  return null;
}

export class SesionesWeb {
  readonly #porHash = new Map<string, number>(); // hash -> caduca en (ms)
  readonly #maxAgeMs: number;

  constructor(maxAgeS: number = SESION_MAX_AGE_S) {
    this.#maxAgeMs = maxAgeS * 1000;
  }

  /** Crea una sesión y devuelve el valor que viaja en la cookie (solo ahí). */
  crear(now: number = Date.now()): string {
    this.#podar(now);
    const valor = randomBytes(32).toString('base64url');
    this.#porHash.set(hashSesion(valor), now + this.#maxAgeMs);
    return valor;
  }

  /**
   * ¿La cookie de esta petición es una sesión viva? Renueva la caducidad si
   * va por la mitad (sesión deslizante: quien usa el panel a diario no se
   * queda fuera a los 30 días; quien no entra, caduca).
   */
  valida(cabeceraCookie: string | undefined, now: number = Date.now()): boolean {
    const valor = leerCookie(cabeceraCookie, COOKIE_SESION);
    if (!valor) return false;
    const clave = hashSesion(valor);
    const caduca = this.#porHash.get(clave);
    if (caduca === undefined) return false;
    if (caduca <= now) {
      this.#porHash.delete(clave);
      return false;
    }
    if (caduca - now < this.#maxAgeMs / 2) this.#porHash.set(clave, now + this.#maxAgeMs);
    return true;
  }

  /** Cierra la sesión de esta cookie (logout). Devuelve si había una. */
  revocar(cabeceraCookie: string | undefined): boolean {
    const valor = leerCookie(cabeceraCookie, COOKIE_SESION);
    if (!valor) return false;
    return this.#porHash.delete(hashSesion(valor));
  }

  /** Cuántas sesiones vivas hay (para estado/tests; nunca sus valores). */
  get activas(): number {
    return this.#porHash.size;
  }

  #podar(now: number): void {
    for (const [clave, caduca] of this.#porHash) {
      if (caduca <= now) this.#porHash.delete(clave);
    }
  }
}

export interface OpcionesCookie {
  /** Secure: https o loopback. Sin él, un http de red local seguiría entrando. */
  secure: boolean;
  /** Solo Mini App enmarcada cross-site (Telegram Web): None en vez de Strict. */
  crossSite?: boolean;
}

/** Valor de Set-Cookie para una sesión recién creada. */
export function cookieSesion(valor: string, opts: OpcionesCookie): string {
  const partes = [
    `${COOKIE_SESION}=${valor}`,
    'HttpOnly',
    `SameSite=${opts.crossSite ? 'None' : 'Strict'}`,
    'Path=/',
    `Max-Age=${SESION_MAX_AGE_S}`,
  ];
  // SameSite=None sin Secure lo rechazan los navegadores: siempre juntos.
  if (opts.secure || opts.crossSite) partes.push('Secure');
  return partes.join('; ');
}

/** Set-Cookie que borra la sesión en el navegador (logout). */
export function cookieSesionBorrada(opts: OpcionesCookie): string {
  const partes = [
    `${COOKIE_SESION}=`,
    'HttpOnly',
    `SameSite=${opts.crossSite ? 'None' : 'Strict'}`,
    'Path=/',
    'Max-Age=0',
  ];
  if (opts.secure || opts.crossSite) partes.push('Secure');
  return partes.join('; ');
}

/**
 * ¿Esta petición llegó por un canal donde Secure no rompe la cookie?
 * https (directo o tras `tailscale serve`, que pone x-forwarded-proto) y
 * loopback (contexto seguro para el navegador) sí; http con host de red
 * local no, porque ahí Secure haría que la cookie nunca se guardara y el
 * panel quedaría inusable: en ese caso manda entrar por https/Tailscale.
 */
export function peticionSegura(req: IncomingMessage): boolean {
  const proto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  if (proto === 'https') return true;
  const host = String(req.headers.host ?? '')
    .trim()
    .toLowerCase()
    .replace(/:\d*$/, '');
  return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * IP de quien llama, para rate-limit y auditoría. Tras `tailscale serve` el
 * socket es loopback y la IP real viene en x-forwarded-for: se cree solo si
 * el socket es loopback (un proxy local), nunca si viene de fuera, donde
 * cualquiera podría falsificarla para esquivar el límite.
 */
export function ipDe(req: IncomingMessage): string {
  const remota = req.socket?.remoteAddress ?? '';
  const esLoopback =
    remota === '::1' || remota === '::ffff:127.0.0.1' || /^127(\.\d{1,3}){3}$/.test(remota);
  if (esLoopback) {
    const xff = String(req.headers['x-forwarded-for'] ?? '')
      .split(',')[0]
      ?.trim();
    if (xff) return xff;
  }
  return remota || 'desconocida';
}

/** Cubo de fallos por IP con ventana deslizante. */
export class LimiteFallos {
  readonly #fallos = new Map<string, number[]>();
  readonly #max: number;
  readonly #ventanaMs: number;

  constructor(max: number = LIMITE_FALLOS, ventanaMs: number = LIMITE_VENTANA_MS) {
    this.#max = max;
    this.#ventanaMs = ventanaMs;
  }

  /**
   * Segundos que faltan para poder reintentar, o null si aún no está
   * bloqueada esta IP. No registra nada: consultar no castiga.
   */
  bloqueada(ip: string, now: number = Date.now()): number | null {
    const lista = this.#vigentes(ip, now);
    if (lista.length < this.#max) return null;
    const masViejo = lista[0] ?? now;
    return Math.max(1, Math.ceil((masViejo + this.#ventanaMs - now) / 1000));
  }

  /**
   * Registra un fallo y devuelve el Retry-After si con este ya hay bloqueo
   * (null si aún cabe). Si ya estaba bloqueada no se apunta: los reintentos
   * durante el bloqueo no alargan la ventana.
   */
  registrarFallo(ip: string, now: number = Date.now()): number | null {
    const ya = this.bloqueada(ip, now);
    if (ya !== null) return ya;
    const lista = this.#vigentes(ip, now);
    lista.push(now);
    this.#fallos.set(ip, lista);
    return this.bloqueada(ip, now);
  }

  /** Un acierto limpia el cubo de esa IP (solo en el intercambio). */
  limpiar(ip: string): void {
    this.#fallos.delete(ip);
  }

  #vigentes(ip: string, now: number): number[] {
    const lista = (this.#fallos.get(ip) ?? []).filter((t) => now - t < this.#ventanaMs);
    if (lista.length === 0) this.#fallos.delete(ip);
    else this.#fallos.set(ip, lista);
    return lista;
  }
}
