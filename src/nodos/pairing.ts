/**
 * Pairing de nodos: el dueño genera un código corto, el aparato lo canjea
 * una vez y recibe un grant de sesión con scopes concretos.
 *
 * Reglas, en orden:
 * 1. **El código no se guarda en claro.** En memoria solo va su hash SHA-256
 *    con sal por código; el código se enseña una vez al generarlo.
 * 2. **Caduca y se quema.** Cinco minutos por defecto (tope diez), un solo
 *    uso y cinco intentos fallidos: pasado eso hay que generar otro. Generar
 *    uno nuevo invalida el pendiente anterior (un solo pairing a la vez,
 *    como el registro de dispositivos).
 * 3. **Scopes de mínimo privilegio.** El dueño fija los scopes al generar el
 *    código; el nodo puede pedir menos al canjear (intersección), nunca más.
 *    Sin intersección no hay grant.
 * 4. **El grant también va hasheado.** El token de sesión se enseña una vez
 *    al canjear; aquí solo queda su hash. Caduca (24 h por defecto, tope
 *    7 días) y revocarlo es inmediato: el registro lo comprueba en cada
 *    invocación, no solo al registrar el nodo.
 * 5. **En memoria, a propósito.** Reiniciar el proceso quema códigos y
 *    grants: los nodos vuelven a emparejar. Es fail-closed; persistir grants
 *    exigiría guardarlos cifrados junto a la identidad del dispositivo y es
 *    un frente aparte (ver docs/openclaw-nodos-pairing.md).
 */

import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ErrorNodo,
  esIdNodoValido,
  esScopeNodo,
  type NombreComandoNodo,
  type ScopeNodo,
  scopesCubrenComando,
} from './protocolo.js';

/** Vida por defecto del código de pairing. */
export const PAIRING_NODO_TTL_MS = 5 * 60_000;
/** Tope duro de vida del código, aunque el llamante pida más. */
export const PAIRING_NODO_TTL_MAX_MS = 10 * 60_000;
/** Intentos de canje fallidos antes de quemar el código pendiente. */
export const PAIRING_NODO_MAX_INTENTOS = 5;
/** Vida por defecto del grant de sesión. */
export const GRANT_NODO_TTL_MS = 24 * 60 * 60_000;
/** Tope duro de vida del grant. */
export const GRANT_NODO_TTL_MAX_MS = 7 * 24 * 60 * 60_000;

// 32 símbolos sin ambiguos (sin 0/O ni 1/I/L): 8 símbolos = 40 bits, de
// sobra con caducidad de minutos y quema a los cinco intentos.
const ALFABETO_CODIGO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LONGITUD_CODIGO = 8;

const hash = (valor: string): string => createHash('sha256').update(valor, 'utf8').digest('hex');

function hashIgual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Normaliza lo tecleado: mayúsculas y sin guiones/espacios. */
export function normalizarCodigoPairing(codigo: string): string {
  return codigo.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function generarCodigo(): string {
  let crudo = '';
  for (let i = 0; i < LONGITUD_CODIGO; i++) {
    crudo += ALFABETO_CODIGO[randomInt(ALFABETO_CODIGO.length)];
  }
  return `${crudo.slice(0, 4)}-${crudo.slice(4)}`;
}

function validarScopes(scopes: readonly ScopeNodo[]): ScopeNodo[] {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new ErrorNodo('scope-invalido', 'Hace falta al menos un scope.');
  }
  const unicos: ScopeNodo[] = [];
  for (const scope of scopes) {
    if (!esScopeNodo(scope)) {
      throw new ErrorNodo('scope-invalido', `Scope desconocido: ${String(scope)}.`);
    }
    if (!unicos.includes(scope)) unicos.push(scope);
  }
  return unicos;
}

function ttlAcotado(pedido: number | undefined, defecto: number, maximo: number): number {
  if (pedido === undefined) return defecto;
  if (!Number.isFinite(pedido) || pedido <= 0) {
    throw new ErrorNodo('pairing-invalido', 'TTL de pairing/grant no válido.');
  }
  return Math.min(Math.floor(pedido), maximo);
}

export interface CodigoPairingNodo {
  /** Código corto para teclear/enseñar. Solo existe en esta respuesta. */
  codigo: string;
  scopes: ScopeNodo[];
  caducaEn: number;
}

export interface GrantNodo {
  grantId: string;
  nodoId: string;
  scopes: ScopeNodo[];
  creadoEn: number;
  caducaEn: number;
  revocadoEn: number | null;
}

export interface CanjePairingNodo {
  grant: GrantNodo;
  /** Token de sesión del nodo. Solo existe en esta respuesta. */
  token: string;
}

interface PairingPendiente {
  codigoHash: string;
  sal: string;
  scopes: ScopeNodo[];
  caducaEn: number;
  intentos: number;
  grantTtlMs: number;
}

interface GrantGuardado extends GrantNodo {
  tokenHash: string;
}

export interface OpcionesPairingNodos {
  /** Reloj inyectable para tests. */
  ahora?: () => number;
}

export class PairingNodos {
  readonly #ahora: () => number;
  #pendiente: PairingPendiente | null = null;
  readonly #grants = new Map<string, GrantGuardado>();

  constructor(opciones: OpcionesPairingNodos = {}) {
    this.#ahora = opciones.ahora ?? Date.now;
  }

  /**
   * Genera el código que el dueño enseña al aparato. Sustituye cualquier
   * código pendiente anterior. Los scopes son el techo del grant: el nodo
   * no podrá canjear más de lo que aquí se concede.
   */
  emitirCodigo(
    scopes: readonly ScopeNodo[],
    opciones: { ttlMs?: number; grantTtlMs?: number } = {},
  ): CodigoPairingNodo {
    const scopesValidos = validarScopes(scopes);
    const ttlMs = ttlAcotado(opciones.ttlMs, PAIRING_NODO_TTL_MS, PAIRING_NODO_TTL_MAX_MS);
    const grantTtlMs = ttlAcotado(opciones.grantTtlMs, GRANT_NODO_TTL_MS, GRANT_NODO_TTL_MAX_MS);
    const codigo = generarCodigo();
    const sal = randomBytes(16).toString('hex');
    const caducaEn = this.#ahora() + ttlMs;
    this.#pendiente = {
      codigoHash: hash(`${sal}:${normalizarCodigoPairing(codigo)}`),
      sal,
      scopes: scopesValidos,
      caducaEn,
      intentos: 0,
      grantTtlMs,
    };
    return { codigo, scopes: [...scopesValidos], caducaEn };
  }

  /**
   * Canjea el código por un grant ligado a `nodoId`. Si el nodo declara
   * `scopesSolicitados`, el grant es la intersección con lo emitido; pedir
   * de más no amplía nada y quedarse sin intersección deniega el canje.
   */
  canjear(
    codigo: string,
    nodoId: string,
    scopesSolicitados?: readonly ScopeNodo[],
  ): CanjePairingNodo {
    if (!esIdNodoValido(nodoId)) {
      throw new ErrorNodo('pairing-invalido', 'nodoId no válido para emparejar.');
    }
    const pendiente = this.#pendiente;
    if (!pendiente) {
      throw new ErrorNodo('pairing-invalido', 'No hay ningún código de pairing pendiente.');
    }
    const ahora = this.#ahora();
    if (ahora >= pendiente.caducaEn) {
      this.#pendiente = null;
      throw new ErrorNodo('pairing-caducado', 'El código de pairing ha caducado.');
    }
    const presentado = hash(`${pendiente.sal}:${normalizarCodigoPairing(String(codigo))}`);
    if (!hashIgual(presentado, pendiente.codigoHash)) {
      pendiente.intentos += 1;
      if (pendiente.intentos >= PAIRING_NODO_MAX_INTENTOS) {
        this.#pendiente = null;
        throw new ErrorNodo('pairing-quemado', 'Demasiados intentos: código quemado, genera otro.');
      }
      throw new ErrorNodo('pairing-invalido', 'Código de pairing incorrecto.');
    }
    // Código correcto: se quema antes de conceder nada (un solo uso aunque
    // la intersección de scopes acabe denegando el canje).
    this.#pendiente = null;
    let scopes = pendiente.scopes;
    if (scopesSolicitados !== undefined) {
      const solicitados = validarScopes(scopesSolicitados);
      scopes = pendiente.scopes.filter((s) => solicitados.includes(s));
      // Un scope de comando pedido bajo una capacidad emitida también vale:
      // pedir menos nunca necesita el permiso de pedir más.
      for (const s of solicitados) {
        if (
          s.includes('.') &&
          !scopes.includes(s) &&
          scopesCubrenComando(pendiente.scopes, s as NombreComandoNodo)
        ) {
          scopes.push(s);
        }
      }
      // Y al revés: pedir la capacidad entera cuando se emitió un comando
      // concreto concede solo ese comando, no la capacidad.
      for (const emitido of pendiente.scopes) {
        if (
          emitido.includes('.') &&
          !scopes.includes(emitido) &&
          solicitados.includes(emitido.split('.')[0] as ScopeNodo)
        ) {
          scopes.push(emitido);
        }
      }
      if (scopes.length === 0) {
        throw new ErrorNodo(
          'sin-scope',
          'Los scopes solicitados no intersectan con los concedidos.',
        );
      }
    }
    const token = randomBytes(32).toString('base64url');
    const grant: GrantGuardado = {
      grantId: randomUUID(),
      nodoId,
      scopes: [...scopes],
      creadoEn: ahora,
      caducaEn: ahora + pendiente.grantTtlMs,
      revocadoEn: null,
      tokenHash: hash(token),
    };
    this.#grants.set(grant.grantId, grant);
    return { grant: vistaGrant(grant), token };
  }

  /**
   * Concede un grant sin código porque la identidad ya se autenticó por la
   * otra puerta: el secreto persistente de `src/dispositivos/registro.ts`.
   * Es la unificación dispositivos+nodos: un solo aparato, una sola
   * identidad; el registro de dispositivos dice quién es y qué capacidades
   * aprobó el dueño, y este grant acota la sesión del nodo a los scopes que
   * el transporte derivó de esas capacidades. Quien llame aquí TIENE que
   * haber autenticado antes (secreto del dispositivo verificado); llamar
   * sin autenticar sería regalar un grant. El token devuelto es el mismo
   * tipo de sesión que el del canje por código y se guarda solo hasheado.
   */
  concederGrantAutenticado(
    nodoId: string,
    scopes: readonly ScopeNodo[],
    opciones: { grantTtlMs?: number } = {},
  ): CanjePairingNodo {
    if (!esIdNodoValido(nodoId)) {
      throw new ErrorNodo('pairing-invalido', 'nodoId no válido para conceder grant.');
    }
    const scopesValidos = validarScopes(scopes);
    const grantTtlMs = ttlAcotado(opciones.grantTtlMs, GRANT_NODO_TTL_MS, GRANT_NODO_TTL_MAX_MS);
    const ahora = this.#ahora();
    const token = randomBytes(32).toString('base64url');
    const grant: GrantGuardado = {
      grantId: randomUUID(),
      nodoId,
      scopes: scopesValidos,
      creadoEn: ahora,
      caducaEn: ahora + grantTtlMs,
      revocadoEn: null,
      tokenHash: hash(token),
    };
    this.#grants.set(grant.grantId, grant);
    return { grant: vistaGrant(grant), token };
  }

  /**
   * Comprueba el token de sesión que presenta un nodo al registrarse.
   * Devuelve el grant vigente o lanza con el motivo exacto.
   */
  verificarToken(token: string, nodoId: string): GrantNodo {
    const tokenHash = hash(String(token));
    for (const grant of this.#grants.values()) {
      if (!hashIgual(tokenHash, grant.tokenHash)) continue;
      if (grant.nodoId !== nodoId) {
        throw new ErrorNodo('grant-invalido', 'El token no pertenece a este nodo.');
      }
      return vistaGrant(this.#exigirVigente(grant));
    }
    throw new ErrorNodo('grant-invalido', 'Token de nodo desconocido.');
  }

  /**
   * ¿Este grant sigue vigente y cubre el comando? Lo pregunta el registro en
   * cada invocación: revocar o caducar corta también las sesiones ya
   * registradas, no solo los registros nuevos.
   */
  autorizarComando(grantId: string, nodoId: string, comando: NombreComandoNodo): GrantNodo {
    const grant = this.#grants.get(grantId);
    if (!grant || grant.nodoId !== nodoId) {
      throw new ErrorNodo('grant-invalido', 'Grant desconocido para este nodo.');
    }
    this.#exigirVigente(grant);
    if (!scopesCubrenComando(grant.scopes, comando)) {
      throw new ErrorNodo(
        'sin-scope',
        `El grant del nodo no cubre ${comando} (scopes: ${grant.scopes.join(', ')}).`,
      );
    }
    return vistaGrant(grant);
  }

  /** Revoca un grant. Idempotente: revocar dos veces no resucita nada. */
  revocar(grantId: string): boolean {
    const grant = this.#grants.get(grantId);
    if (!grant) return false;
    if (grant.revocadoEn === null) grant.revocadoEn = this.#ahora();
    return true;
  }

  /** Revoca todos los grants de un nodo (aparato perdido, prestado…). */
  revocarNodo(nodoId: string): number {
    let revocados = 0;
    for (const grant of this.#grants.values()) {
      if (grant.nodoId === nodoId && grant.revocadoEn === null && this.#ahora() < grant.caducaEn) {
        grant.revocadoEn = this.#ahora();
        revocados += 1;
      }
    }
    return revocados;
  }

  /** Grants conocidos, sin hashes ni tokens. */
  listarGrants(): GrantNodo[] {
    return [...this.#grants.values()].map(vistaGrant);
  }

  #exigirVigente(grant: GrantGuardado): GrantGuardado {
    if (grant.revocadoEn !== null) {
      throw new ErrorNodo('grant-revocado', 'El grant del nodo está revocado.');
    }
    if (this.#ahora() >= grant.caducaEn) {
      throw new ErrorNodo('grant-caducado', 'El grant del nodo ha caducado: vuelve a emparejar.');
    }
    return grant;
  }
}

function vistaGrant(grant: GrantGuardado): GrantNodo {
  const { tokenHash: _tokenHash, ...vista } = grant;
  return { ...vista, scopes: [...vista.scopes] };
}
