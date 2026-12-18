/**
 * Push nativo de la app Capacitor (`movil/`): APNs (iOS, alerta y VoIP para
 * CallKit/PushKit) y FCM HTTP v1 (Android, datos de llamada para
 * ConnectionService/FullScreenIntent). Sin dependencias: JWT ES256/RS256 y
 * HTTP/2 con node:crypto/node:http2, como el Web Push de `webui/push.ts`.
 *
 * Nace apagado y sin credenciales: solo `PA_PUSH_NATIVO=1` exacto lo
 * enciende, y aun encendido no sale nada sin las claves del dueño
 * (`.p8` de Apple / cuenta de servicio de Firebase, rutas en el .env, nunca
 * en el repo). Apagado no lee ni escribe disco ni toca la red; encendido sin
 * credenciales cuenta `sinCredenciales` y conserva los dispositivos.
 *
 * Privacidad: a Apple/Google viaja solo el título/cuerpo corto que decide
 * quien llama (aprobaciones: solo el nombre de la herramienta, como en Web
 * Push) y el token del dispositivo. Los tokens viven en un fichero 0600 del
 * directorio de estado y nunca salen en logs ni en las rutas del panel.
 */
import { sign as firmar, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { connect } from 'node:http2';
import { dirname, join } from 'node:path';
import type { AvisoPush, ResultadoPush } from '../webui/push.js';

export const FLAG_PUSH_NATIVO = 'PA_PUSH_NATIVO';
export const PUSH_NATIVO_FICHERO = 'push-nativo.json';
export const PUSH_NATIVO_MAX_DISPOSITIVOS = 8;
/** appId marcador de `movil/capacitor.config.json`; `PA_APNS_BUNDLE_ID` manda. */
export const BUNDLE_ID_POR_DEFECTO = 'es.asistenta.app';

export type TipoDispositivoNativo = 'apns' | 'apns-voip' | 'fcm';

export interface DispositivoNativo {
  tipo: TipoDispositivoNativo;
  /** Token APNs/FCM del dispositivo. Es un secreto: no se enseña. */
  token: string;
  creadaEn: number;
  etiqueta: string;
}

export interface ResultadoPushNativo extends ResultadoPush {
  /** Dispositivos a los que no se envió por falta de credenciales del dueño. */
  sinCredenciales: number;
}

export function pushNativoActivo(env: Record<string, string | undefined> = process.env): boolean {
  return (env[FLAG_PUSH_NATIVO] ?? '').trim() === '1';
}

/** Token tal como lo entrega la app: APNs en hex, FCM opaco sin espacios. */
export function dispositivoNativoValido(
  raw: unknown,
): { tipo: TipoDispositivoNativo; token: string } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { tipo, token } = raw as Record<string, unknown>;
  if (tipo !== 'apns' && tipo !== 'apns-voip' && tipo !== 'fcm') return null;
  if (typeof token !== 'string') return null;
  const limpio = token.trim();
  if (tipo === 'fcm') {
    if (!/^[A-Za-z0-9_:.-]{20,4096}$/.test(limpio)) return null;
  } else if (!/^[0-9a-fA-F]{32,512}$/.test(limpio) || limpio.length % 2 !== 0) {
    return null;
  }
  return { tipo, token: tipo === 'fcm' ? limpio : limpio.toLowerCase() };
}

const limpio = (texto: string, max: number) => texto.replace(/\s+/g, ' ').trim().slice(0, max);
const rutaPropia = (url: string | undefined) =>
  url && /^\/(?!\/)[^\s]*$/.test(url) ? url.slice(0, 200) : '/';

/**
 * Cuerpo APNs. VoIP (PushKit) va sin `aps.alert`: el sistema no pinta nada,
 * la app debe reportar la llamada a CallKit en cuanto llega. Alerta lleva
 * título/cuerpo y, si es llamada de reserva (sin token VoIP), categoría
 * `LLAMADA` para los botones que registra la app.
 */
export function payloadApns(
  aviso: AvisoPush,
  tipo: 'apns' | 'apns-voip',
  llamadaId: string,
): Record<string, unknown> {
  const datos = {
    tipo: aviso.tipo === 'llamada' ? 'llamada' : 'aviso',
    titulo: limpio(aviso.titulo, 120) || 'Asistenta',
    cuerpo: limpio(aviso.cuerpo, 500),
    url: rutaPropia(aviso.url),
    llamadaId,
  };
  if (tipo === 'apns-voip') return datos;
  return {
    aps: {
      alert: { title: datos.titulo, body: datos.cuerpo },
      sound: 'default',
      'thread-id': limpio(aviso.tag ?? 'asistenta', 32) || 'asistenta',
      ...(aviso.tipo === 'llamada' ? { category: 'LLAMADA' } : {}),
    },
    ...datos,
  };
}

/**
 * Cuerpo FCM HTTP v1. La llamada va solo con `data` y prioridad alta: si
 * llevara `notification`, Android la pintaría como aviso y la app no podría
 * presentarla como llamada (ConnectionService/FullScreenIntent).
 */
export function payloadFcm(aviso: AvisoPush, token: string, llamadaId: string) {
  const datos: Record<string, string> = {
    tipo: aviso.tipo === 'llamada' ? 'llamada' : 'aviso',
    titulo: limpio(aviso.titulo, 120) || 'Asistenta',
    cuerpo: limpio(aviso.cuerpo, 500),
    url: rutaPropia(aviso.url),
    llamadaId,
  };
  const ttl = Math.max(0, Math.min(7 * 24 * 3600, Math.floor(aviso.ttlSegundos ?? 3600)));
  if (aviso.tipo === 'llamada') {
    return {
      message: { token, android: { priority: 'high', ttl: `${ttl}s` }, data: datos },
    };
  }
  return {
    message: {
      token,
      notification: { title: datos.titulo, body: datos.cuerpo },
      android: {
        priority: aviso.urgencia === 'high' ? 'high' : 'normal',
        ttl: `${ttl}s`,
        notification: { channel_id: 'asistenta_avisos', tag: limpio(aviso.tag ?? '', 32) },
      },
      data: datos,
    },
  };
}

const b64u = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');

/** JWT de proveedor APNs (ES256, `kid` de la clave .p8, `iss` = Team ID). */
export function jwtApns(
  claveP8: string,
  keyId: string,
  teamId: string,
  ahoraMs: number = Date.now(),
): string {
  const cabecera = b64u(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const cuerpo = b64u(JSON.stringify({ iss: teamId, iat: Math.floor(ahoraMs / 1000) }));
  const firma = firmar('sha256', Buffer.from(`${cabecera}.${cuerpo}`), {
    key: claveP8,
    dsaEncoding: 'ieee-p1363',
  });
  return `${cabecera}.${cuerpo}.${b64u(firma)}`;
}

/** JWT de cuenta de servicio para el token OAuth2 de FCM (RS256). */
export function jwtCuentaServicio(
  correo: string,
  clavePrivada: string,
  ahoraMs: number = Date.now(),
): string {
  const iat = Math.floor(ahoraMs / 1000);
  const cabecera = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const cuerpo = b64u(
    JSON.stringify({
      iss: correo,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp: iat + 3600,
    }),
  );
  const firma = firmar('RSA-SHA256', Buffer.from(`${cabecera}.${cuerpo}`), clavePrivada);
  return `${cabecera}.${cuerpo}.${b64u(firma)}`;
}

export interface PeticionApns {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

/** Transporte APNs inyectable: en producción HTTP/2, en tests un simulado. */
export type TransporteApns = (peticion: PeticionApns) => Promise<{ status: number; body: string }>;

function transporteApnsHttp2(peticion: PeticionApns): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const cliente = connect(`https://${peticion.host}`);
    const temporizador = setTimeout(() => {
      cliente.destroy();
      reject(new Error('APNs: tiempo agotado'));
    }, 15_000);
    cliente.on('error', (error) => {
      clearTimeout(temporizador);
      reject(error);
    });
    const req = cliente.request({
      ':method': 'POST',
      ':path': peticion.path,
      ...peticion.headers,
    });
    let status = 0;
    let body = '';
    req.on('response', (headers) => {
      status = Number(headers[':status'] ?? 0);
    });
    req.setEncoding('utf8');
    req.on('data', (trozo: string) => {
      body += trozo;
    });
    req.on('end', () => {
      clearTimeout(temporizador);
      cliente.close();
      resolve({ status, body });
    });
    req.on('error', (error) => {
      clearTimeout(temporizador);
      cliente.destroy();
      reject(error);
    });
    req.end(peticion.body);
  });
}

export interface PushNativoDeps {
  stateDir: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  transporteApns?: TransporteApns;
  now?: () => number;
  /** Lectura de credenciales inyectable (tests); por defecto, del disco. */
  leerFichero?: (ruta: string) => string;
}

interface EstadoNativo {
  version: 1;
  dispositivos: DispositivoNativo[];
}

function estadoValido(raw: unknown): EstadoNativo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { version, dispositivos } = raw as Record<string, unknown>;
  if (version !== 1 || !Array.isArray(dispositivos)) return null;
  const limpios: DispositivoNativo[] = [];
  for (const d of dispositivos) {
    const valido = dispositivoNativoValido(d);
    if (!valido) continue;
    const ficha = d as Record<string, unknown>;
    limpios.push({
      ...valido,
      creadaEn: typeof ficha.creadaEn === 'number' ? ficha.creadaEn : 0,
      etiqueta: typeof ficha.etiqueta === 'string' ? limpio(ficha.etiqueta, 60) : '',
    });
  }
  return { version: 1, dispositivos: limpios.slice(-PUSH_NATIVO_MAX_DISPOSITIVOS) };
}

export class ServicioPushNativo {
  readonly #fichero: string;
  readonly #env: Record<string, string | undefined>;
  readonly #fetch: typeof fetch;
  readonly #apns: TransporteApns;
  readonly #now: () => number;
  readonly #leer: (ruta: string) => string;
  #estado: EstadoNativo | null = null;
  #jwtApns: { valor: string; creadoEn: number } | null = null;
  #tokenFcm: { valor: string; caducaEn: number } | null = null;

  constructor(deps: PushNativoDeps) {
    this.#fichero = join(deps.stateDir, PUSH_NATIVO_FICHERO);
    this.#env = deps.env ?? process.env;
    this.#fetch = deps.fetch ?? fetch;
    this.#apns = deps.transporteApns ?? transporteApnsHttp2;
    this.#now = deps.now ?? Date.now;
    this.#leer = deps.leerFichero ?? ((ruta) => readFileSync(ruta, 'utf8'));
  }

  activo(): boolean {
    return pushNativoActivo(this.#env);
  }

  #credencialesApns(): { claveP8: string; keyId: string; teamId: string } | null {
    const ruta = (this.#env.PA_APNS_CLAVE_P8 ?? '').trim();
    const keyId = (this.#env.PA_APNS_KEY_ID ?? '').trim();
    const teamId = (this.#env.PA_APNS_TEAM_ID ?? '').trim();
    if (!ruta || !keyId || !teamId) return null;
    try {
      const claveP8 = this.#leer(ruta);
      return claveP8.includes('PRIVATE KEY') ? { claveP8, keyId, teamId } : null;
    } catch {
      return null;
    }
  }

  #credencialesFcm(): { projectId: string; correo: string; clavePrivada: string } | null {
    const ruta = (this.#env.PA_FCM_CUENTA_SERVICIO ?? '').trim();
    if (!ruta) return null;
    try {
      const cuenta = JSON.parse(this.#leer(ruta)) as Record<string, unknown>;
      const projectId = typeof cuenta.project_id === 'string' ? cuenta.project_id : '';
      const correo = typeof cuenta.client_email === 'string' ? cuenta.client_email : '';
      const clavePrivada = typeof cuenta.private_key === 'string' ? cuenta.private_key : '';
      if (!projectId || !correo || !clavePrivada.includes('PRIVATE KEY')) return null;
      return { projectId, correo, clavePrivada };
    } catch {
      return null;
    }
  }

  /** Estado sin tokens: para la ruta del panel y para decir qué falta. */
  estado(): {
    activo: boolean;
    apnsConfigurado: boolean;
    fcmConfigurado: boolean;
    dispositivos: Array<{ tipo: TipoDispositivoNativo; etiqueta: string; creadaEn: number }>;
  } {
    if (!this.activo())
      return { activo: false, apnsConfigurado: false, fcmConfigurado: false, dispositivos: [] };
    return {
      activo: true,
      apnsConfigurado: this.#credencialesApns() !== null,
      fcmConfigurado: this.#credencialesFcm() !== null,
      dispositivos: (this.#cargarSiExiste()?.dispositivos ?? []).map((d) => ({
        tipo: d.tipo,
        etiqueta: d.etiqueta,
        creadaEn: d.creadaEn,
      })),
    };
  }

  #cargarSiExiste(): EstadoNativo | null {
    if (this.#estado) return this.#estado;
    if (!existsSync(this.#fichero)) return null;
    try {
      this.#estado = estadoValido(JSON.parse(readFileSync(this.#fichero, 'utf8')));
    } catch {
      this.#estado = null;
    }
    return this.#estado;
  }

  #guardar(): void {
    if (!this.#estado) return;
    mkdirSync(dirname(this.#fichero), { recursive: true });
    const temporal = `${this.#fichero}.tmp`;
    writeFileSync(temporal, `${JSON.stringify(this.#estado, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporal, this.#fichero);
  }

  registrar(raw: unknown, etiqueta = ''): { ok: boolean; error?: string } {
    if (!this.activo())
      return {
        ok: false,
        error: 'El push nativo está apagado (pon PA_PUSH_NATIVO=1 en el .env para encenderlo).',
      };
    const valido = dispositivoNativoValido(raw);
    if (!valido) return { ok: false, error: 'Dispositivo no válido.' };
    const estado = this.#cargarSiExiste() ?? { version: 1 as const, dispositivos: [] };
    const existente = estado.dispositivos.findIndex(
      (d) => d.tipo === valido.tipo && d.token === valido.token,
    );
    const ficha: DispositivoNativo = {
      ...valido,
      creadaEn:
        existente >= 0 ? (estado.dispositivos[existente]?.creadaEn ?? this.#now()) : this.#now(),
      etiqueta: limpio(etiqueta, 60),
    };
    if (existente >= 0) estado.dispositivos[existente] = ficha;
    else {
      estado.dispositivos.push(ficha);
      estado.dispositivos.sort((a, b) => a.creadaEn - b.creadaEn);
      while (estado.dispositivos.length > PUSH_NATIVO_MAX_DISPOSITIVOS) estado.dispositivos.shift();
    }
    this.#estado = estado;
    this.#guardar();
    return { ok: true };
  }

  baja(raw: unknown): boolean {
    if (!this.activo()) return false;
    const valido = dispositivoNativoValido(raw);
    const estado = this.#cargarSiExiste();
    if (!valido || !estado) return false;
    const antes = estado.dispositivos.length;
    estado.dispositivos = estado.dispositivos.filter(
      (d) => !(d.tipo === valido.tipo && d.token === valido.token),
    );
    if (estado.dispositivos.length !== antes) this.#guardar();
    return estado.dispositivos.length !== antes;
  }

  #jwtApnsVigente(cred: { claveP8: string; keyId: string; teamId: string }): string {
    // Apple pide reutilizar el JWT (válido 1 h; no regenerar cada <20 min).
    if (this.#jwtApns && this.#now() - this.#jwtApns.creadoEn < 50 * 60_000)
      return this.#jwtApns.valor;
    const valor = jwtApns(cred.claveP8, cred.keyId, cred.teamId, this.#now());
    this.#jwtApns = { valor, creadoEn: this.#now() };
    return valor;
  }

  async #enviarApns(
    dispositivo: DispositivoNativo,
    aviso: AvisoPush,
    llamadaId: string,
  ): Promise<'enviada' | 'caducada' | 'fallo' | 'sin-credenciales'> {
    const cred = this.#credencialesApns();
    if (!cred) return 'sin-credenciales';
    const tipo = dispositivo.tipo === 'apns-voip' ? 'apns-voip' : 'apns';
    const bundleId = (this.#env.PA_APNS_BUNDLE_ID ?? '').trim() || BUNDLE_ID_POR_DEFECTO;
    const sandbox = (this.#env.PA_APNS_ENTORNO ?? '').trim().toLowerCase() !== 'produccion';
    const ttl = Math.max(0, Math.min(7 * 24 * 3600, Math.floor(aviso.ttlSegundos ?? 3600)));
    try {
      const respuesta = await this.#apns({
        host: sandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com',
        path: `/3/device/${dispositivo.token}`,
        headers: {
          authorization: `bearer ${this.#jwtApnsVigente(cred)}`,
          'apns-topic': tipo === 'apns-voip' ? `${bundleId}.voip` : bundleId,
          'apns-push-type': tipo === 'apns-voip' ? 'voip' : 'alert',
          'apns-priority': '10',
          'apns-expiration': String(Math.floor(this.#now() / 1000) + ttl),
          'content-type': 'application/json',
        },
        body: JSON.stringify(payloadApns(aviso, tipo, llamadaId)),
      });
      if (respuesta.status === 200) return 'enviada';
      // 410 Unregistered: el token ya no existe. 400 BadDeviceToken puede ser
      // sandbox/producción cruzados: se conserva, no se borra un token bueno.
      if (respuesta.status === 410) return 'caducada';
      return 'fallo';
    } catch {
      return 'fallo';
    }
  }

  async #tokenFcmVigente(cred: { correo: string; clavePrivada: string }): Promise<string | null> {
    if (this.#tokenFcm && this.#now() < this.#tokenFcm.caducaEn - 60_000)
      return this.#tokenFcm.valor;
    try {
      const respuesta = await this.#fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: jwtCuentaServicio(cred.correo, cred.clavePrivada, this.#now()),
        }).toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!respuesta.ok) return null;
      const datos = (await respuesta.json()) as Record<string, unknown>;
      if (typeof datos.access_token !== 'string') return null;
      const segundos = typeof datos.expires_in === 'number' ? datos.expires_in : 3600;
      this.#tokenFcm = { valor: datos.access_token, caducaEn: this.#now() + segundos * 1000 };
      return datos.access_token;
    } catch {
      return null;
    }
  }

  async #enviarFcm(
    dispositivo: DispositivoNativo,
    aviso: AvisoPush,
    llamadaId: string,
  ): Promise<'enviada' | 'caducada' | 'fallo' | 'sin-credenciales'> {
    const cred = this.#credencialesFcm();
    if (!cred) return 'sin-credenciales';
    const acceso = await this.#tokenFcmVigente(cred);
    if (!acceso) return 'fallo';
    try {
      const respuesta = await this.#fetch(
        `https://fcm.googleapis.com/v1/projects/${cred.projectId}/messages:send`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${acceso}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payloadFcm(aviso, dispositivo.token, llamadaId)),
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (respuesta.ok) return 'enviada';
      const texto = await respuesta.text().catch(() => '');
      // Solo UNREGISTERED borra: el resto puede ser proyecto/clave mal puestos.
      if (respuesta.status === 404 && texto.includes('UNREGISTERED')) return 'caducada';
      return 'fallo';
    } catch {
      return 'fallo';
    }
  }

  /**
   * Manda el aviso a la app nativa. Llamada: VoIP a iOS (CallKit) y datos a
   * Android (ConnectionService); sin token VoIP, iOS recibe alerta con
   * botones como reserva. Nunca lanza.
   */
  async enviar(aviso: AvisoPush): Promise<ResultadoPushNativo> {
    const resultado: ResultadoPushNativo = {
      enviadas: 0,
      caducadas: 0,
      fallos: 0,
      sinCredenciales: 0,
    };
    if (!this.activo()) return resultado;
    const estado = this.#cargarSiExiste();
    if (!estado || estado.dispositivos.length === 0) return resultado;
    const llamadaId = randomUUID();
    const esLlamada = aviso.tipo === 'llamada';
    const hayVoip = estado.dispositivos.some((d) => d.tipo === 'apns-voip');
    const destinos = estado.dispositivos.filter((d) => {
      if (!esLlamada) return d.tipo !== 'apns-voip';
      if (d.tipo === 'apns') return !hayVoip;
      return true;
    });
    const caducados = new Set<DispositivoNativo>();
    for (const dispositivo of destinos) {
      const salida =
        dispositivo.tipo === 'fcm'
          ? await this.#enviarFcm(dispositivo, aviso, llamadaId)
          : await this.#enviarApns(dispositivo, aviso, llamadaId);
      if (salida === 'enviada') resultado.enviadas += 1;
      else if (salida === 'sin-credenciales') resultado.sinCredenciales += 1;
      else if (salida === 'caducada') {
        resultado.caducadas += 1;
        caducados.add(dispositivo);
      } else resultado.fallos += 1;
    }
    if (caducados.size > 0) {
      estado.dispositivos = estado.dispositivos.filter((d) => !caducados.has(d));
      this.#guardar();
    }
    return resultado;
  }
}
