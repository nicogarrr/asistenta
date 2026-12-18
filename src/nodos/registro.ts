/**
 * Registro de nodos en línea e invocación de comandos.
 *
 * Un nodo se registra con su hello + el token del grant que canjeó al
 * emparejar (pairing.ts) y un manejador que el transporte usa para
 * entregarle invocaciones. Invocar comprueba, en este orden y sin saltarse
 * ninguno:
 *
 * 1. El comando existe en el catálogo cerrado y los params son un objeto
 *    acotado (protocolo.ts).
 * 2. El nodo está registrado, anunció la capacidad del comando y su
 *    presencia no está caducada (heartbeat).
 * 3. El grant sigue vigente y cubre el comando (scopes): revocar o caducar
 *    corta también las sesiones ya registradas.
 * 4. Si el comando es sensible (catálogo) o el llamante lo escala, la Gate
 *    aprueba esa invocación exacta. **Fail-closed**: sin aprobador, con
 *    error del aprobador o con denegación, no se invoca nada.
 * 5. Idempotencia: la clave reserva antes de tocar el nodo. Repetir la
 *    misma invocación (misma clave, mismo comando y params) devuelve el
 *    resultado en curso o el ya obtenido sin re-ejecutar; la misma clave
 *    con otro contenido es conflicto. Un timeout también queda registrado:
 *    el resultado es desconocido y reintentar a ciegas podría duplicar el
 *    efecto (otra foto, otra notificación, otro envío).
 * 6. Timeout con AbortSignal: al vencer se aborta la entrega y la
 *    invocación devuelve `timeout`, aunque el nodo responda después.
 *
 * Sin transporte propio: el manejador inyectado es la costura con el cable
 * (WebSocket/Tailscale/BLE) y el aprobador inyectado es la costura con la
 * Gate del daemon. Este módulo no decide política de aprobación, solo la
 * exige donde el catálogo marca sensibilidad.
 */

import { createHash, randomUUID } from 'node:crypto';
import type { PairingNodos } from './pairing.js';
import {
  COMANDOS_NODO,
  ErrorNodo,
  esComandoNodo,
  type HelloNodo,
  jsonCanonicoNodo,
  type NombreComandoNodo,
  scopesCubrenCapacidad,
  VERSION_PROTOCOLO_NODOS,
  validarParamsNodo,
} from './protocolo.js';

/** Invocación tal como se entrega al nodo por el transporte. */
export interface InvocacionNodo {
  tipo: 'invoke';
  v: typeof VERSION_PROTOCOLO_NODOS;
  invocacionId: string;
  nodoId: string;
  comando: NombreComandoNodo;
  params: Record<string, unknown>;
  idempotencyKey: string;
  /** Plazo que el nodo tiene para responder, en ms desde la entrega. */
  timeoutMs: number;
}

/**
 * Entrega una invocación al nodo y devuelve su resultado. Debe respetar el
 * AbortSignal (timeout/revocación) en la medida que el transporte permita.
 */
export type ManejadorNodo = (invocacion: InvocacionNodo, signal: AbortSignal) => Promise<unknown>;

/** Lo que la Gate ve para decidir: la invocación exacta, sin atajos. */
export interface SolicitudGateNodo {
  nodoId: string;
  nombreNodo: string;
  comando: NombreComandoNodo;
  descripcion: string;
  params: Record<string, unknown>;
  idempotencyKey: string;
}

/**
 * Aprobador de la Gate para invocaciones sensibles. En el daemon se cablea
 * a la Gate real (cada invocación pregunta, ningún «Siempre» la cubre);
 * aquí solo se exige su veredicto y se deniega ante cualquier duda.
 */
export type AprobadorGateNodo = (solicitud: SolicitudGateNodo) => boolean | Promise<boolean>;

export interface NodoRegistrado {
  nodoId: string;
  nombre: string;
  plataforma: string;
  capacidades: HelloNodo['capacidades'];
  grantId: string;
  registradoEn: number;
  ultimoVistoEn: number;
}

export interface OpcionesRegistroNodos {
  pairing: PairingNodos;
  /** Sin aprobador, todo comando sensible se deniega (fail-closed). */
  aprobadorGate?: AprobadorGateNodo;
  /** Presencia: sin heartbeat en este plazo el nodo no acepta invocaciones. */
  presenciaTtlMs?: number;
  /** Cuánto se recuerda el resultado de una clave de idempotencia. */
  idempotenciaTtlMs?: number;
  /** Reloj inyectable para tests. */
  ahora?: () => number;
}

export interface PeticionInvocacionNodo {
  nodoId: string;
  comando: NombreComandoNodo;
  params?: Record<string, unknown>;
  /**
   * Clave de idempotencia obligatoria: quien invoca declara la identidad de
   * la acción para que un reintento no la duplique. Sin clave no se invoca.
   */
  idempotencyKey: string;
  timeoutMs?: number;
  /** Escala un comando normal a sensible (pasa por la Gate). Nunca rebaja. */
  sensible?: boolean;
}

export interface ResultadoInvocacionNodo {
  invocacionId: string;
  nodoId: string;
  comando: NombreComandoNodo;
  datos: unknown;
  /** true si salió de la reserva de idempotencia sin re-ejecutar. */
  repetida: boolean;
}

/** Timeout por defecto de una invocación. */
export const TIMEOUT_INVOCACION_NODO_MS = 15_000;
export const TIMEOUT_INVOCACION_NODO_MIN_MS = 100;
export const TIMEOUT_INVOCACION_NODO_MAX_MS = 120_000;
/** Presencia por defecto: heartbeat esperado cada ~15 s. */
export const PRESENCIA_NODO_TTL_MS = 45_000;
/** Memoria de idempotencia por defecto. */
export const IDEMPOTENCIA_NODO_TTL_MS = 10 * 60_000;

interface NodoInterno extends NodoRegistrado {
  manejador: ManejadorNodo;
}

interface ReservaIdempotencia {
  huella: string;
  creadaEn: number;
  promesa: Promise<ResultadoInvocacionNodo>;
  resolver: (resultado: ResultadoInvocacionNodo) => void;
  rechazar: (error: Error) => void;
  /** Resultado ya asentado, para devolver copia marcada como repetida. */
  asentada: { ok: true; resultado: ResultadoInvocacionNodo } | { ok: false; error: Error } | null;
}

export class RegistroNodos {
  readonly #pairing: PairingNodos;
  readonly #aprobadorGate: AprobadorGateNodo | undefined;
  readonly #presenciaTtlMs: number;
  readonly #idempotenciaTtlMs: number;
  readonly #ahora: () => number;
  readonly #nodos = new Map<string, NodoInterno>();
  readonly #reservas = new Map<string, ReservaIdempotencia>();

  constructor(opciones: OpcionesRegistroNodos) {
    this.#pairing = opciones.pairing;
    this.#aprobadorGate = opciones.aprobadorGate;
    this.#presenciaTtlMs = opciones.presenciaTtlMs ?? PRESENCIA_NODO_TTL_MS;
    this.#idempotenciaTtlMs = opciones.idempotenciaTtlMs ?? IDEMPOTENCIA_NODO_TTL_MS;
    this.#ahora = opciones.ahora ?? Date.now;
  }

  /**
   * Registra (o re-registra tras reconectar) un nodo. El token debe ser de
   * un grant vigente de ese nodo y los scopes deben cubrir cada capacidad
   * anunciada: anunciar cámara sin scope de cámara deniega el registro
   * entero, no lo recorta en silencio.
   */
  registrar(hello: HelloNodo, token: string, manejador: ManejadorNodo): NodoRegistrado {
    const grant = this.#pairing.verificarToken(token, hello.nodoId);
    for (const capacidad of hello.capacidades) {
      if (!scopesCubrenCapacidad(grant.scopes, capacidad)) {
        throw new ErrorNodo(
          'sin-scope',
          `El nodo anuncia ${capacidad} pero su grant solo cubre: ${grant.scopes.join(', ')}.`,
        );
      }
    }
    const ahora = this.#ahora();
    const nodo: NodoInterno = {
      nodoId: hello.nodoId,
      nombre: hello.nombre,
      plataforma: hello.plataforma,
      capacidades: [...hello.capacidades],
      grantId: grant.grantId,
      registradoEn: this.#nodos.get(hello.nodoId)?.registradoEn ?? ahora,
      ultimoVistoEn: ahora,
      manejador,
    };
    this.#nodos.set(hello.nodoId, nodo);
    return vistaNodo(nodo);
  }

  /** Marca presencia. Un heartbeat de un nodo no registrado no crea nada. */
  heartbeat(nodoId: string): boolean {
    const nodo = this.#nodos.get(nodoId);
    if (!nodo) return false;
    nodo.ultimoVistoEn = this.#ahora();
    return true;
  }

  /** Desregistra el nodo (desconexión). No revoca su grant. */
  desregistrar(nodoId: string): boolean {
    return this.#nodos.delete(nodoId);
  }

  /** Nodos registrados, con su presencia tal cual está. */
  listar(): NodoRegistrado[] {
    return [...this.#nodos.values()].map(vistaNodo);
  }

  /** ¿El nodo está registrado y con presencia vigente? */
  disponible(nodoId: string): boolean {
    const nodo = this.#nodos.get(nodoId);
    return nodo !== undefined && this.#ahora() - nodo.ultimoVistoEn <= this.#presenciaTtlMs;
  }

  /**
   * Invoca un comando en un nodo. Ver el orden de comprobaciones en la
   * cabecera del módulo; cualquier fallo previo a la entrega no consume la
   * clave de idempotencia (no hubo efecto que proteger), y todo fallo
   * posterior a la entrega sí la consume (el efecto es desconocido).
   */
  async invocar(peticion: PeticionInvocacionNodo): Promise<ResultadoInvocacionNodo> {
    if (!esComandoNodo(peticion.comando)) {
      throw new ErrorNodo(
        'comando-desconocido',
        `Comando desconocido: ${String(peticion.comando)}.`,
      );
    }
    const comando = peticion.comando;
    const params = validarParamsNodo(peticion.params);
    const clave = peticion.idempotencyKey?.trim();
    if (!clave || clave.length > 128) {
      throw new ErrorNodo(
        'params-invalidos',
        'La invocación exige una idempotencyKey de 1 a 128 caracteres.',
      );
    }
    const timeoutMs = validarTimeout(peticion.timeoutMs);
    const nodo = this.#nodoDisponible(peticion.nodoId);
    const definicion = COMANDOS_NODO[comando];
    if (!nodo.capacidades.includes(definicion.capacidad)) {
      throw new ErrorNodo(
        'capacidad-desconocida',
        `El nodo ${nodo.nodoId} no anuncia la capacidad ${definicion.capacidad}.`,
      );
    }
    // Grant vigente + scope, en cada invocación (revocar corta en caliente).
    this.#pairing.autorizarComando(nodo.grantId, nodo.nodoId, comando);

    const huella = createHash('sha256')
      .update(jsonCanonicoNodo({ comando, params }), 'utf8')
      .digest('hex');
    const claveReserva = `${nodo.nodoId}\n${clave}`;
    this.#podarReservas();
    const previa = this.#reservas.get(claveReserva);
    if (previa) {
      if (previa.huella !== huella) {
        throw new ErrorNodo(
          'idempotencia-conflicto',
          'Esa idempotencyKey ya se usó con otro comando/params en este nodo.',
        );
      }
      if (previa.asentada?.ok) return { ...previa.asentada.resultado, repetida: true };
      if (previa.asentada && !previa.asentada.ok) throw previa.asentada.error;
      const resultado = await previa.promesa;
      return { ...resultado, repetida: true };
    }

    // La reserva va antes que la Gate: dos invocaciones idénticas en
    // paralelo comparten una sola aprobación y una sola entrega. Si la
    // Gate deniega, la reserva se libera (no hubo efecto que proteger) y
    // quien esperaba recibe la misma denegación.
    let resolver!: (resultado: ResultadoInvocacionNodo) => void;
    let rechazar!: (error: Error) => void;
    const promesa = new Promise<ResultadoInvocacionNodo>((resolve, reject) => {
      resolver = resolve;
      rechazar = reject;
    });
    // Sin esperantes, un rechazo no debe contar como no manejado: el error
    // ya sale por el throw de abajo y queda en la reserva asentada.
    promesa.catch(() => undefined);
    const reserva: ReservaIdempotencia = {
      huella,
      creadaEn: this.#ahora(),
      promesa,
      resolver,
      rechazar,
      asentada: null,
    };
    this.#reservas.set(claveReserva, reserva);
    try {
      const sensible = definicion.sensible || peticion.sensible === true;
      if (sensible) await this.#exigirGate(nodo, comando, params, clave);
      const invocacion: InvocacionNodo = {
        tipo: 'invoke',
        v: VERSION_PROTOCOLO_NODOS,
        invocacionId: randomUUID(),
        nodoId: nodo.nodoId,
        comando,
        params,
        idempotencyKey: clave,
        timeoutMs,
      };
      const resultado = await this.#entregar(nodo, invocacion, timeoutMs);
      reserva.asentada = { ok: true, resultado };
      reserva.resolver(resultado);
      return resultado;
    } catch (error) {
      const fallo = error instanceof Error ? error : new Error(String(error));
      if (fallo instanceof ErrorNodo && fallo.codigo === 'gate-denegado') {
        if (this.#reservas.get(claveReserva) === reserva) this.#reservas.delete(claveReserva);
      } else {
        reserva.asentada = { ok: false, error: fallo };
      }
      reserva.rechazar(fallo);
      throw fallo;
    }
  }

  #nodoDisponible(nodoId: string): NodoInterno {
    const nodo = this.#nodos.get(nodoId);
    if (!nodo) {
      throw new ErrorNodo('nodo-no-registrado', `Nodo no registrado: ${nodoId}.`);
    }
    if (this.#ahora() - nodo.ultimoVistoEn > this.#presenciaTtlMs) {
      throw new ErrorNodo(
        'nodo-no-disponible',
        `El nodo ${nodoId} no da señales (heartbeat caducado).`,
      );
    }
    return nodo;
  }

  async #exigirGate(
    nodo: NodoInterno,
    comando: NombreComandoNodo,
    params: Record<string, unknown>,
    clave: string,
  ): Promise<void> {
    if (!this.#aprobadorGate) {
      throw new ErrorNodo(
        'gate-denegado',
        `${comando} es sensible y no hay Gate conectada: denegado.`,
      );
    }
    let aprobado: boolean;
    try {
      aprobado = await this.#aprobadorGate({
        nodoId: nodo.nodoId,
        nombreNodo: nodo.nombre,
        comando,
        descripcion: COMANDOS_NODO[comando].descripcion,
        params,
        idempotencyKey: clave,
      });
    } catch {
      // Un aprobador que explota no aprueba nada.
      throw new ErrorNodo('gate-denegado', `La Gate no pudo decidir ${comando}: denegado.`);
    }
    if (!aprobado) {
      throw new ErrorNodo('gate-denegado', `La Gate denegó ${comando} en ${nodo.nombre}.`);
    }
  }

  async #entregar(
    nodo: NodoInterno,
    invocacion: InvocacionNodo,
    timeoutMs: number,
  ): Promise<ResultadoInvocacionNodo> {
    const control = new AbortController();
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    const plazo = new Promise<never>((_resolve, reject) => {
      temporizador = setTimeout(() => {
        control.abort();
        reject(
          new ErrorNodo(
            'timeout',
            `${invocacion.comando} en ${nodo.nombre} no respondió en ${timeoutMs} ms; ` +
              'el resultado es desconocido, verifica antes de reintentar con otra clave.',
          ),
        );
      }, timeoutMs);
    });
    try {
      const datos = await Promise.race([
        Promise.resolve().then(() => nodo.manejador(invocacion, control.signal)),
        plazo,
      ]);
      nodo.ultimoVistoEn = this.#ahora();
      return {
        invocacionId: invocacion.invocacionId,
        nodoId: nodo.nodoId,
        comando: invocacion.comando,
        datos,
        repetida: false,
      };
    } catch (error) {
      if (error instanceof ErrorNodo) throw error;
      throw new ErrorNodo(
        'error-nodo',
        `El nodo ${nodo.nombre} falló en ${invocacion.comando}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    } finally {
      if (temporizador !== undefined) clearTimeout(temporizador);
    }
  }

  #podarReservas(): void {
    const limite = this.#ahora() - this.#idempotenciaTtlMs;
    for (const [clave, reserva] of this.#reservas) {
      if (reserva.asentada !== null && reserva.creadaEn < limite) {
        this.#reservas.delete(clave);
      }
    }
  }
}

function validarTimeout(pedido: number | undefined): number {
  if (pedido === undefined) return TIMEOUT_INVOCACION_NODO_MS;
  if (
    !Number.isFinite(pedido) ||
    pedido < TIMEOUT_INVOCACION_NODO_MIN_MS ||
    pedido > TIMEOUT_INVOCACION_NODO_MAX_MS
  ) {
    throw new ErrorNodo(
      'params-invalidos',
      `timeoutMs fuera de rango (${TIMEOUT_INVOCACION_NODO_MIN_MS}–${TIMEOUT_INVOCACION_NODO_MAX_MS}).`,
    );
  }
  return Math.floor(pedido);
}

function vistaNodo(nodo: NodoInterno): NodoRegistrado {
  const { manejador: _manejador, ...vista } = nodo;
  return { ...vista, capacidades: [...vista.capacidades] };
}
