/**
 * Transporte WebSocket de nodos: el cable que faltaba entre el protocolo
 * (protocolo.ts), el pairing (pairing.ts) y el registro (registro.ts).
 *
 * Unificación dispositivos+nodos, en una frase: hay UNA identidad de
 * aparato. El `nodoId` del hello es el id del dispositivo emparejado en
 * `src/dispositivos/registro.ts`, y el nodo se autentica por una de dos
 * puertas que acaban en el mismo grant de sesión con scopes:
 *
 * 1. **Token de grant** (canje del código corto de pairing): para aparatos
 *    que aún no tienen identidad persistente o sesiones ya concedidas.
 * 2. **Secreto del dispositivo** (`dispositivoId` + `secreto` en el hello):
 *    se verifica contra el registro de dispositivos y los scopes salen de
 *    las capacidades que el dueño aprobó al emparejar ese aparato
 *    (`scopesDeDispositivo`), nunca de lo que el aparato pida. Revocar el
 *    dispositivo corta también la sesión de nodo viva: se comprueba en
 *    cada heartbeat y antes de entregar cada invocación.
 *
 * Si el hello trae las dos credenciales tienen que nombrar al mismo
 * aparato; si no, se deniega entero (una identidad por conexión).
 *
 * Red: solo loopback o la IP de Tailscale de esta máquina (CGNAT
 * 100.64.0.0/10). Escuchar en 0.0.0.0 o en una IP pública se rechaza al
 * configurar, no se «avisa»: un nodo puede pedir cámara/micrófono del
 * aparato del dueño y ese puerto no es para internet. Con Tailscale el
 * dueño conecta por su tailnet (`ws://100.x.y.z:18790`) sin exponer nada;
 * en local, `ws://127.0.0.1:18790`.
 *
 * Apagado salvo `PA_NODOS_WS=1` exacto (interruptor de seguridad, como
 * PA_DISPOSITIVOS). Sin flag no se abre ningún socket.
 */
import { WebSocket, WebSocketServer } from 'ws';
import type { DeviceCapability, DeviceRegistry } from '../dispositivos/registro.js';
import type { PairingNodos } from './pairing.js';
import {
  ErrorNodo,
  type HelloNodo,
  parseMensajeNodo,
  type ScopeNodo,
  VERSION_PROTOCOLO_NODOS,
} from './protocolo.js';
import type { InvocacionNodo, PeticionInvocacionNodo, RegistroNodos } from './registro.js';

/** Puerto por defecto del transporte de nodos (junto al gateway, sin pisarlo). */
export const PUERTO_NODOS_WS = 18790;
/** Tope de un mensaje entrante: un result con foto/clip cabe, un buzón no. */
export const MAX_BYTES_MENSAJE_NODO = 1024 * 1024;
/** Plazo para mandar el hello autenticado tras conectar. */
export const PLAZO_HELLO_NODO_MS = 10_000;

/**
 * Capacidad de dispositivo (lo que el dueño aprobó al emparejar) → scopes
 * de nodo (lo que la sesión puede ejercer). Conservador a propósito:
 * `avisos` solo deja mandar notificaciones (no leerlas), `ubicacion` solo
 * el comando concreto, y calendario/contactos/archivos no tienen comando
 * de nodo hoy, así que no conceden nada aquí en vez de inventar un scope.
 * `control` concede la capacidad `device` entera; sus comandos sensibles
 * (abrir URL, portapapeles) siguen pasando por la Gate en cada invocación.
 */
const SCOPES_POR_CAPACIDAD_DISPOSITIVO: Partial<Record<DeviceCapability, ScopeNodo[]>> = {
  avisos: ['notifications.send'],
  voz: ['talk'],
  ubicacion: ['location.get'],
  control: ['device', 'canvas', 'notifications.send'],
};

export function scopesDeDispositivo(capacidades: readonly DeviceCapability[]): ScopeNodo[] {
  const scopes: ScopeNodo[] = [];
  for (const capacidad of capacidades) {
    for (const scope of SCOPES_POR_CAPACIDAD_DISPOSITIVO[capacidad] ?? []) {
      if (!scopes.includes(scope)) scopes.push(scope);
    }
  }
  return scopes;
}

/** ¿Es una dirección donde este transporte puede escuchar/conectar? */
export function esHostNodoPermitido(host: string): boolean {
  const limpio = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (limpio === 'localhost' || limpio === '::1' || limpio === '127.0.0.1') return true;
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(limpio);
  if (!m) return false;
  // Tailscale asigna del rango CGNAT 100.64.0.0/10: segundo octeto 64–127.
  const segundo = Number(m[1]);
  return segundo >= 64 && segundo <= 127 && Number(m[2]) <= 255 && Number(m[3]) <= 255;
}

export function nodosWsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_NODOS_WS === '1';
}

export interface ConfigNodosWs {
  host: string;
  port: number;
}

export function configNodosWs(
  env: NodeJS.ProcessEnv = process.env,
): { config: ConfigNodosWs; reason?: undefined } | { config: null; reason: string } {
  const host = (env.PA_NODOS_WS_HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  if (!esHostNodoPermitido(host)) {
    return {
      config: null,
      reason:
        `PA_NODOS_WS_HOST=${host} no es loopback ni una IP de Tailscale (100.64.0.0/10): ` +
        'el transporte de nodos no escucha en interfaces públicas',
    };
  }
  const portRaw = (env.PA_NODOS_WS_PORT ?? '').trim();
  const port = portRaw === '' ? PUERTO_NODOS_WS : Number(portRaw);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    return { config: null, reason: `PA_NODOS_WS_PORT no es un puerto válido: ${portRaw}` };
  }
  return { config: { host, port } };
}

export interface OpcionesTransporteNodosWs {
  pairing: PairingNodos;
  registro: RegistroNodos;
  /** Registro de dispositivos para la puerta del secreto. Sin él, solo token. */
  dispositivos?: DeviceRegistry | null;
  host?: string;
  port?: number;
  log?: (mensaje: string) => void;
}

interface SesionNodo {
  socket: WebSocket;
  nodoId: string | null;
  grantId: string | null;
  /** Id del dispositivo si entró por secreto: su revocación corta la sesión. */
  dispositivoId: string | null;
  pendientes: Map<string, { resolver: (datos: unknown) => void; rechazar: (error: Error) => void }>;
  viva: boolean;
}

export class TransporteNodosWs {
  readonly #pairing: PairingNodos;
  readonly #registro: RegistroNodos;
  readonly #dispositivos: DeviceRegistry | null;
  readonly #host: string;
  readonly #port: number;
  readonly #log: (mensaje: string) => void;
  #servidor: WebSocketServer | null = null;
  readonly #sesiones = new Map<WebSocket, SesionNodo>();
  readonly #porNodo = new Map<string, SesionNodo>();
  #latido: ReturnType<typeof setInterval> | null = null;

  constructor(opciones: OpcionesTransporteNodosWs) {
    this.#pairing = opciones.pairing;
    this.#registro = opciones.registro;
    this.#dispositivos = opciones.dispositivos ?? null;
    this.#host = opciones.host ?? '127.0.0.1';
    this.#port = opciones.port ?? PUERTO_NODOS_WS;
    this.#log = opciones.log ?? (() => {});
    if (!esHostNodoPermitido(this.#host)) {
      throw new ErrorNodo(
        'mensaje-invalido',
        `El transporte de nodos no escucha en ${this.#host}: solo loopback o Tailscale.`,
      );
    }
  }

  /** Puerto real tras arrancar (con port 0, el que dio el sistema). */
  get puerto(): number {
    const direccion = this.#servidor?.address();
    return direccion && typeof direccion === 'object' ? direccion.port : this.#port;
  }

  get host(): string {
    return this.#host;
  }

  async arrancar(): Promise<void> {
    if (this.#servidor) return;
    const servidor = new WebSocketServer({
      host: this.#host,
      port: this.#port,
      maxPayload: MAX_BYTES_MENSAJE_NODO,
    });
    this.#servidor = servidor;
    servidor.on('connection', (socket, peticion) => {
      const remoto = (peticion.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      if (remoto && !esHostNodoPermitido(remoto)) {
        socket.close(4403, 'origen no permitido');
        return;
      }
      this.#aceptar(socket);
    });
    await new Promise<void>((resolve, reject) => {
      servidor.once('listening', resolve);
      servidor.once('error', reject);
    });
    // Ping de presencia: un socket muerto sin cerrar no debe figurar en línea.
    this.#latido = setInterval(() => {
      for (const sesion of this.#sesiones.values()) {
        if (!sesion.viva) {
          sesion.socket.terminate();
          continue;
        }
        sesion.viva = false;
        sesion.socket.ping();
      }
    }, 30_000);
    this.#latido.unref();
    this.#log(`nodos: transporte WS en ws://${this.#host}:${this.puerto}`);
  }

  async detener(): Promise<void> {
    if (this.#latido) clearInterval(this.#latido);
    this.#latido = null;
    for (const sesion of this.#sesiones.values()) {
      this.#rechazarPendientes(sesion, new ErrorNodo('nodo-no-disponible', 'Transporte detenido.'));
      sesion.socket.terminate();
    }
    this.#sesiones.clear();
    this.#porNodo.clear();
    const servidor = this.#servidor;
    this.#servidor = null;
    if (servidor) await new Promise<void>((resolve) => servidor.close(() => resolve()));
  }

  /** Invoca un comando en un nodo conectado (Gate/scopes en el registro). */
  invocar(peticion: PeticionInvocacionNodo) {
    return this.#registro.invocar(peticion);
  }

  listar() {
    return this.#registro.listar();
  }

  #aceptar(socket: WebSocket): void {
    const sesion: SesionNodo = {
      socket,
      nodoId: null,
      grantId: null,
      dispositivoId: null,
      pendientes: new Map(),
      viva: true,
    };
    this.#sesiones.set(socket, sesion);
    const plazo = setTimeout(() => {
      if (!sesion.nodoId) socket.close(4401, 'hello no recibido');
    }, PLAZO_HELLO_NODO_MS);
    plazo.unref();
    socket.on('pong', () => {
      sesion.viva = true;
    });
    socket.on('message', (datos) => {
      sesion.viva = true;
      this.#alMensaje(sesion, datos.toString('utf8'));
    });
    socket.on('close', () => {
      clearTimeout(plazo);
      this.#alCerrar(sesion);
    });
    socket.on('error', () => {
      // El cierre llega detrás y hace la limpieza; un error suelto no tumba nada.
    });
  }

  #alCerrar(sesion: SesionNodo): void {
    this.#sesiones.delete(sesion.socket);
    this.#rechazarPendientes(
      sesion,
      new ErrorNodo('nodo-no-disponible', 'El nodo se desconectó con la invocación en vuelo.'),
    );
    // Solo desregistra si esta sesión sigue siendo la vigente del nodo: una
    // reconexión nueva no debe caer porque la vieja cierre tarde.
    if (sesion.nodoId && this.#porNodo.get(sesion.nodoId) === sesion) {
      this.#porNodo.delete(sesion.nodoId);
      this.#registro.desregistrar(sesion.nodoId);
    }
  }

  #rechazarPendientes(sesion: SesionNodo, error: Error): void {
    for (const pendiente of sesion.pendientes.values()) pendiente.rechazar(error);
    sesion.pendientes.clear();
  }

  #enviar(sesion: SesionNodo, mensaje: Record<string, unknown>): void {
    if (sesion.socket.readyState === WebSocket.OPEN) {
      sesion.socket.send(JSON.stringify(mensaje));
    }
  }

  #denegar(sesion: SesionNodo, error: unknown): void {
    const codigo = error instanceof ErrorNodo ? error.codigo : 'mensaje-invalido';
    const mensaje = error instanceof Error ? error.message : String(error);
    this.#enviar(sesion, { tipo: 'error', v: VERSION_PROTOCOLO_NODOS, codigo, mensaje });
    sesion.socket.close(4401, codigo);
  }

  #alMensaje(sesion: SesionNodo, texto: string): void {
    let crudo: unknown;
    try {
      crudo = JSON.parse(texto) as unknown;
    } catch {
      this.#denegar(sesion, new ErrorNodo('mensaje-invalido', 'Mensaje no es JSON.'));
      return;
    }
    try {
      const mensaje = parseMensajeNodo(crudo);
      if (!sesion.nodoId) {
        if (mensaje.tipo !== 'hello') {
          throw new ErrorNodo('mensaje-invalido', 'El primer mensaje tiene que ser hello.');
        }
        this.#autenticar(sesion, mensaje, crudo as Record<string, unknown>);
        return;
      }
      if (mensaje.tipo === 'heartbeat') {
        if (mensaje.nodoId !== sesion.nodoId) {
          throw new ErrorNodo('mensaje-invalido', 'heartbeat de otro nodo.');
        }
        this.#exigirDispositivoVivo(sesion);
        this.#registro.heartbeat(sesion.nodoId);
        return;
      }
      if (mensaje.tipo === 'result') {
        const pendiente = sesion.pendientes.get(mensaje.invocacionId);
        if (!pendiente) return; // Tardío tras timeout/aborto: se ignora, no resucita nada.
        sesion.pendientes.delete(mensaje.invocacionId);
        if (mensaje.ok) {
          pendiente.resolver(mensaje.datos);
        } else {
          pendiente.rechazar(
            new ErrorNodo('error-nodo', mensaje.error ?? 'El nodo devolvió un error.'),
          );
        }
        return;
      }
      throw new ErrorNodo('mensaje-invalido', 'hello repetido en la misma conexión.');
    } catch (error) {
      this.#denegar(sesion, error);
    }
  }

  /**
   * Hello + credencial → sesión registrada. Las dos puertas (token de
   * grant / secreto de dispositivo) acaban en `registro.registrar`, que
   * vuelve a comprobar scopes contra las capacidades anunciadas.
   */
  #autenticar(sesion: SesionNodo, hello: HelloNodo, crudo: Record<string, unknown>): void {
    const token = typeof crudo.token === 'string' && crudo.token ? crudo.token : null;
    const dispositivoId =
      typeof crudo.dispositivoId === 'string' && crudo.dispositivoId ? crudo.dispositivoId : null;
    const secreto = typeof crudo.secreto === 'string' && crudo.secreto ? crudo.secreto : null;
    if (!token && !(dispositivoId && secreto)) {
      throw new ErrorNodo(
        'grant-invalido',
        'hello sin credencial: hace falta token de grant o dispositivoId+secreto.',
      );
    }
    if (dispositivoId && dispositivoId !== hello.nodoId) {
      throw new ErrorNodo(
        'grant-invalido',
        'dispositivoId y nodoId no coinciden: una identidad por conexión.',
      );
    }

    let tokenSesion = token;
    let grantId: string | null = null;
    let scopes: ScopeNodo[] = [];
    let caducaEn: number | null = null;
    let tokenNuevo: string | null = null;

    if (dispositivoId && secreto) {
      if (!this.#dispositivos) {
        throw new ErrorNodo(
          'grant-invalido',
          'El registro de dispositivos está apagado (PA_DISPOSITIVOS): usa el token de grant.',
        );
      }
      const dispositivo = this.#dispositivos.authenticate(dispositivoId, secreto);
      if (!dispositivo) {
        throw new ErrorNodo('grant-invalido', 'Dispositivo desconocido, revocado o secreto mal.');
      }
      if (token) {
        // Las dos puertas a la vez: el token tiene que ser del mismo aparato.
        const grant = this.#pairing.verificarToken(token, hello.nodoId);
        grantId = grant.grantId;
        scopes = grant.scopes;
        caducaEn = grant.caducaEn;
      } else {
        scopes = scopesDeDispositivo(dispositivo.capabilities);
        if (scopes.length === 0) {
          throw new ErrorNodo(
            'sin-scope',
            `El dispositivo «${dispositivo.name}» no tiene capacidades que concedan comandos de nodo.`,
          );
        }
        const canje = this.#pairing.concederGrantAutenticado(hello.nodoId, scopes);
        tokenSesion = canje.token;
        tokenNuevo = canje.token;
        grantId = canje.grant.grantId;
        caducaEn = canje.grant.caducaEn;
      }
      sesion.dispositivoId = dispositivoId;
    } else if (token) {
      const grant = this.#pairing.verificarToken(token, hello.nodoId);
      grantId = grant.grantId;
      scopes = grant.scopes;
      caducaEn = grant.caducaEn;
    }
    if (!tokenSesion || !grantId) {
      throw new ErrorNodo('grant-invalido', 'hello sin credencial válida.');
    }

    try {
      this.#registro.registrar(hello, tokenSesion, (invocacion, signal) =>
        this.#entregar(sesion, invocacion, signal),
      );
    } catch (error) {
      // Un grant recién concedido que no llegó a registrar no queda vivo suelto.
      if (tokenNuevo) this.#pairing.revocar(grantId);
      sesion.dispositivoId = null;
      throw error;
    }
    sesion.nodoId = hello.nodoId;
    sesion.grantId = grantId;
    const anterior = this.#porNodo.get(hello.nodoId);
    this.#porNodo.set(hello.nodoId, sesion);
    if (anterior && anterior !== sesion) anterior.socket.close(4409, 'reemplazado');
    this.#enviar(sesion, {
      tipo: 'welcome',
      v: VERSION_PROTOCOLO_NODOS,
      nodoId: hello.nodoId,
      grantId,
      scopes,
      ...(caducaEn ? { caducaEn } : {}),
      // Solo en la puerta del dispositivo: token de sesión para reconectar
      // sin volver a mandar el secreto persistente por el cable.
      ...(tokenNuevo ? { token: tokenNuevo } : {}),
    });
    this.#log(`nodos: ${hello.nodoId} conectado (${hello.capacidades.join(', ')})`);
  }

  /** Revocar el dispositivo corta su sesión de nodo, no solo el próximo login. */
  #exigirDispositivoVivo(sesion: SesionNodo): void {
    if (!sesion.dispositivoId || !this.#dispositivos) return;
    const dispositivo = this.#dispositivos.list().find((d) => d.id === sesion.dispositivoId);
    if (!dispositivo || dispositivo.revokedAt !== null) {
      if (sesion.grantId) this.#pairing.revocar(sesion.grantId);
      throw new ErrorNodo('grant-revocado', 'El dispositivo fue revocado: sesión cortada.');
    }
  }

  #entregar(sesion: SesionNodo, invocacion: InvocacionNodo, signal: AbortSignal): Promise<unknown> {
    this.#exigirDispositivoVivo(sesion);
    if (sesion.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new ErrorNodo('nodo-no-disponible', 'El nodo no está conectado.'));
    }
    return new Promise<unknown>((resolve, reject) => {
      const alAbortar = () => {
        sesion.pendientes.delete(invocacion.invocacionId);
        reject(new ErrorNodo('timeout', 'Invocación abortada por plazo.'));
      };
      if (signal.aborted) {
        alAbortar();
        return;
      }
      signal.addEventListener('abort', alAbortar, { once: true });
      sesion.pendientes.set(invocacion.invocacionId, {
        resolver: (datos) => {
          signal.removeEventListener('abort', alAbortar);
          resolve(datos);
        },
        rechazar: (error) => {
          signal.removeEventListener('abort', alAbortar);
          reject(error);
        },
      });
      this.#enviar(sesion, { ...invocacion });
    });
  }
}
