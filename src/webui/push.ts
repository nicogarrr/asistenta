/**
 * Avisos push a la PWA instalada (Web Push, RFC 8030/8291/8292) sin
 * dependencias: VAPID ES256, ECDH P-256 y AES-128-GCM con node:crypto.
 *
 * Encendido por defecto (Nico, «activa todo»): solo `PA_PUSH=0` lo apaga.
 * Encendido no basta para avisar a nadie: cada dispositivo sigue necesitando
 * su suscripción con el permiso de notificaciones aceptado en el propio
 * iPhone/móvil (sin suscripción no se manda nada, ni se crea el fichero:
 * la clave VAPID solo nace cuando un dispositivo la pide para suscribirse).
 * Apagado no se genera clave, no se guarda ninguna suscripción y las rutas
 * del panel responden que está apagado sin tocar disco.
 *
 * Privacidad: el aviso viaja cifrado extremo a extremo hasta el móvil (el
 * servicio push solo ve el endpoint y el tamaño); aun así el texto que se
 * manda es corto y lo decide quien llama, nunca contenido de terceros. La
 * clave privada VAPID y las suscripciones viven en un solo fichero 0600 del
 * directorio de estado, como el token del panel, y nunca salen en logs.
 */
import {
  createCipheriv,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  sign as firmar,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const FLAG_PUSH = 'PA_PUSH';
export const PUSH_FICHERO = 'push.json';
/** Tope de suscripciones guardadas (móvil, tablet, PC…): sin crecer sin fin. */
export const PUSH_MAX_SUSCRIPCIONES = 8;
/** El servicio push admite ~4 KB por mensaje; el texto se recorta antes. */
export const PUSH_MAX_BYTES = 3000;

export function pushActivo(env: Record<string, string | undefined> = process.env): boolean {
  return (env[FLAG_PUSH] ?? '').trim() !== '0';
}

export interface SuscripcionPush {
  /** URL del servicio push (FCM/Mozilla/Apple). Es un secreto: no se enseña. */
  endpoint: string;
  /** Clave pública P-256 del navegador, base64url (65 bytes sin comprimir). */
  p256dh: string;
  /** Secreto de autenticación del navegador, base64url (16 bytes). */
  auth: string;
  creadaEn: number;
  /** Nombre que el dueño reconoce («iPhone», «Chrome del PC»); sin datos. */
  etiqueta: string;
}

export interface AvisoPush {
  titulo: string;
  cuerpo: string;
  /** Ruta del panel que abre el toque (solo rutas propias, nunca URLs). */
  url?: string;
  /** Agrupa/reemplaza avisos del mismo tipo en el móvil. */
  tag?: string;
  urgencia?: 'very-low' | 'low' | 'normal' | 'high';
  /**
   * 'llamada': el SW lo pinta persistente, con vibración y botones
   * Llamar/Descartar, y el toque abre /voz?llamar=1. No suena como llamada
   * del sistema (la PWA no tiene CallKit/ConnectionService).
   */
  tipo?: 'aviso' | 'llamada';
  /** Segundos que el servicio guarda el aviso si el móvil está apagado. */
  ttlSegundos?: number;
}

export interface ResultadoPush {
  enviadas: number;
  /** Suscripciones que el servicio dice que ya no existen (404/410): borradas. */
  caducadas: number;
  fallos: number;
}

interface EstadoPush {
  version: 1;
  vapid: { x: string; y: string; d: string };
  suscripciones: SuscripcionPush[];
}

const b64u = (buf: Buffer): string => buf.toString('base64url');
const deB64u = (texto: string): Buffer => Buffer.from(texto, 'base64url');

function esRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Endpoint válido: https y sin apuntar a la red local (nada de SSRF por aquí). */
export function endpointValido(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.ts.net')) return false;
  // Literales IP privadas/reservadas fuera; los servicios push son nombres públicos.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return false;
  return host.includes('.');
}

/** Suscripción tal como la entrega `PushSubscription.toJSON()` del navegador. */
export function suscripcionValida(
  raw: unknown,
): { endpoint: string; p256dh: string; auth: string } | null {
  if (!esRecord(raw) || !endpointValido(raw.endpoint)) return null;
  const keys = esRecord(raw.keys) ? raw.keys : raw;
  const p256dh = keys.p256dh;
  const auth = keys.auth;
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  const pub = deB64u(p256dh);
  const secreto = deB64u(auth);
  if (pub.length !== 65 || pub[0] !== 0x04 || secreto.length !== 16) return null;
  return { endpoint: raw.endpoint, p256dh: b64u(pub), auth: b64u(secreto) };
}

function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, longitud: number): Buffer {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  const bloques: Buffer[] = [];
  let anterior = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(bloques).length < longitud; i += 1) {
    anterior = createHmac('sha256', prk)
      .update(Buffer.concat([anterior, info, Buffer.from([i])]))
      .digest();
    bloques.push(anterior);
  }
  return Buffer.concat(bloques).subarray(0, longitud);
}

/**
 * Cifra el aviso para una suscripción (RFC 8291, `aes128gcm` de RFC 8188):
 * ECDH efímero + HKDF con el secreto `auth` + AES-128-GCM con relleno.
 * `efimera`/`salt` inyectables solo para el vector de prueba del RFC.
 */
export function cifrarAviso(
  suscripcion: { p256dh: string; auth: string },
  texto: Buffer,
  inyectado?: { privadaEfimera: Buffer; salt: Buffer },
): Buffer {
  const uaPublica = deB64u(suscripcion.p256dh);
  const auth = deB64u(suscripcion.auth);
  const ecdh = createECDH('prime256v1');
  if (inyectado) ecdh.setPrivateKey(inyectado.privadaEfimera);
  else ecdh.generateKeys();
  const asPublica = ecdh.getPublicKey(null, 'uncompressed');
  const secreto = ecdh.computeSecret(uaPublica);
  const salt = inyectado?.salt ?? randomBytes(16);

  const ikm = hkdf(
    auth,
    secreto,
    Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublica, asPublica]),
    32,
  );
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12);

  // Un solo registro: texto + delimitador 0x02 (último registro, RFC 8188).
  const claro = Buffer.concat([texto, Buffer.from([0x02])]);
  const cifrador = createCipheriv('aes-128-gcm', cek, nonce);
  const cifrado = Buffer.concat([cifrador.update(claro), cifrador.final(), cifrador.getAuthTag()]);

  const cabecera = Buffer.alloc(16 + 4 + 1 + asPublica.length);
  salt.copy(cabecera, 0);
  cabecera.writeUInt32BE(4096, 16); // tamaño de registro
  cabecera[20] = asPublica.length;
  asPublica.copy(cabecera, 21);
  return Buffer.concat([cabecera, cifrado]);
}

/** JWT VAPID (RFC 8292): audiencia = origen del servicio push, caduca en 12 h. */
export function jwtVapid(
  vapid: { x: string; y: string; d: string },
  endpoint: string,
  contacto: string,
  ahoraMs: number = Date.now(),
): string {
  const cabecera = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8'));
  const cuerpo = b64u(
    Buffer.from(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(ahoraMs / 1000) + 12 * 3600,
        sub: contacto,
      }),
      'utf8',
    ),
  );
  const clave = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', x: vapid.x, y: vapid.y, d: vapid.d },
    format: 'jwk',
  });
  const firma = firmar('sha256', Buffer.from(`${cabecera}.${cuerpo}`, 'utf8'), {
    key: clave,
    dsaEncoding: 'ieee-p1363',
  });
  return `${cabecera}.${cuerpo}.${b64u(firma)}`;
}

function generarVapid(): EstadoPush['vapid'] {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' }) as { x: string; y: string; d: string };
  return { x: jwk.x, y: jwk.y, d: jwk.d };
}

export function clavePublicaVapid(vapid: { x: string; y: string }): string {
  const x = deB64u(vapid.x);
  const y = deB64u(vapid.y);
  const cruda = Buffer.alloc(65);
  cruda[0] = 0x04;
  x.copy(cruda, 1 + (32 - x.length));
  y.copy(cruda, 33 + (32 - y.length));
  return b64u(cruda);
}

function estadoValido(raw: unknown): EstadoPush | null {
  if (!esRecord(raw) || raw.version !== 1 || !esRecord(raw.vapid)) return null;
  const { x, y, d } = raw.vapid;
  if (typeof x !== 'string' || typeof y !== 'string' || typeof d !== 'string') return null;
  if (!Array.isArray(raw.suscripciones)) return null;
  const suscripciones: SuscripcionPush[] = [];
  for (const s of raw.suscripciones) {
    const valida = suscripcionValida(s);
    if (!valida || !esRecord(s)) continue;
    suscripciones.push({
      ...valida,
      creadaEn: typeof s.creadaEn === 'number' ? s.creadaEn : 0,
      etiqueta: typeof s.etiqueta === 'string' ? s.etiqueta.slice(0, 60) : '',
    });
  }
  return { version: 1, vapid: { x, y, d }, suscripciones };
}

/** Texto del aviso ya recortado y con la URL reducida a ruta propia. */
export function cuerpoAviso(aviso: AvisoPush): Buffer {
  const url = aviso.url && /^\/(?!\/)[^\s]*$/.test(aviso.url) ? aviso.url.slice(0, 200) : '/';
  const datos: { titulo: string; cuerpo: string; url: string; tag: string; tipo?: 'llamada' } = {
    titulo: aviso.titulo.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Asistenta',
    cuerpo: aviso.cuerpo.replace(/\s+/g, ' ').trim().slice(0, 500),
    url,
    tag: (aviso.tag ?? 'asistenta').replace(/[^\w-]/g, '').slice(0, 32) || 'asistenta',
  };
  // Solo se manda si es llamada: los avisos de siempre no cambian de forma.
  if (aviso.tipo === 'llamada') datos.tipo = 'llamada';
  let texto = Buffer.from(JSON.stringify(datos), 'utf8');
  if (texto.length > PUSH_MAX_BYTES) {
    datos.cuerpo = datos.cuerpo.slice(0, 200);
    texto = Buffer.from(JSON.stringify(datos), 'utf8');
  }
  return texto;
}

export interface PushDeps {
  /** Directorio de estado; el fichero vive ahí con 0600. */
  stateDir: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
  /**
   * Emisor nativo APNs/FCM de la app Capacitor (`movil/push-nativo.ts`), si
   * el servidor lo cablea. Tiene su propio flag (`PA_PUSH_NATIVO=1` exacto);
   * `PA_PUSH=0` sigue apagando todo el push, también el nativo.
   */
  nativo?: { enviar(aviso: AvisoPush): Promise<ResultadoPush> };
}

/**
 * Servicio push del panel. Todo método comprueba el flag primero: apagado,
 * no lee ni escribe disco y `enviar` es un no-op declarado.
 */
export class ServicioPush {
  readonly #fichero: string;
  readonly #env: Record<string, string | undefined>;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #nativo?: PushDeps['nativo'];
  #estado: EstadoPush | null = null;

  constructor(deps: PushDeps) {
    this.#fichero = join(deps.stateDir, PUSH_FICHERO);
    this.#env = deps.env ?? process.env;
    this.#fetch = deps.fetch ?? fetch;
    this.#now = deps.now ?? Date.now;
    this.#nativo = deps.nativo;
  }

  activo(): boolean {
    return pushActivo(this.#env);
  }

  /** Contacto VAPID (`sub`): PA_PUSH_CONTACTO o la URL pública https del panel. */
  #contacto(): string {
    const puesto = (this.#env.PA_PUSH_CONTACTO ?? '').trim();
    if (/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/.test(puesto)) return puesto;
    const publica = (this.#env.PA_PANEL_PUBLIC_URL ?? '').trim();
    if (/^https:\/\/[^\s]+$/.test(publica)) return publica;
    return 'mailto:asistenta@localhost';
  }

  #cargar(): EstadoPush {
    if (this.#estado) return this.#estado;
    let estado: EstadoPush | null = null;
    if (existsSync(this.#fichero)) {
      try {
        estado = estadoValido(JSON.parse(readFileSync(this.#fichero, 'utf8')));
      } catch {
        estado = null;
      }
    }
    this.#estado = estado ?? { version: 1, vapid: generarVapid(), suscripciones: [] };
    if (!estado) this.#guardar();
    return this.#estado;
  }

  /**
   * Estado solo si ya existe en disco (o en memoria): leer, listar, dar de
   * baja o intentar enviar sin ninguna suscripción no genera clave VAPID ni
   * crea `push.json`. La clave solo nace cuando un dispositivo la pide para
   * suscribirse (`clavePublica`/`suscribir`, vía `#cargar`).
   */
  #cargarSiExiste(): EstadoPush | null {
    if (this.#estado) return this.#estado;
    if (!existsSync(this.#fichero)) return null;
    return this.#cargar();
  }

  #guardar(): void {
    if (!this.#estado) return;
    mkdirSync(dirname(this.#fichero), { recursive: true });
    const temporal = `${this.#fichero}.tmp`;
    writeFileSync(temporal, `${JSON.stringify(this.#estado, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporal, this.#fichero);
  }

  /** Clave pública para `pushManager.subscribe`; null si está apagado. */
  clavePublica(): string | null {
    if (!this.activo()) return null;
    return clavePublicaVapid(this.#cargar().vapid);
  }

  /** Suscripciones sin endpoint ni claves: solo etiqueta y fecha. */
  listar(): Array<{ id: string; etiqueta: string; creadaEn: number }> {
    if (!this.activo()) return [];
    return (this.#cargarSiExiste()?.suscripciones ?? []).map((s) => ({
      id: idSuscripcion(s.endpoint),
      etiqueta: s.etiqueta,
      creadaEn: s.creadaEn,
    }));
  }

  suscribir(raw: unknown, etiqueta = ''): { ok: boolean; id?: string; error?: string } {
    if (!this.activo())
      return {
        ok: false,
        error: 'Los avisos push están apagados (PA_PUSH=0 en el .env; quítalo para encenderlos).',
      };
    const valida = suscripcionValida(raw);
    if (!valida) return { ok: false, error: 'Suscripción no válida.' };
    const estado = this.#cargar();
    const id = idSuscripcion(valida.endpoint);
    const existente = estado.suscripciones.findIndex((s) => idSuscripcion(s.endpoint) === id);
    const ficha: SuscripcionPush = {
      ...valida,
      creadaEn:
        existente >= 0 ? (estado.suscripciones[existente]?.creadaEn ?? this.#now()) : this.#now(),
      etiqueta: etiqueta.replace(/\s+/g, ' ').trim().slice(0, 60),
    };
    if (existente >= 0) estado.suscripciones[existente] = ficha;
    else {
      estado.suscripciones.push(ficha);
      // Tope: fuera las más viejas, nunca crecer sin fin en disco.
      estado.suscripciones.sort((a, b) => a.creadaEn - b.creadaEn);
      while (estado.suscripciones.length > PUSH_MAX_SUSCRIPCIONES) estado.suscripciones.shift();
    }
    this.#guardar();
    return { ok: true, id };
  }

  baja(endpoint: unknown): boolean {
    if (!this.activo() || typeof endpoint !== 'string') return false;
    const estado = this.#cargarSiExiste();
    if (!estado) return false;
    const antes = estado.suscripciones.length;
    estado.suscripciones = estado.suscripciones.filter((s) => s.endpoint !== endpoint);
    if (estado.suscripciones.length !== antes) this.#guardar();
    return estado.suscripciones.length !== antes;
  }

  /**
   * Manda el aviso a todas las suscripciones. 404/410 = el navegador ya no
   * existe: se borra. Otro fallo se cuenta y la suscripción se queda.
   * Nunca lanza: un aviso que falla no tumba lo que lo pidió.
   */
  async enviar(aviso: AvisoPush): Promise<ResultadoPush> {
    const resultado: ResultadoPush = { enviadas: 0, caducadas: 0, fallos: 0 };
    if (!this.activo()) return resultado;
    // La app nativa recibe el mismo aviso (llamada: CallKit/ConnectionService
    // si hay credenciales; sin ellas, su emisor cuenta y no manda nada).
    if (this.#nativo) {
      try {
        const nativo = await this.#nativo.enviar(aviso);
        resultado.enviadas += nativo.enviadas;
        resultado.caducadas += nativo.caducadas;
        resultado.fallos += nativo.fallos;
      } catch {
        resultado.fallos += 1;
      }
    }
    const estado = this.#cargarSiExiste();
    if (!estado || estado.suscripciones.length === 0) return resultado;
    const texto = cuerpoAviso(aviso);
    const ttl = Math.max(0, Math.min(7 * 24 * 3600, Math.floor(aviso.ttlSegundos ?? 3600)));
    const vivas: SuscripcionPush[] = [];
    for (const s of estado.suscripciones) {
      try {
        const respuesta = await this.#fetch(s.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `vapid t=${jwtVapid(estado.vapid, s.endpoint, this.#contacto(), this.#now())}, k=${clavePublicaVapid(estado.vapid)}`,
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: String(ttl),
            Urgency: aviso.urgencia ?? 'normal',
            Topic: (aviso.tag ?? 'asistenta').replace(/[^\w-]/g, '').slice(0, 32) || 'asistenta',
          },
          body: new Uint8Array(cifrarAviso(s, texto)),
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        if (respuesta.status === 404 || respuesta.status === 410) {
          resultado.caducadas += 1;
          continue;
        }
        vivas.push(s);
        if (respuesta.ok) resultado.enviadas += 1;
        else resultado.fallos += 1;
      } catch {
        vivas.push(s);
        resultado.fallos += 1;
      }
    }
    if (resultado.caducadas > 0) {
      estado.suscripciones = vivas;
      this.#guardar();
    }
    return resultado;
  }
}

/** Id corto y estable de una suscripción sin enseñar el endpoint. */
export function idSuscripcion(endpoint: string): string {
  return createHash('sha256').update(endpoint, 'utf8').digest('hex').slice(0, 12);
}

/**
 * Conecta las aprobaciones pendientes con el push: al registrarse una, aviso
 * corto al móvil (solo el nombre de la herramienta, nunca la pregunta, que
 * puede llevar datos). Apagado el flag, `enviar` es no-op y no sale nada.
 * Devuelve la baja del oyente.
 */
export function conectarPushAprobaciones(
  broker: {
    onRegister(listener: (approval: { tool: string; expiresAt: number }) => void): () => void;
  },
  push: ServicioPush,
): () => void {
  return broker.onRegister((approval) => {
    if (!push.activo()) return;
    const ttl = Math.max(0, Math.floor((approval.expiresAt - Date.now()) / 1000));
    void push.enviar({
      titulo: 'Aprobación pendiente',
      cuerpo: `Asistenta te pregunta por «${approval.tool}». Toca para decidir.`,
      url: '/#tarjeta-aprobaciones',
      tag: 'aprobacion',
      urgencia: 'high',
      ttlSegundos: ttl,
    });
  });
}

/**
 * Aviso push de llamada listo para `ServicioPush.enviar`: tocarlo (o su botón
 * «Llamar») abre /voz?llamar=1 en la PWA instalada. Quien quiera «llamar» al
 * móvil (p. ej. un recordatorio hablado) usa esto en vez de montar el aviso a
 * mano; en la PWA el timbre es el de una notificación; en la app nativa con
 * credenciales APNs/FCM suena como llamada del sistema (CallKit/
 * ConnectionService, ver `movil/push-nativo.ts`).
 */
export function avisoLlamadaPush(nombre = 'Asistenta', motivo?: string): AvisoPush {
  const limpio = (motivo ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return {
    titulo: `${nombre} te llama`,
    cuerpo: limpio || 'Toca para hablar por voz.',
    url: '/voz?llamar=1',
    tag: 'llamada',
    tipo: 'llamada',
    urgencia: 'high',
    ttlSegundos: 120,
  };
}
