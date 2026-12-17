import { createHash, randomUUID } from 'node:crypto';
import { sliceSafe } from '../text.js';

/**
 * Contrato de run para mover un dispositivo (hoy el móvil por el puente).
 *
 * Ideas tomadas de Manina-AI/manina y reimplementadas aquí desde cero, sin
 * copiar código (su licencia no lo permite): aprobación de un solo uso ya la
 * da la Gate —cada toque pregunta, ningún «Siempre» lo cubre y sin aprobador
 * deniega—; lo que faltaba era el contrato del run una vez aprobada la
 * acción exacta:
 *
 * - Lock por recurso/dispositivo: un solo run mueve el teléfono a la vez.
 *   Quien llega segundo recibe `busy` con el id y el objetivo del titular,
 *   y no toca nada. Mirar (estado/pantalla/leer) nunca se bloquea: es la
 *   vía para verificar.
 * - Idempotencia de la acción final (enviar/pagar/comprar/borrar/publicar/
 *   confirmar): su clave se reserva antes de tocar y queda registrada. La
 *   misma acción final no se repite dentro del TTL, ni tras verificarla:
 *   repetir de verdad exige otro objetivo/run y otra aprobación de la Gate.
 * - Estado `needs`: si la entrega queda desconocida, o la acción final ya
 *   salió pero nadie ha verificado la pantalla, el run queda en `needs`.
 *   El siguiente paso es mirar, nunca reintentar el toque final —aunque la
 *   pantalla no haya cambiado—.
 * - Corrección del usuario: revoca el consentimiento amplio del run en
 *   curso (época nueva). El run viejo no puede seguir moviendo el
 *   dispositivo; las claves de idempotencia NO se borran al corregir, o la
 *   corrección abriría la puerta al doble envío.
 * - Clasificación estructurada: la finalidad declarada (`finalidad`) manda
 *   para declarar una acción final aunque la etiqueta suene inocente
 *   («Aceptar» que paga). La palabra de riesgo en la etiqueta solo puede
 *   escalar a final, nunca rebajar una finalidad declarada.
 * - Códigos de un solo uso y contraseñas: prohibidos. No se escriben por el
 *   puente; los teclea la persona en su teléfono.
 *
 * Los runs, locks y correcciones viven en memoria. La herramienta del
 * daemon reserva aparte un recibo local de la acción final antes del RPC.
 * Ni el run ni el recibo sustituyen la aprobación de cada gesto.
 */

/** Finalidad declarada de la acción, estructurada (no adivinada del texto). */
export type FinalidadMovil =
  | 'enviar'
  | 'pagar'
  | 'comprar'
  | 'borrar'
  | 'publicar'
  | 'confirmar'
  | 'otra';

/** Campo donde se escribe, declarado: código/contraseña se rechaza siempre. */
export type CampoMovil = 'texto' | 'codigo' | 'contrasena' | 'otro';

export type ClaseAccionMovil = 'mirar' | 'mover' | 'final';

export type EstadoRunMovil =
  | 'en-curso'
  | 'needs'
  | 'hecho'
  | 'verificado'
  | 'revocado'
  | 'sin-enviar';

export type HitoRunMovil =
  | 'iniciado'
  | 'accion-enviada'
  | 'verificacion-pendiente'
  | 'verificado'
  | 'sin-enviar';

export interface DescripcionAccionMovil {
  /** Recurso/dispositivo que se mueve, p. ej. la plataforma: iphone/android. */
  recurso: string;
  accion: string;
  finalidad?: FinalidadMovil;
  campo?: CampoMovil;
  /** Qué se quiere conseguir con el run, en una frase. Va en el `busy`. */
  objetivo?: string;
  /** Id del run si el llamante lo sigue entre pasos; si no, se genera. */
  runId?: string;
  etiqueta?: string;
  texto?: string;
  app?: string;
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
}

export interface RunMovil {
  runId: string;
  recurso: string;
  objetivo: string;
  estado: EstadoRunMovil;
  hito: HitoRunMovil;
  clase: ClaseAccionMovil;
  claveIdempotencia: string | null;
  reciboFinalId?: string;
  epoca: number;
  desde: number;
}

export type ResultadoIntentoMovil =
  | { tipo: 'ok'; run: RunMovil }
  | { tipo: 'busy'; titular: RunMovil }
  | { tipo: 'duplicada'; registro: RunMovil }
  | { tipo: 'otro-dispositivo' }
  | { tipo: 'revocado'; registro: RunMovil };

export interface EstadoRecursoMovil {
  recurso: string;
  epoca: number;
  titular: RunMovil | null;
  needs: RunMovil[];
}

const ACCIONES_MIRAR: ReadonlySet<string> = new Set(['estado', 'pantalla', 'leer']);
const FINALIDADES_FINALES: ReadonlySet<string> = new Set([
  'enviar',
  'pagar',
  'comprar',
  'borrar',
  'publicar',
  'confirmar',
]);

/**
 * Lo que suena a irreversible, en español e inglés. Solo escala: si la
 * etiqueta lo dice, es acción final aunque la finalidad declarada sea
 * «otra»; y una finalidad final declarada es final aunque la etiqueta no
 * suene a nada.
 */
export const RIESGO_FINAL_MOVIL =
  /\b(enviar|env[ií]a|pagar|paga|comprar|compra|borrar|borra|eliminar|confirmar|confirma|publicar|publica|send|pay|buy|delete|remove|confirm|post|publish|checkout)\b/i;

const CONTEXTO_CODIGO =
  /\b(otp|pin|c[oó]digo|verificaci[oó]n|contrase[nñ]a|password|passcode|one[- ]time)\b/i;

/** Cuánto bloquea una clave de acción final ya registrada. */
export const TTL_CLAVE_FINAL_MS = 15 * 60_000;

function normalizar(s: string | undefined): string {
  return (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function objetivoDe(desc: DescripcionAccionMovil): string {
  const bruto = (desc.objetivo ?? desc.etiqueta ?? desc.accion).trim();
  return bruto.length > 80 ? `${sliceSafe(bruto, 79)}…` : bruto;
}

/** Clase estructurada de la acción: mirar, mover o final (irreversible). */
export function clasificarAccionMovil(desc: DescripcionAccionMovil): ClaseAccionMovil {
  if (ACCIONES_MIRAR.has(desc.accion)) return 'mirar';
  if (desc.finalidad && FINALIDADES_FINALES.has(desc.finalidad)) return 'final';
  const textoRiesgo = `${desc.etiqueta ?? ''} ${desc.accion === 'escribir' ? (desc.texto ?? '') : ''}`;
  return RIESGO_FINAL_MOVIL.test(textoRiesgo) ? 'final' : 'mover';
}

/**
 * ¿Escribir esto sería teclear un código de un solo uso o una contraseña?
 * Por campo declarado, o por contexto (etiqueta/objetivo) con un texto que
 * es solo dígitos de código. Prohibido siempre: lo teclea la persona.
 */
export function esCodigoProhibido(desc: DescripcionAccionMovil): boolean {
  if (desc.accion !== 'escribir') return false;
  if (desc.campo === 'codigo' || desc.campo === 'contrasena') return true;
  const digitos = (desc.texto ?? '').replace(/[\s-]/g, '');
  if (!/^\d{4,8}$/.test(digitos)) return false;
  return CONTEXTO_CODIGO.test(`${desc.etiqueta ?? ''} ${desc.objetivo ?? ''}`);
}

interface RegistroClave {
  run: RunMovil;
  expira: number;
}

export class GuardiaRunMovil {
  readonly #locks = new Map<string, RunMovil>();
  readonly #claves = new Map<string, RegistroClave>();
  readonly #runs = new Map<string, RunMovil>();
  readonly #epocas = new Map<string, number>();
  readonly #revisionMovimiento = new Map<string, number>();
  readonly #ttlClaveMs: number;
  #ultimaLimpieza = Number.NEGATIVE_INFINITY;
  readonly #ahora: () => number;
  readonly #nuevoId: () => string;

  constructor(opts: { ttlClaveMs?: number; ahora?: () => number; nuevoId?: () => string } = {}) {
    this.#ttlClaveMs = opts.ttlClaveMs ?? TTL_CLAVE_FINAL_MS;
    this.#ahora = opts.ahora ?? Date.now;
    this.#nuevoId = opts.nuevoId ?? (() => randomUUID().slice(0, 8));
  }

  /** Consultar una corrección entre dos RPC no requiere copiar todos los pendientes. */
  epocaActual(recurso: string): number {
    return this.#epocas.get(recurso) ?? 0;
  }

  /** Una propuesta visual caduca aunque el gesto concurrente ya haya terminado. */
  vigenciaVisual(recurso: string): (() => boolean) | null {
    if (this.#locks.has(recurso)) return null;
    const epoca = this.epocaActual(recurso);
    const revision = this.#revisionMovimiento.get(recurso);
    return () =>
      this.epocaActual(recurso) === epoca && this.#revisionMovimiento.get(recurso) === revision;
  }

  #purgarClaves(): void {
    const ahora = this.#ahora();
    for (const [clave, registro] of this.#claves) {
      if (registro.expira <= ahora && this.#locks.get(registro.run.recurso) !== registro.run) {
        this.#claves.delete(clave);
      }
    }
    // Un daemon puede ejecutar miles de gestos. Conserva los pendientes,
    // revocaciones y reservas vivas, pero no todo el historial de navegación.
    if (ahora - this.#ultimaLimpieza < 60_000) return;
    this.#ultimaLimpieza = ahora;
    for (const [id, run] of this.#runs) {
      if (run.desde + this.#ttlClaveMs > ahora || this.#locks.get(run.recurso) === run) continue;
      if (run.estado === 'hecho' || run.estado === 'verificado' || run.estado === 'sin-enviar') {
        this.#runs.delete(id);
      }
    }
  }

  /**
   * Clave de idempotencia de una acción final, o null si no es final.
   * Un toque final se identifica por dispositivo y objetivo explícito.
   * Sin objetivo se usa la acción exacta. La clave no contiene texto legible.
   */
  claveIdempotencia(desc: DescripcionAccionMovil): string | null {
    if (clasificarAccionMovil(desc) !== 'final') return null;
    // Tras un giro las coordenadas del mismo botón pueden cambiar.
    if (desc.accion === 'tocar' && normalizar(desc.objetivo)) {
      return createHash('sha256')
        .update(JSON.stringify([desc.recurso, desc.accion, normalizar(desc.objetivo)]))
        .digest('hex')
        .slice(0, 24);
    }
    const huella = JSON.stringify([
      desc.recurso,
      desc.accion,
      desc.finalidad ?? '',
      normalizar(desc.etiqueta),
      normalizar(desc.texto),
      normalizar(desc.app),
      desc.x ?? null,
      desc.y ?? null,
      desc.x2 ?? null,
      desc.y2 ?? null,
      // El objetivo manda sobre el run_id: repetir el mismo toque final
      // para el mismo objetivo con otro run sigue siendo doble envío.
      normalizar(desc.objetivo) || desc.runId || '',
    ]);
    return createHash('sha256').update(huella).digest('hex').slice(0, 24);
  }

  /** La clave final ya registrada para esta acción, si bloquea repetirla. */
  consultarDuplicada(desc: DescripcionAccionMovil): RunMovil | null {
    const clave = this.claveIdempotencia(desc);
    if (!clave) return null;
    this.#purgarClaves();
    const registro = this.#claves.get(clave);
    return registro ? { ...registro.run } : null;
  }

  // El índice por id lo comparten ambos dispositivos. Una colisión no puede
  // dejar sin dueño el lock del primero ni sustituir un gesto por verificar.
  #idLibre(): string {
    const base = this.#nuevoId().trim() || randomUUID().slice(0, 8);
    let id = base;
    for (let n = 2; this.#runs.has(id); n++) id = `${base}-${n}`;
    return id;
  }

  /**
   * Reserva el dispositivo y, si es acción final, su clave. Síncrono a
   * propósito: dos intentos a la vez no pueden colarse entre la consulta y
   * la reserva. Quien no obtiene `ok` no debe tocar nada.
   */
  intentar(desc: DescripcionAccionMovil): ResultadoIntentoMovil {
    this.#purgarClaves();
    const epoca = this.epocaActual(desc.recurso);
    if (desc.runId) {
      const previo = this.#runs.get(desc.runId);
      if (previo && previo.recurso !== desc.recurso) return { tipo: 'otro-dispositivo' };
      if (previo?.estado === 'needs') {
        return { tipo: 'duplicada', registro: { ...previo } };
      }
      if (previo && (previo.estado === 'revocado' || previo.epoca < epoca)) {
        return { tipo: 'revocado', registro: { ...previo } };
      }
    }
    const titular = this.#locks.get(desc.recurso);
    if (titular) return { tipo: 'busy', titular: { ...titular } };
    const clave = this.claveIdempotencia(desc);
    if (clave) {
      const registro = this.#claves.get(clave);
      if (registro) return { tipo: 'duplicada', registro: { ...registro.run } };
    }
    const run: RunMovil = {
      runId: desc.runId?.trim() ? desc.runId : this.#idLibre(),
      recurso: desc.recurso,
      objetivo: objetivoDe(desc),
      estado: 'en-curso',
      hito: 'iniciado',
      clase: clasificarAccionMovil(desc),
      claveIdempotencia: clave,
      epoca,
      desde: this.#ahora(),
    };
    this.#runs.set(run.runId, run);
    this.#locks.set(desc.recurso, run);
    this.#revisionMovimiento.set(
      desc.recurso,
      (this.#revisionMovimiento.get(desc.recurso) ?? 0) + 1,
    );
    if (clave) this.#claves.set(clave, { run, expira: this.#ahora() + this.#ttlClaveMs });
    return { tipo: 'ok', run: { ...run } };
  }

  /**
   * Cierra el intento con lo que se sabe de la entrega y suelta el lock.
   * - `no-enviado`: no salió nada; la clave se borra y reintentar es seguro.
   * - `desconocido`: `needs`; mirar la pantalla, no repetir.
   * - `hecho` en acción final o con lectura fallida: `needs` hasta verificar la pantalla.
   * - `hecho` moviendo sin más: hecho, hito acción enviada.
   */
  completar(
    runId: string,
    entrega: 'hecho' | 'no-enviado' | 'desconocido',
    lecturaFallida = false,
  ): RunMovil | null {
    const run = this.#runs.get(runId);
    if (!run || this.#locks.get(run.recurso) !== run) return null;
    this.#locks.delete(run.recurso);
    // El TTL cuenta desde la entrega, también si la lectura posterior fue lenta.
    const registro = run.claveIdempotencia ? this.#claves.get(run.claveIdempotencia) : undefined;
    if (registro?.run === run) registro.expira = this.#ahora() + this.#ttlClaveMs;
    if (entrega === 'no-enviado') {
      if (run.claveIdempotencia) this.#claves.delete(run.claveIdempotencia);
      run.estado = 'sin-enviar';
      run.hito = 'sin-enviar';
    } else if (entrega === 'desconocido' || run.clase === 'final' || lecturaFallida) {
      // Un run revocado en vuelo no resucita como hecho: queda en needs
      // para que una persona mire qué pasó antes de seguir.
      run.estado = 'needs';
      run.hito = 'verificacion-pendiente';
    } else if (run.estado !== 'revocado') {
      run.estado = 'hecho';
      run.hito = 'accion-enviada';
    }
    return { ...run };
  }

  asociarRecibo(runId: string, id: string): void {
    const run = this.#runs.get(runId);
    if (run?.clase === 'final' && this.#locks.get(run.recurso) === run) run.reciboFinalId = id;
  }

  #pendiente(recurso: string, runId?: string): RunMovil | undefined {
    if (runId !== undefined) {
      const run =
        this.#runs.get(runId) ??
        (runId.startsWith('recibo-')
          ? [...this.#runs.values()].find((r) => r.reciboFinalId === runId)
          : undefined);
      return run?.recurso === recurso && run.estado === 'needs' ? run : undefined;
    }
    let unico: RunMovil | undefined;
    for (const run of this.#runs.values()) {
      if (run.recurso !== recurso || run.estado !== 'needs') continue;
      if (unico) return undefined;
      unico = run;
    }
    return unico;
  }

  /**
   * Fija la operación antes de la lectura y revalídala al recibirla. Un run_id
   * puede encadenar varios gestos, incluso en el mismo milisegundo. Solo la
   * misma reserva (identidad de objeto) sigue valiendo. Sin id, el pendiente
   * debe ser único tanto al pedir la lectura como al recibirla.
   */
  prepararVerificacion(
    recurso: string,
    runId?: string,
    prepararRecibo?: (id: string) => (() => boolean) | undefined,
  ) {
    const run = this.#pendiente(recurso, runId);
    if (!run) return undefined;
    const confirmar = run.reciboFinalId ? prepararRecibo?.(run.reciboFinalId) : undefined;
    return (resultado: 'cambio' | 'sin-cambio') => {
      if (this.#pendiente(recurso, runId) !== run) return undefined;
      if (resultado === 'cambio' && (!run.reciboFinalId || confirmar?.())) {
        run.estado = 'verificado';
        run.hito = 'verificado';
      }
      return { ...run };
    };
  }

  /** Verificación síncrona. Si hay una lectura asíncrona, usar prepararVerificacion antes. */
  registrarVerificacion(
    recurso: string,
    resultado: 'cambio' | 'sin-cambio',
    runId?: string,
  ): RunMovil[] {
    const run = this.prepararVerificacion(recurso, runId)?.(resultado);
    return run ? [run] : [];
  }

  /**
   * La persona corrige el rumbo: se revoca el consentimiento amplio del
   * run en curso o en needs y empieza una época nueva. El lock de un toque
   * ya en vuelo no se suelta (no se puede des-tocar); al completar, ese
   * run cae en `needs`. Las claves finales se conservan a propósito.
   */
  revocarPorCorreccion(recurso: string): { epoca: number; revocados: RunMovil[] } {
    const epoca = this.epocaActual(recurso) + 1;
    this.#epocas.set(recurso, epoca);
    const revocados: RunMovil[] = [];
    for (const run of this.#runs.values()) {
      if (run.recurso !== recurso) continue;
      if (run.estado === 'en-curso' || run.estado === 'needs') {
        run.estado = 'revocado';
        revocados.push({ ...run });
      }
    }
    return { epoca, revocados };
  }

  /** Foto del recurso para contar qué pasa y cuál es el siguiente paso. */
  estado(recurso: string): EstadoRecursoMovil {
    this.#purgarClaves();
    const titular = this.#locks.get(recurso);
    return {
      recurso,
      epoca: this.epocaActual(recurso),
      titular: titular ? { ...titular } : null,
      needs: [...this.#runs.values()]
        .filter((r) => r.recurso === recurso && r.estado === 'needs')
        .map((r) => ({ ...r })),
    };
  }
}

/**
 * Una sola guardia para todo el proceso: cada hilo crea su herramienta,
 * pero el teléfono es uno y el lock tiene que ser el mismo para todos.
 */
export const guardiaMovilCompartida = new GuardiaRunMovil();
