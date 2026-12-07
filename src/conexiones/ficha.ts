import { randomUUID } from 'node:crypto';

/**
 * /conexiones, pieza 1: fichas de cuentas conectadas, estados y la puerta de
 * alcance. Sin red y sin Telegram: los tokens viven detrás de `TokenStore`
 * (en producción, el vault local) y esta capa solo guarda un identificador.
 *
 * Reglas que esta pieza hace cumplir (cada una con test y mutante):
 * - v1 es solo lectura: no se puede conceder ningún alcance de escritura.
 * - el alcance de la ficha se comprueba en CADA llamada, además del proveedor;
 * - solo una ficha `conectada` puede sacar su token;
 * - ni el token ni nada derivado de él llega al registro de uso, a la ficha
 *   ni a los errores.
 */
export type Conector = 'github' | 'gmail' | 'calendario';
export const CONECTORES: readonly Conector[] = ['github', 'gmail', 'calendario'];

export type Estado = 'no_conectada' | 'pendiente' | 'conectada' | 'caducada' | 'revocada';
export type Accion = 'leer' | 'escribir';

export interface Ficha {
  id: string;
  conector: Conector;
  /** Etiqueta pública de la cuenta (p. ej. un correo). Nunca un secreto. */
  cuenta: string;
  estado: Estado;
  alcances: Accion[];
  /** Recursos elegidos uno a uno (p. ej. `dueño/repo`). Vacío = sin restricción de recurso. */
  recursos: string[];
  conectadaEn: number | null;
  ultimoUso: number | null;
}

export interface UsoRegistro {
  at: number;
  ficha: string;
  accion: Accion;
  recurso: string | null;
  motivo: string;
  ok: boolean;
}

export interface TokenStore {
  get(clave: string): Promise<string | undefined>;
  set(clave: string, valor: string): Promise<void>;
  delete(clave: string): Promise<boolean>;
}

/** Una plaza reservada en el tope horario; se identifica por objeto, no por la hora. */
interface Plaza {
  t: number;
}

export class ConexionDenegada extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ConexionDenegada';
  }
}

export const LECTURAS_POR_HORA = 60;
export const USO_MAX = 200;
const ID_VALIDO = /^[a-z0-9-]{1,40}$/;

export function claveToken(id: string): string {
  if (!ID_VALIDO.test(id)) throw new ConexionDenegada('Identificador de conexión no válido.');
  return `conexion:${id}:token`;
}

export interface RegistroDeps {
  tokens: TokenStore;
  now?: () => number;
  newId?: () => string;
}

export class RegistroConexiones {
  readonly #fichas = new Map<string, Ficha>();
  readonly #uso: UsoRegistro[] = [];
  readonly #lecturas = new Map<Conector, Plaza[]>(CONECTORES.map((c) => [c, []]));
  readonly #tokens: TokenStore;
  readonly #now: () => number;
  readonly #newId: () => string;

  constructor(deps: RegistroDeps) {
    this.#tokens = deps.tokens;
    this.#now = deps.now ?? Date.now;
    this.#newId = deps.newId ?? (() => randomUUID().slice(0, 12));
  }

  /** Nueva ficha: queda `pendiente` hasta que Nico autorice y confirme. */
  crear(conector: Conector, cuenta: string): Ficha {
    if (!CONECTORES.includes(conector)) throw new ConexionDenegada('Conector desconocido.');
    const ficha: Ficha = {
      id: this.#newId(),
      conector,
      cuenta: cuenta.trim(),
      estado: 'pendiente',
      alcances: [],
      recursos: [],
      conectadaEn: null,
      ultimoUso: null,
    };
    claveToken(ficha.id);
    if (this.#fichas.has(ficha.id)) throw new ConexionDenegada('Identificador repetido.');
    this.#fichas.set(ficha.id, ficha);
    return this.ver(ficha.id) as Ficha;
  }

  ver(id: string): Ficha | undefined {
    const f = this.#fichas.get(id);
    return f ? { ...f, alcances: [...f.alcances], recursos: [...f.recursos] } : undefined;
  }

  listar(): Ficha[] {
    return [...this.#fichas.keys()].map((id) => this.ver(id) as Ficha);
  }

  /** Confirmación de Nico: guarda el token y deja la ficha `conectada` con ese alcance exacto. */
  async confirmar(
    id: string,
    o: { alcances: readonly Accion[]; recursos?: readonly string[]; token: string },
  ): Promise<Ficha> {
    const f = this.#ficha(id);
    if (f.estado !== 'pendiente') {
      throw new ConexionDenegada(`La conexión está «${f.estado}»: no se puede confirmar.`);
    }
    if (o.alcances.length === 0) throw new ConexionDenegada('Falta el alcance que se concede.');
    if (o.alcances.some((a) => a !== 'leer')) {
      throw new ConexionDenegada('En esta versión las conexiones son solo de lectura.');
    }
    if (o.token === '') throw new ConexionDenegada('Falta el token.');
    await this.#tokens.set(claveToken(id), o.token);
    f.alcances = [...new Set(o.alcances)];
    f.recursos = [...new Set((o.recursos ?? []).map((r) => r.trim()).filter((r) => r !== ''))];
    f.estado = 'conectada';
    f.conectadaEn = this.#now();
    return this.ver(id) as Ficha;
  }

  /** Token inválido o revocado desde el proveedor (401): pasa a `caducada`, sin reintentar. */
  marcarCaducada(id: string): void {
    const f = this.#ficha(id);
    if (f.estado === 'conectada') f.estado = 'caducada';
  }

  /**
   * Única vía para usar un token: comprueba estado, alcance, recurso y límite horario,
   * anota el uso (sin token) y ejecuta `fn`. Si `fn` falla, el error sale sin el token.
   */
  async conToken<T>(
    id: string,
    o: { accion: Accion; recurso?: string; motivo: string },
    fn: (token: string) => Promise<T>,
  ): Promise<T> {
    const f = this.#ficha(id);
    const recurso = o.recurso ?? null;
    const negar = (texto: string): never => {
      this.#anotar(f, o.accion, recurso, o.motivo, false);
      throw new ConexionDenegada(texto);
    };
    if (f.estado !== 'conectada') negar(`La conexión está «${f.estado}»: no se usa.`);
    if (!f.alcances.includes(o.accion)) negar(`La conexión no tiene permiso para ${o.accion}.`);
    if (f.recursos.length > 0 && (recurso === null || !f.recursos.includes(recurso))) {
      negar('Ese recurso no está entre los elegidos para esta conexión.');
    }
    // Se reserva el cupo YA (sin await de por medio): dos llamadas concurrentes no pueden pasar
    // las dos con una sola plaza libre. Si luego no hay token, la plaza se devuelve.
    const reserva = this.#reservarCupo(f.conector);
    if (reserva === null) negar('Demasiadas lecturas esta hora; espera un poco.');
    const token = await this.#tokens.get(claveToken(id));
    if (token === undefined || token === '') {
      this.#devolverCupo(f.conector, reserva as Plaza);
      f.estado = 'caducada';
      return negar('No hay token guardado: hay que reconectar.');
    }
    this.#anotar(f, o.accion, recurso, o.motivo, true);
    try {
      return await fn(token);
    } catch (e) {
      const texto = e instanceof Error ? e.message : String(e);
      throw new Error(texto.split(token).join('[oculto]'));
    }
  }

  usos(): UsoRegistro[] {
    return this.#uso.map((u) => ({ ...u }));
  }

  #ficha(id: string): Ficha {
    const f = this.#fichas.get(id);
    if (!f) throw new ConexionDenegada('No existe esa conexión.');
    return f;
  }

  /** Lecturas del conector dentro de la última hora (una a justo 3_600_000 ms ya no cuenta). */
  #recientes(conector: Conector): Plaza[] {
    const ahora = this.#now();
    return (this.#lecturas.get(conector) as Plaza[]).filter((p) => ahora - p.t < 3_600_000);
  }

  /** Reserva una plaza de la última hora de forma síncrona; devuelve la plaza o null si no hay. */
  #reservarCupo(conector: Conector): Plaza | null {
    const recientes = this.#recientes(conector);
    if (recientes.length >= LECTURAS_POR_HORA) {
      this.#lecturas.set(conector, recientes);
      return null;
    }
    const plaza = { t: this.#now() };
    recientes.push(plaza);
    this.#lecturas.set(conector, recientes);
    return plaza;
  }

  /** Devuelve una plaza reservada que al final no se usó (la lectura no llegó a salir). */
  #devolverCupo(conector: Conector, plaza: Plaza): void {
    this.#lecturas.set(
      conector,
      (this.#lecturas.get(conector) as Plaza[]).filter((p) => p !== plaza),
    );
  }

  #anotar(f: Ficha, accion: Accion, recurso: string | null, motivo: string, ok: boolean): void {
    const at = this.#now();
    if (ok) f.ultimoUso = at;
    this.#uso.push({ at, ficha: f.id, accion, recurso, motivo, ok });
    if (this.#uso.length > USO_MAX) this.#uso.splice(0, this.#uso.length - USO_MAX);
  }
}

/** TokenStore sobre las funciones del vault local (`vaultGet`/`vaultSet`/`vaultDelete`). */
export function vaultTokenStore(v: {
  vaultGet: (k: string) => Promise<string | undefined>;
  vaultSet: (k: string, val: string) => Promise<void>;
  vaultDelete: (k: string) => Promise<boolean>;
}): TokenStore {
  return {
    get: (k) => v.vaultGet(k),
    set: (k, val) => v.vaultSet(k, val),
    delete: (k) => v.vaultDelete(k),
  };
}
