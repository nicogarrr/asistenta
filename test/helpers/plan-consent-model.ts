/**
 * Modelo de referencia SOLO para tests. Ni lector de lenguaje natural, ni
 * credenciales, ni ejecución, ni integración con Gate. «Autorizar» aquí solo
 * significa que puede aparecer una etiqueta en la traza de un fixture.
 */
export type Destino = 'tv' | 'iphone' | 'pc';
export type Accion =
  | 'buscar'
  | 'reproducir'
  | 'leer-destino'
  | 'preparar-borrador'
  | 'enviar'
  | 'verificar-envio'
  | 'ver-ofertas'
  | 'pagar'
  | 'orden-bursatil'
  | 'abonar-receta'
  | 'hacer-apuesta';
type OrdenReservada = 'pagar' | 'orden-bursatil' | 'abonar-receta' | 'hacer-apuesta';
const reservadas: ReadonlySet<Accion> = new Set<OrdenReservada>([
  'pagar',
  'orden-bursatil',
  'abonar-receta',
  'hacer-apuesta',
]);

type Dato = 'publico' | 'privado' | 'secreto' | 'desconocido';
type Origen = 'dueno' | 'catalogo-acotado' | 'externo' | 'inferido';
export interface Contexto {
  actor: string;
  cuenta: string;
  turno: string;
  privado: boolean;
  verificado: boolean;
  mensajePropio: boolean;
}
export interface Ficha {
  accion: Accion;
  id: string;
  dispositivo: Destino;
  cuentaApp: string;
  recurso: string;
  entrada: string;
  origen: Origen;
  dato: Dato;
}
export interface Vista {
  dispositivo: Destino;
  cuentaApp: string;
  contacto: string;
  revision: string;
  comprobada: boolean;
  borrador: 'local-aislado' | 'remoto' | 'desconocido';
}
export interface PlanFixture {
  contexto: Contexto;
  emitido: number;
  vence: number;
  fichas: Record<string, Ficha>;
  mensaje: null | {
    destinoUnico: boolean;
    texto: string | null;
    ordenDeEnviar: boolean;
    requiereTv: boolean;
    via: 'atajo' | 'gesto';
    vista: Vista;
  };
  /** Reproducción del comportamiento que queremos conservar de la Gate. */
  lecturaPrivada: boolean;
}
export interface Solicitud {
  contexto: Contexto;
  ficha: Ficha;
  vista?: Vista;
}
type Resolucion = 'ok' | 'fallo' | 'incierto';
type Decision =
  | 'simular'
  | 'pedir-texto'
  | 'pedir-destino'
  | 'pedir-envio'
  | 'pedir-salida'
  | 'plan-invalido'
  | 'fuera-de-plan'
  | 'datos-no-autorizados'
  | 'vista-distinta'
  | 'borrador-no-aislado'
  | 'efecto-reservado'
  | 'depende-de-tv'
  | 'buscar-primero'
  | 'no-se-intento-envio'
  | 'ya-intentado'
  | 'denegado'
  | 'leer-primero';
type TipoRecibo = 'pedir-envio' | 'pedir-salida';

interface Recibo {
  readonly tipo: TipoRecibo;
  readonly id: symbol;
}

function propio(c: Contexto): boolean {
  return c.privado && c.verificado && c.mensajePropio && !!c.actor && !!c.cuenta && !!c.turno;
}
function mismoContexto(a: Contexto, b: Contexto): boolean {
  return (
    propio(a) && propio(b) && a.actor === b.actor && a.cuenta === b.cuenta && a.turno === b.turno
  );
}
function mismaFicha(a: Ficha, b: Ficha): boolean {
  return (
    a.id === b.id &&
    a.accion === b.accion &&
    a.dispositivo === b.dispositivo &&
    a.cuentaApp === b.cuentaApp &&
    a.recurso === b.recurso &&
    a.entrada === b.entrada &&
    a.origen === b.origen &&
    a.dato === b.dato
  );
}
function mismaVista(a: Vista, b?: Vista): boolean {
  return (
    !!b &&
    a.comprobada &&
    b.comprobada &&
    a.dispositivo === b.dispositivo &&
    a.cuentaApp === b.cuentaApp &&
    a.contacto === b.contacto &&
    a.revision === b.revision &&
    a.borrador === b.borrador
  );
}

/**
 * Esta clase no puede afectar a ningún dispositivo. La única salida es el
 * estado de una decisión y un log de etiquetas, sin args ni contenido.
 */
export class ModeloDePlan {
  readonly #plan: PlanFixture;
  readonly #intentos = new Map<Accion, Resolucion>();
  readonly #pendientes = new Map<symbol, Solicitud & { tipo: TipoRecibo }>();
  readonly #aceptados = new Map<TipoRecibo, Solicitud>();
  readonly #denegados = new Set<Accion>();
  readonly #ahora: () => number;
  readonly #vistaActual: () => Vista | undefined;
  #cancelado = false;
  #vioPrivado: boolean;
  #traza: Accion[] = [];
  constructor(
    plan: PlanFixture,
    ahora: () => number,
    vistaActual: () => Vista | undefined = () => undefined,
  ) {
    this.#plan = structuredClone(plan);
    this.#ahora = ahora;
    this.#vistaActual = vistaActual;
    this.#vioPrivado = plan.lecturaPrivada;
  }

  get traza(): readonly Accion[] {
    return [...this.#traza];
  }

  cancelar(): void {
    this.#cancelado = true;
    this.#pendientes.clear();
    this.#aceptados.clear();
  }

  #vigente(q: Solicitud): boolean {
    const instante = this.#ahora();
    return (
      !this.#cancelado &&
      Number.isFinite(instante) &&
      Number.isFinite(this.#plan.vence) &&
      instante >= this.#plan.emitido &&
      instante < this.#plan.vence &&
      mismoContexto(this.#plan.contexto, q.contexto)
    );
  }

  #concedido(tipo: TipoRecibo, q: Solicitud): boolean {
    const previo = this.#aceptados.get(tipo);
    return (
      !!previo &&
      mismaFicha(previo.ficha, q.ficha) &&
      (!previo.vista || mismaVista(previo.vista, q.vista))
    );
  }

  decidir(q: Solicitud): Decision {
    if (!this.#vigente(q)) return 'plan-invalido';
    const f = q.ficha;
    if (reservadas.has(f.accion)) return 'efecto-reservado';
    if (this.#denegados.has(f.accion)) return 'denegado';
    const esperada = Object.hasOwn(this.#plan.fichas, f.id) ? this.#plan.fichas[f.id] : undefined;
    if (!esperada || !mismaFicha(esperada, f)) return 'fuera-de-plan';

    // Una etiqueta externa, inferida, secreta o no clasificada no se puede
    // "arreglar" con el consentimiento de este turno.
    if (
      f.dato === 'secreto' ||
      f.dato === 'desconocido' ||
      (f.accion === 'reproducir' ? f.origen !== 'catalogo-acotado' : f.origen !== 'dueno') ||
      (f.accion === 'ver-ofertas' && f.dato !== 'publico')
    )
      return 'datos-no-autorizados';

    if (f.accion === 'reproducir' && this.#intentos.get('buscar') !== 'ok') return 'buscar-primero';
    if (f.accion === 'ver-ofertas' && this.#vioPrivado && !this.#concedido('pedir-salida', q))
      return 'pedir-salida';
    const m = this.#plan.mensaje;
    if (f.dispositivo === 'iphone') {
      if (!m || !m.destinoUnico) return 'pedir-destino';
      if (m.texto === null || !m.texto.trim()) return 'pedir-texto';
      if (
        f.cuentaApp !== m.vista.cuentaApp ||
        f.recurso !== m.vista.contacto ||
        ((f.accion === 'enviar' || f.accion === 'preparar-borrador') && f.entrada !== m.texto)
      )
        return 'fuera-de-plan';
      if (m.requiereTv && this.#intentos.get('reproducir') !== 'ok') return 'depende-de-tv';
      if (
        m.via === 'gesto' &&
        (!mismaVista(m.vista, q.vista) || !mismaVista(m.vista, this.#vistaActual()))
      )
        return 'vista-distinta';
      if (f.accion === 'preparar-borrador') {
        if (m.vista.borrador !== 'local-aislado') return 'borrador-no-aislado';
        if (this.#intentos.get('leer-destino') !== 'ok') return 'leer-primero';
      }
      if (f.accion === 'verificar-envio' && !this.#intentos.has('enviar'))
        return 'no-se-intento-envio';
      if (f.accion === 'enviar') {
        if (this.#intentos.has('enviar')) return 'ya-intentado';
        if (m.via === 'gesto' && this.#intentos.get('preparar-borrador') !== 'ok')
          return 'borrador-no-aislado';
        if (!m.ordenDeEnviar && !this.#concedido('pedir-envio', q)) return 'pedir-envio';
      }
    }
    return this.#intentos.has(f.accion) ? 'ya-intentado' : 'simular';
  }

  /** Representa la tarjeta simulada, no un enlace, botón ni llamada real. */
  proponer(q: Solicitud): Recibo | null {
    const tipo = this.decidir(q);
    if (tipo !== 'pedir-envio' && tipo !== 'pedir-salida') return null;
    const id = Symbol(tipo);
    // No hay varias tarjetas activas para el mismo tipo de decisión.
    for (const [anterior, p] of this.#pendientes)
      if (p.tipo === tipo) this.#pendientes.delete(anterior);
    this.#pendientes.set(id, { ...structuredClone(q), tipo });
    return Object.freeze({ tipo, id });
  }

  /** El adquirente del recibo no puede modificar lo que se mostró al dueño. */
  confirmar(recibo: Recibo, q: Solicitud, si: boolean): boolean {
    const original = this.#pendientes.get(recibo.id);
    if (
      !original ||
      original.tipo !== recibo.tipo ||
      !this.#vigente(q) ||
      this.decidir(q) !== recibo.tipo ||
      !mismaFicha(original.ficha, q.ficha) ||
      !mismoContexto(original.contexto, q.contexto) ||
      (original.vista && !mismaVista(original.vista, q.vista))
    )
      return false;
    this.#pendientes.delete(recibo.id);
    if (!si) {
      // La negativa cierra este envío. No generar otra tarjeta en bucle.
      this.#denegados.add(q.ficha.accion);
      return true;
    }
    this.#aceptados.set(recibo.tipo, structuredClone(q));
    return true;
  }

  /** Consume el alcance antes de apuntar el resultado sintético. No hay replay. */
  simular(q: Solicitud, resultado: Resolucion = 'ok'): Decision {
    const decision = this.decidir(q);
    if (decision !== 'simular') return decision;
    const a = q.ficha.accion;
    this.#intentos.set(a, resultado);
    // Aun un intento fallido puede devolver información privada al planificador.
    if (a === 'leer-destino' || a === 'enviar') this.#vioPrivado = true;
    this.#traza.push(a);
    return decision;
  }
}
