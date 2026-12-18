/**
 * Registro validado de plugins y bindings canal/cuenta/peer → agente.
 *
 * El registro es la única puerta: un plugin entra solo con manifiesto válido
 * (ver manifiesto.ts), un id no se repite, y el ciclo de vida es una máquina
 * de estados explícita — registrado → inicializado → activo → detenido, con
 * error como estado terminal hasta desregistrar. Nada enruta mensajes a un
 * plugin que no esté activo.
 *
 * Los bindings deciden qué agente atiende cada conversación, estilo
 * OpenClaw: canal + cuenta + peer. La resolución es determinista y falla
 * cerrada: gana el binding más específico, la prioridad desempata, y una
 * ambigüedad real (misma especificidad y prioridad, agentes distintos) no
 * enruta a nadie en vez de elegir al azar.
 */
import {
  type CapacidadPlugin,
  type ManifiestoPlugin,
  type TipoPeer,
  validarManifiesto,
} from './manifiesto.js';

export type EstadoPlugin = 'registrado' | 'inicializado' | 'activo' | 'detenido' | 'error';

export interface ContextoPlugin {
  manifiesto: ManifiestoPlugin;
  /** Capacidades concedidas de verdad (subconjunto de las declaradas). */
  concedidas: ReadonlySet<CapacidadPlugin>;
  log: (mensaje: string) => void;
}

/** Ganchos de ciclo de vida que implementa un plugin. Todos opcionales. */
export interface CicloVidaPlugin {
  inicializar?: (ctx: ContextoPlugin) => void | Promise<void>;
  activar?: (ctx: ContextoPlugin) => void | Promise<void>;
  detener?: (ctx: ContextoPlugin) => void | Promise<void>;
}

export interface PluginRegistrado {
  manifiesto: ManifiestoPlugin;
  estado: EstadoPlugin;
  concedidas: ReadonlySet<CapacidadPlugin>;
  ultimoError?: string;
}

export class ErrorRegistro extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorRegistro';
  }
}

interface Entrada {
  manifiesto: ManifiestoPlugin;
  ciclo: CicloVidaPlugin;
  estado: EstadoPlugin;
  concedidas: Set<CapacidadPlugin>;
  ultimoError?: string;
}

export interface OpcionesRegistro {
  /** Sandbox disponible en esta máquina; sin él no se activa quien lo exige. */
  sandboxDisponible?: boolean;
  log?: (mensaje: string) => void;
}

export class RegistroPlugins {
  readonly #entradas = new Map<string, Entrada>();
  readonly #sandboxDisponible: boolean;
  readonly #log: (mensaje: string) => void;

  constructor(opciones: OpcionesRegistro = {}) {
    this.#sandboxDisponible = opciones.sandboxDisponible ?? false;
    this.#log = opciones.log ?? (() => {});
  }

  /**
   * Registra un plugin desde su manifiesto crudo. `concedidas` permite dar
   * menos de lo declarado (nunca más): pedir una capacidad no declarada es
   * error, no una concesión silenciosa.
   */
  registrar(
    manifiestoCrudo: unknown,
    ciclo: CicloVidaPlugin = {},
    concedidas?: Iterable<CapacidadPlugin>,
  ): PluginRegistrado {
    const resultado = validarManifiesto(manifiestoCrudo);
    if (!resultado.ok) {
      throw new ErrorRegistro(`manifiesto rechazado: ${resultado.errores.join('; ')}`);
    }
    const manifiesto = resultado.valor;
    if (this.#entradas.has(manifiesto.id)) {
      throw new ErrorRegistro(`el plugin «${manifiesto.id}» ya está registrado`);
    }
    // Un canal, un plugin: dos adaptadores del mismo canal se pelean por la
    // misma sesión. Las cuentas se separan con bindings, no con plugins.
    if (manifiesto.canal) {
      for (const otra of this.#entradas.values()) {
        if (otra.manifiesto.canal?.id === manifiesto.canal.id) {
          throw new ErrorRegistro(
            `el canal «${manifiesto.canal.id}» ya lo aporta «${otra.manifiesto.id}»`,
          );
        }
      }
    }
    const concedidasSet = new Set<CapacidadPlugin>(concedidas ?? manifiesto.capacidades);
    for (const cap of concedidasSet) {
      if (!manifiesto.capacidades.includes(cap)) {
        throw new ErrorRegistro(
          `capacidad «${cap}» no declarada en el manifiesto de «${manifiesto.id}»`,
        );
      }
    }
    const entrada: Entrada = {
      manifiesto,
      ciclo,
      estado: 'registrado',
      concedidas: concedidasSet,
    };
    this.#entradas.set(manifiesto.id, entrada);
    this.#log(`plugin registrado: ${manifiesto.id}@${manifiesto.version}`);
    return this.#vista(entrada);
  }

  obtener(id: string): PluginRegistrado | undefined {
    const entrada = this.#entradas.get(id);
    return entrada ? this.#vista(entrada) : undefined;
  }

  listar(): PluginRegistrado[] {
    return [...this.#entradas.values()].map((e) => this.#vista(e));
  }

  /** Plugin activo que aporta un canal, si lo hay. Sin activo no hay ruta. */
  pluginActivoDeCanal(canalId: string): PluginRegistrado | undefined {
    for (const entrada of this.#entradas.values()) {
      if (entrada.manifiesto.canal?.id === canalId && entrada.estado === 'activo') {
        return this.#vista(entrada);
      }
    }
    return undefined;
  }

  async inicializar(id: string): Promise<PluginRegistrado> {
    const entrada = this.#exigir(id);
    if (entrada.estado === 'inicializado' || entrada.estado === 'activo') {
      return this.#vista(entrada);
    }
    if (entrada.estado === 'error') {
      throw new ErrorRegistro(`«${id}» está en error; desregístralo antes de reintentar`);
    }
    await this.#ejecutar(entrada, 'inicializar', 'inicializado');
    return this.#vista(entrada);
  }

  async activar(id: string): Promise<PluginRegistrado> {
    const entrada = this.#exigir(id);
    if (entrada.estado === 'activo') return this.#vista(entrada);
    if (entrada.manifiesto.requiereSandbox && !this.#sandboxDisponible) {
      throw new ErrorRegistro(
        `«${id}» exige sandbox y no hay sandbox disponible; no se activa sin él`,
      );
    }
    if (entrada.estado === 'registrado' || entrada.estado === 'detenido') {
      await this.inicializar(id);
    }
    await this.#ejecutar(entrada, 'activar', 'activo');
    return this.#vista(entrada);
  }

  async detener(id: string): Promise<PluginRegistrado> {
    const entrada = this.#exigir(id);
    if (entrada.estado === 'detenido' || entrada.estado === 'registrado') {
      entrada.estado = 'detenido';
      return this.#vista(entrada);
    }
    // Detener no puede fallar hacia fuera: si el gancho explota, el plugin
    // queda detenido igual y el error se apunta. Un plugin que no se deja
    // parar es peor que uno parado con nota.
    try {
      await entrada.ciclo.detener?.(this.#contexto(entrada));
    } catch (error) {
      entrada.ultimoError = mensajeDe(error);
      this.#log(`error deteniendo ${id}: ${entrada.ultimoError}`);
    }
    entrada.estado = 'detenido';
    return this.#vista(entrada);
  }

  async detenerTodos(): Promise<void> {
    for (const id of [...this.#entradas.keys()].reverse()) {
      await this.detener(id);
    }
  }

  /** Solo se desregistra parado o en error: nunca con el canal vivo. */
  desregistrar(id: string): void {
    const entrada = this.#exigir(id);
    if (entrada.estado === 'activo' || entrada.estado === 'inicializado') {
      throw new ErrorRegistro(`detén «${id}» antes de desregistrarlo`);
    }
    this.#entradas.delete(id);
  }

  #exigir(id: string): Entrada {
    const entrada = this.#entradas.get(id);
    if (!entrada) throw new ErrorRegistro(`plugin «${id}» no registrado`);
    return entrada;
  }

  async #ejecutar(
    entrada: Entrada,
    gancho: 'inicializar' | 'activar',
    destino: EstadoPlugin,
  ): Promise<void> {
    try {
      await entrada.ciclo[gancho]?.(this.#contexto(entrada));
      entrada.estado = destino;
      delete entrada.ultimoError;
      this.#log(`plugin ${entrada.manifiesto.id}: ${destino}`);
    } catch (error) {
      entrada.estado = 'error';
      entrada.ultimoError = mensajeDe(error);
      throw new ErrorRegistro(
        `«${entrada.manifiesto.id}» falló al ${gancho}: ${entrada.ultimoError}`,
      );
    }
  }

  #contexto(entrada: Entrada): ContextoPlugin {
    return {
      manifiesto: entrada.manifiesto,
      concedidas: entrada.concedidas,
      log: (mensaje) => this.#log(`[${entrada.manifiesto.id}] ${mensaje}`),
    };
  }

  #vista(entrada: Entrada): PluginRegistrado {
    return {
      manifiesto: entrada.manifiesto,
      estado: entrada.estado,
      concedidas: new Set(entrada.concedidas),
      ...(entrada.ultimoError ? { ultimoError: entrada.ultimoError } : {}),
    };
  }
}

function mensajeDe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/* ------------------------------------------------------------------ */
/* Bindings canal/cuenta/peer → agente                                 */
/* ------------------------------------------------------------------ */

export interface BindingAgente {
  id: string;
  /** Canal concreto o «*» para todos los canales. */
  canal: string;
  /** Cuenta concreta o «*» para todas las cuentas del canal. */
  cuentaId: string;
  /** Peer concreto; ausente = cualquier peer (de ese tipo, si se fija). */
  peerId?: string;
  peerTipo?: TipoPeer;
  agenteId: string;
  /** Desempate entre bindings igual de específicos. Mayor gana. */
  prioridad?: number;
  habilitado?: boolean;
}

export interface DestinoMensaje {
  canal: string;
  cuentaId: string;
  peerId: string;
  peerTipo: TipoPeer;
}

export type ResolucionBinding =
  | { ok: true; agenteId: string; binding: BindingAgente }
  | { ok: false; motivo: 'sin-binding' | 'ambiguo'; detalle: string };

const ID_BINDING_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;
// Los peer de grupo de Telegram son negativos (-100123…): se admite el signo.
const ID_PEER_RE = /^-?[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

function especificidad(binding: BindingAgente): number {
  // Pesos lexicográficos (peer > cuenta > tipo > canal): es la ÚNICA
  // resolución de bindings del proceso; multiagente delega aquí.
  let puntos = 0;
  if (binding.peerId !== undefined) puntos += 8;
  if (binding.cuentaId !== '*') puntos += 4;
  if (binding.peerTipo !== undefined) puntos += 2;
  if (binding.canal !== '*') puntos += 1;
  return puntos;
}

export class BindingsAgente {
  readonly #bindings = new Map<string, BindingAgente>();

  anadir(binding: BindingAgente): BindingAgente {
    const errores: string[] = [];
    if (!ID_BINDING_RE.test(binding.id)) errores.push('id de binding no válido');
    if (binding.canal !== '*' && !ID_BINDING_RE.test(binding.canal))
      errores.push('canal no válido');
    if (binding.cuentaId !== '*' && !ID_BINDING_RE.test(binding.cuentaId)) {
      errores.push('cuentaId no válido');
    }
    if (binding.peerId !== undefined && !ID_PEER_RE.test(binding.peerId)) {
      errores.push('peerId no válido');
    }
    if (!ID_BINDING_RE.test(binding.agenteId)) errores.push('agenteId no válido');
    if (
      binding.prioridad !== undefined &&
      (!Number.isInteger(binding.prioridad) || Math.abs(binding.prioridad) > 1000)
    ) {
      errores.push('prioridad debe ser un entero entre -1000 y 1000');
    }
    if (errores.length > 0) throw new ErrorRegistro(`binding rechazado: ${errores.join('; ')}`);
    if (this.#bindings.has(binding.id)) {
      throw new ErrorRegistro(`el binding «${binding.id}» ya existe`);
    }
    const copia: BindingAgente = { habilitado: true, prioridad: 0, ...binding };
    this.#bindings.set(binding.id, copia);
    return copia;
  }

  quitar(id: string): boolean {
    return this.#bindings.delete(id);
  }

  listar(): BindingAgente[] {
    return [...this.#bindings.values()];
  }

  /**
   * Qué agente atiende este destino. Solo bindings habilitados del canal;
   * gana el más específico (peer > cuenta > tipo de peer), la prioridad
   * desempata y la ambigüedad restante falla cerrada.
   */
  resolver(destino: DestinoMensaje): ResolucionBinding {
    const candidatos = [...this.#bindings.values()].filter(
      (b) =>
        b.habilitado !== false &&
        (b.canal === '*' || b.canal === destino.canal) &&
        (b.cuentaId === '*' || b.cuentaId === destino.cuentaId) &&
        (b.peerId === undefined || b.peerId === destino.peerId) &&
        (b.peerTipo === undefined || b.peerTipo === destino.peerTipo),
    );
    if (candidatos.length === 0) {
      return {
        ok: false,
        motivo: 'sin-binding',
        detalle: `ningún binding para ${destino.canal}/${destino.cuentaId}/${destino.peerId}`,
      };
    }
    candidatos.sort(
      (a, b) => especificidad(b) - especificidad(a) || (b.prioridad ?? 0) - (a.prioridad ?? 0),
    );
    const [ganador, segundo] = candidatos;
    if (!ganador) {
      return { ok: false, motivo: 'sin-binding', detalle: 'sin candidatos' };
    }
    if (
      segundo &&
      especificidad(segundo) === especificidad(ganador) &&
      (segundo.prioridad ?? 0) === (ganador.prioridad ?? 0) &&
      segundo.agenteId !== ganador.agenteId
    ) {
      return {
        ok: false,
        motivo: 'ambiguo',
        detalle:
          `bindings «${ganador.id}» y «${segundo.id}» empatan para ` +
          `${destino.canal}/${destino.cuentaId}/${destino.peerId} con agentes distintos`,
      };
    }
    return { ok: true, agenteId: ganador.agenteId, binding: ganador };
  }
}
