import { randomUUID } from 'node:crypto';
import { log } from '../log.js';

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
export type Conector = 'github' | 'gmail' | 'calendario' | 'drive' | 'mensajeria';
export const CONECTORES: readonly Conector[] = [
  'github',
  'gmail',
  'calendario',
  'drive',
  'mensajeria',
];

export type Estado = 'no_conectada' | 'pendiente' | 'conectada' | 'caducada' | 'revocada';

/** Resultado de revocar: qué pasó con el token local y con la revocación en el proveedor. */
export interface ResultadoRevocacion {
  id: string;
  /** false si el vault falló al borrar: la ficha queda `revocada` igualmente y no saca token. */
  tokenBorrado: boolean;
  proveedor: 'revocado' | 'fallo' | 'no_aplica' | 'sin_token' | 'ya_revocada';
}

/** Un fallo del proveedor con estado HTTP 401: el token ya no vale (caducado o revocado allí). */
export class ProveedorNoAutoriza extends Error {
  readonly status = 401;
  constructor(mensaje = 'El proveedor rechazó el token (401).') {
    super(mensaje);
    this.name = 'ProveedorNoAutoriza';
  }
}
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
  revocadaEn: number | null;
  /** true mientras la ficha está revocada pero el borrado del token local no se ha confirmado. */
  tokenSinBorrar: boolean;
  /**
   * Ficha vinculada al consentimiento OAuth de Google: NO guarda token propio
   * (el refresh vive solo en la bóveda Google); al leer, el access token se
   * resuelve en el momento vía `resolverVinculada` de `conToken`.
   */
  vinculada?: 'google_oauth';
}

/** Resuelve el access token vigente de una ficha vinculada; undefined = ya no hay consentimiento. */
export type ResolverVinculada = (conector: Conector) => Promise<string | undefined>;

export interface UsoRegistro {
  at: number;
  ficha: string;
  accion: Accion;
  recurso: string | null;
  motivo: string;
  ok: boolean;
}

// Contrato de persistencia (lo implementa persistencia.ts) y validación de
// usos, aquí para que ficha y persistencia no se importen en círculo
// (PR5, rotura de ciclos SCC). La fecha válida es la misma en ambos.
export const fechaValida = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Persistencia de las fichas de /conexiones. Guarda SOLO metadatos (id, conector, cuenta,
 * estado, alcances, recursos, fechas): jamás un token, que vive únicamente en el vault.
 * Sin esto, un reinicio borraba las fichas y dejaba tokens huérfanos en el vault.
 */
export interface PersistenciaFichas {
  /** Fichas guardadas, ya validadas. Un fichero ilegible se aparta y se arranca vacío. */
  cargar(): Ficha[];
  /** Escribe todas las fichas de forma atómica. Puede lanzar: quien llama decide. */
  guardar(fichas: readonly Ficha[]): void;
}

/** Dónde se guarda el historial de usos (sin tokens ni contenido de terceros). */
export interface PersistenciaUsos {
  cargar(): UsoRegistro[];
  guardar(usos: readonly UsoRegistro[]): void;
}

const RECURSO_VALIDO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MOTIVO_MAX = 120;

function sinControl(v: string): string {
  let out = '';
  for (const ch of v) {
    const c = ch.codePointAt(0) ?? 0;
    const raro =
      c <= 0x1f ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x2028 && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069);
    out += raro ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Un uso listo para guardar o mostrar: ficha con id válido, acción conocida, recurso solo si
 * tiene forma de «dueño/repo» (si no, se descarta), motivo en una línea y con tope. Devuelve
 * null si no vale. Nunca lleva un token ni texto largo de terceros.
 */
export function usoValido(raw: unknown): UsoRegistro | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const at = fechaValida(r.at);
  if (at === null) return null;
  if (typeof r.ficha !== 'string' || !ID_VALIDO.test(r.ficha)) return null;
  if (r.accion !== 'leer' && r.accion !== 'escribir') return null;
  if (typeof r.motivo !== 'string' || typeof r.ok !== 'boolean') return null;
  const recurso =
    typeof r.recurso === 'string' && RECURSO_VALIDO.test(r.recurso) ? r.recurso : null;
  return {
    at,
    ficha: r.ficha,
    accion: r.accion,
    recurso,
    motivo: sinControl(r.motivo).slice(0, MOTIVO_MAX),
    ok: r.ok,
  };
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
export const ID_VALIDO = /^[a-z0-9-]{1,40}$/;

export function claveToken(id: string): string {
  if (!ID_VALIDO.test(id)) throw new ConexionDenegada('Identificador de conexión no válido.');
  return `conexion:${id}:token`;
}

export interface RegistroDeps {
  tokens: TokenStore;
  now?: () => number;
  newId?: () => string;
  /** Revoca el token en el proveedor (GitHub, Google…). Opcional; sus fallos no impiden revocar en local. */
  revocarEnProveedor?: (conector: Conector, token: string) => Promise<void>;
  /** Dónde se guardan las fichas (solo metadatos, nunca tokens). Ausente = solo en memoria. */
  persistencia?: PersistenciaFichas;
  /** Dónde se guarda el historial de usos. Ausente = solo en memoria. */
  persistenciaUsos?: PersistenciaUsos;
}

export class RegistroConexiones {
  readonly #fichas = new Map<string, Ficha>();
  readonly #uso: UsoRegistro[] = [];
  readonly #lecturas = new Map<Conector, Plaza[]>(CONECTORES.map((c) => [c, []]));
  readonly #tokens: TokenStore;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #revocarEnProveedor: RegistroDeps['revocarEnProveedor'];
  readonly #persistencia: PersistenciaFichas | undefined;
  readonly #persistenciaUsos: PersistenciaUsos | undefined;

  constructor(deps: RegistroDeps) {
    this.#tokens = deps.tokens;
    this.#now = deps.now ?? Date.now;
    this.#newId = deps.newId ?? (() => randomUUID().slice(0, 12));
    this.#revocarEnProveedor = deps.revocarEnProveedor;
    this.#persistencia = deps.persistencia;
    for (const f of this.#persistencia?.cargar() ?? []) this.#fichas.set(f.id, f);
    this.#persistenciaUsos = deps.persistenciaUsos;
    this.#uso.push(...(this.#persistenciaUsos?.cargar() ?? []).slice(-USO_MAX));
  }

  /**
   * Otro proceso (`pa conexiones …`) puede añadir o revocar fichas. Para las ya conocidas
   * manda la memoria salvo una baja en disco: una ficha revocada nunca se reactiva al
   * actualizar el panel ni al guardar el último uso de un botón antiguo.
   */
  #absorber(): void {
    for (const f of this.#persistencia?.cargar() ?? []) {
      const actual = this.#fichas.get(f.id);
      if (!actual || (actual.estado !== 'revocada' && f.estado === 'revocada'))
        this.#fichas.set(f.id, f);
    }
  }

  /**
   * Guarda las fichas. Un fallo de disco no tumba la operación: se avisa en el log (sin datos).
   * LÍMITE DECLARADO: leer-absorber-escribir no es atómico entre procesos. Si el daemon y la CLI
   * guardan en el mismo instante, el último en renombrar gana y puede perder la ficha NUEVA del
   * otro (nunca un token: viven en el almacén). Se aceptó por ser una conexión manual y rara; el
   * siguiente `listar`/`ver` de quien la perdió no la recupera: habría que repetir `conectar`.
   */
  #guardar(): void {
    if (!this.#persistencia) return;
    try {
      this.#absorber();
      this.#persistencia.guardar([...this.#fichas.values()]);
    } catch (e) {
      log.warn('conexiones: no se pudieron guardar las fichas', {
        err: e instanceof Error ? e.message : String(e),
      });
    }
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
      revocadaEn: null,
      tokenSinBorrar: false,
    };
    claveToken(ficha.id);
    if (this.#fichas.has(ficha.id)) throw new ConexionDenegada('Identificador repetido.');
    this.#fichas.set(ficha.id, ficha);
    this.#guardar();
    return this.ver(ficha.id) as Ficha;
  }

  ver(id: string): Ficha | undefined {
    if (!this.#fichas.has(id)) this.#absorber();
    const f = this.#fichas.get(id);
    return f ? { ...f, alcances: [...f.alcances], recursos: [...f.recursos] } : undefined;
  }

  listar(): Ficha[] {
    this.#absorber();
    return [...this.#fichas.keys()].map((id) => this.ver(id) as Ficha);
  }

  /**
   * Para un botón de lectura ya entregado, comprueba también el estado del PC.
   * Una alta nueva, una baja o un cambio de cuenta no heredan la petición anterior.
   * No abre la bóveda ni otorga permisos a las fichas del disco.
   */
  mismaFichaDeLectura(previa: Ficha): boolean {
    const coincide = (f?: Ficha) =>
      !!f &&
      f.estado === 'conectada' &&
      f.alcances.includes('leer') &&
      f.conector === previa.conector &&
      f.cuenta === previa.cuenta &&
      f.vinculada === previa.vinculada &&
      f.conectadaEn === previa.conectadaEn &&
      f.recursos.length === previa.recursos.length &&
      f.recursos.every((r, i) => r === previa.recursos[i]);
    return (
      coincide(this.#fichas.get(previa.id)) &&
      (!this.#persistencia || coincide(this.#persistencia.cargar().find((f) => f.id === previa.id)))
    );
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
    delete f.vinculada;
    f.estado = 'conectada';
    f.conectadaEn = this.#now();
    this.#guardar();
    return this.ver(id) as Ficha;
  }

  /**
   * Confirmación de una ficha vinculada a Google OAuth (consentimiento ya dado
   * en el navegador del PC): queda `conectada` solo-lectura SIN guardar ningún
   * token en este registro. Solo Gmail/Calendario/Drive pueden vincularse.
   */
  confirmarVinculada(id: string): Ficha {
    const f = this.#ficha(id);
    if (f.estado !== 'pendiente') {
      throw new ConexionDenegada(`La conexión está «${f.estado}»: no se puede confirmar.`);
    }
    if (f.conector !== 'gmail' && f.conector !== 'calendario' && f.conector !== 'drive') {
      throw new ConexionDenegada('Ese conector no se vincula a Google OAuth.');
    }
    f.alcances = ['leer'];
    f.recursos = [];
    f.vinculada = 'google_oauth';
    f.estado = 'conectada';
    f.conectadaEn = this.#now();
    this.#guardar();
    return this.ver(id) as Ficha;
  }

  /** Token inválido o revocado desde el proveedor (401): pasa a `caducada`, sin reintentar. */
  marcarCaducada(id: string): void {
    const f = this.#ficha(id);
    if (f.estado === 'conectada') {
      f.estado = 'caducada';
      this.#guardar();
    }
  }

  /**
   * Revoca una conexión. Primero la ficha pasa a `revocada` (desde ese instante no sale ninguna
   * llamada), después se borra el token local y por último se intenta la revocación en el
   * proveedor. Un fallo en cualquiera de los dos últimos pasos no deshace el primero.
   */
  async revocar(id: string): Promise<ResultadoRevocacion> {
    const f = this.#ficha(id);
    const clave = claveToken(id);
    if (f.estado === 'revocada') {
      // Ya revocada: no se vuelve a avisar al proveedor, pero SÍ se reintenta borrar el token
      // (el primer borrado pudo fallar) y se devuelve el estado real, no un «todo bien» fijo.
      let borrado = true;
      try {
        await this.#tokens.delete(clave);
      } catch {
        borrado = false;
      }
      f.tokenSinBorrar = !borrado;
      this.#guardar();
      return { id, tokenBorrado: borrado, proveedor: 'ya_revocada' };
    }
    f.estado = 'revocada';
    f.alcances = [];
    f.recursos = [];
    // Hasta confirmar el borrado se da por sin borrar: si algo falla antes, el panel ofrece reintentar.
    f.tokenSinBorrar = true;
    f.revocadaEn = this.#now();
    this.#guardar();
    let token: string | undefined;
    try {
      token = await this.#tokens.get(clave);
    } catch {
      token = undefined;
    }
    let tokenBorrado = true;
    try {
      await this.#tokens.delete(clave);
    } catch {
      tokenBorrado = false;
    }
    f.tokenSinBorrar = !tokenBorrado;
    this.#guardar();
    // Vinculada a Google OAuth: no hay token propio que revocar aquí; el
    // consentimiento se revoca con «pa google desconectar» (lo dice quien llama).
    if (f.vinculada) return { id, tokenBorrado, proveedor: 'no_aplica' };
    if (token === undefined || token === '') return { id, tokenBorrado, proveedor: 'sin_token' };
    if (!this.#revocarEnProveedor) return { id, tokenBorrado, proveedor: 'no_aplica' };
    try {
      await this.#revocarEnProveedor(f.conector, token);
      return { id, tokenBorrado, proveedor: 'revocado' };
    } catch {
      return { id, tokenBorrado, proveedor: 'fallo' };
    }
  }

  /** Botón de pánico: revoca todas las fichas que no lo estén ya; una que falle no frena al resto. */
  async revocarTodo(): Promise<ResultadoRevocacion[]> {
    const out: ResultadoRevocacion[] = [];
    for (const id of [...this.#fichas.keys()]) {
      try {
        out.push(await this.revocar(id));
      } catch {
        out.push({ id, tokenBorrado: false, proveedor: 'fallo' });
      }
    }
    return out;
  }

  /**
   * Única vía para usar un token: comprueba estado, alcance, recurso y límite horario,
   * anota el uso (sin token) y ejecuta `fn`. Si `fn` falla, el error sale sin el token.
   */
  async conToken<T>(
    id: string,
    o: {
      accion: Accion;
      recurso?: string;
      motivo: string;
      /** Solo fichas vinculadas: resuelve el access token vigente (Google OAuth). */
      resolverVinculada?: ResolverVinculada;
    },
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
    let token: string | undefined;
    if (f.vinculada) {
      if (!o.resolverVinculada) {
        this.#devolverCupo(f.conector, reserva as Plaza);
        return negar(
          'Esta conexión va vinculada a Google OAuth y aquí no hay forma de resolver su token: no se lee nada.',
        );
      }
      try {
        token = await o.resolverVinculada(f.conector);
      } catch (e) {
        this.#devolverCupo(f.conector, reserva as Plaza);
        // Un denegada del resolver (p. ej. flag apagado) no caduca la ficha:
        // el consentimiento sigue ahí, solo está apagado el interruptor.
        if (e instanceof ConexionDenegada) return negar(e.message);
        throw e;
      }
      if (token === undefined || token === '') {
        this.#devolverCupo(f.conector, reserva as Plaza);
        f.estado = 'caducada';
        this.#guardar();
        return negar('Google ya no da token para esta conexión: hay que reconsentir en el PC.');
      }
    } else {
      token = await this.#tokens.get(claveToken(id));
      if (token === undefined || token === '') {
        this.#devolverCupo(f.conector, reserva as Plaza);
        f.estado = 'caducada';
        this.#guardar();
        return negar('No hay token guardado: hay que reconectar.');
      }
    }
    this.#anotar(f, o.accion, recurso, o.motivo, true);
    try {
      return await fn(token);
    } catch (e) {
      if (e instanceof ProveedorNoAutoriza || (e as { status?: unknown })?.status === 401) {
        // El token ya no vale: se descarta y la ficha deja de usarse; nada de reintentos en bucle.
        if (f.estado === 'conectada') f.estado = 'caducada';
        this.#guardar();
        if (!f.vinculada) await this.#tokens.delete(claveToken(id)).catch(() => false);
      }
      const texto = e instanceof Error ? e.message : String(e);
      throw new Error(texto.split(token).join('[oculto]'));
    }
  }

  usos(): UsoRegistro[] {
    return this.#uso.map((u) => ({ ...u }));
  }

  #ficha(id: string): Ficha {
    if (!this.#fichas.has(id)) this.#absorber();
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
    if (ok) {
      f.ultimoUso = at;
      this.#guardar();
    }
    // Lo que se anota (y se guarda) va siempre saneado: el recurso solo con forma dueño/repo y el
    // motivo en una línea con tope. Si no vale, se anota sin recurso, nunca se descarta el uso.
    const uso = usoValido({ at, ficha: f.id, accion, recurso, motivo, ok }) ?? {
      at,
      ficha: f.id,
      accion,
      recurso: null,
      motivo: '(motivo no válido)',
      ok,
    };
    this.#uso.push(uso);
    if (this.#uso.length > USO_MAX) this.#uso.splice(0, this.#uso.length - USO_MAX);
    try {
      this.#persistenciaUsos?.guardar(this.#uso);
    } catch (e) {
      log.warn('conexiones: no se pudo guardar el historial', {
        err: e instanceof Error ? e.message : String(e),
      });
    }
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
