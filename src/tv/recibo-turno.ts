import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { normalizeTvText } from './apps.js';
import { parseTvCommand } from './natural.js';

export type EfectoTv = 'contenido' | 'app' | 'encender' | 'apagar' | 'volumen';
export type EstadoTv = 'no-realizado' | 'pendiente' | 'confirmado';

/** Huellas efímeras para el revisor: no contienen IP, clave, nombre, URL ni texto. */
export interface ReciboTv {
  readonly id: string;
  readonly tele: string | null;
  readonly alias?: string;
  readonly efecto: EfectoTv;
  readonly estado: EstadoTv;
}
interface Operacion {
  id: string;
  efecto?: EfectoTv;
  estado: EstadoTv;
  alias?: string;
  destinoEsperado?: string;
  teles: Set<string>;
  cerrada: boolean;
}

export function efectoTv(args: unknown): EfectoTv | undefined {
  if (!args || typeof args !== 'object') return undefined;
  const a = args as {
    action?: string;
    text?: string;
    appId?: string;
    contentId?: string;
    on?: boolean;
  };
  if (a.action === 'command')
    return typeof a.text === 'string' ? efectoTv(parseTvCommand(a.text)) : undefined;
  if (a.action === 'search' && typeof a.appId === 'string' && a.appId.trim()) return 'contenido';
  if (a.action === 'launch')
    return typeof a.contentId === 'string' && a.contentId.trim() ? 'contenido' : 'app';
  if (a.action === 'power' && typeof a.on === 'boolean') return a.on ? 'encender' : 'apagar';
  if (a.action === 'volumeHalf') return 'volumen';
  return undefined;
}

// La traza va con el prompt de Pi. Ni la lectura de otra tele ni un resultado
// de la misma tele en otra llamada tienen acceso al recibo del intento previo.
const turno = new AsyncLocalStorage<TrazaTv>();
const llamada = new AsyncLocalStorage<Operacion>();
const salAlias = randomUUID();
export function huellaAliasTv(texto: string): string {
  return createHash('sha256')
    .update(salAlias)
    .update(normalizeTvText(texto))
    .digest('hex')
    .slice(0, 24);
}

export class TrazaTv {
  #nonce: string | null = null;
  readonly #llamadas = new Map<string, Operacion>();
  #seq = 0;

  iniciar(toolCallId: string, args: unknown): EfectoTv | undefined {
    const previo = this.#llamadas.get(toolCallId);
    if (previo) previo.cerrada = true;
    const efecto = efectoTv(args);
    this.#llamadas.set(toolCallId, {
      id: this.#huella(`${++this.#seq}|${toolCallId}`),
      efecto,
      estado: 'no-realizado',
      teles: new Set(),
      cerrada: false,
    });
    return efecto;
  }

  obtener(toolCallId: string): Operacion | undefined {
    return this.#llamadas.get(toolCallId);
  }

  cerrar(toolCallId: string): ReciboTv | undefined {
    const o = this.#llamadas.get(toolCallId);
    if (!o) return undefined;
    o.cerrada = true;
    this.#llamadas.delete(toolCallId);
    if (!o.efecto) return undefined;
    const tele = o.teles.size === 1 ? ([...o.teles][0] ?? null) : null;
    return {
      id: o.id,
      tele: tele ? this.#huella(tele) : null,
      ...(tele && o.alias && tele === o.destinoEsperado ? { alias: o.alias } : {}),
      efecto: o.efecto,
      estado:
        o.estado === 'confirmado' && (!tele || (o.destinoEsperado && o.destinoEsperado !== tele))
          ? 'pendiente'
          : o.estado,
    };
  }

  enCurso(): EfectoTv[] {
    return [...this.#llamadas.values()].flatMap((o) => (o.efecto ? [o.efecto] : []));
  }

  #huella(texto: string): string {
    this.#nonce ??= randomUUID();
    return createHash('sha256')
      .update(this.#nonce)
      .update('\0')
      .update(texto)
      .digest('hex')
      .slice(0, 24);
  }

  ejecutar<T>(fn: () => T): T {
    return turno.run(this, fn);
  }
}

/** Solo createTvTool puede ejecutar el bloque que escribe en el recibo activo. */
export function conReciboTv<T>(id: string, fn: () => T): T {
  const activa = turno.getStore()?.obtener(id);
  return activa ? llamada.run(activa, fn) : fn();
}
function actual(): Operacion | undefined {
  const o = llamada.getStore();
  return o?.cerrada ? undefined : o;
}

export function prepararEfectoTv(efecto: EfectoTv | undefined): void {
  const o = actual();
  if (o && efecto) o.efecto = efecto;
}
export function aliasReciboTv(etiqueta: string | undefined, destino: string | undefined): void {
  const o = actual();
  if (o && destino) {
    o.destinoEsperado = destino;
    if (etiqueta?.trim()) o.alias = huellaAliasTv(etiqueta);
  }
}
export function destinoReciboTv(identidad: string): void {
  if (identidad) actual()?.teles.add(identidad);
}
export function envioTv(efecto: EfectoTv | undefined): void {
  const o = actual();
  if (o && efecto) {
    o.efecto = efecto;
    o.estado = 'pendiente';
  }
}
/** El éxito de una llamada no es verificación de pantalla ni de reproducción. */
export function tvEstadoComprobado(efecto: EfectoTv): void {
  const o = actual();
  if (o?.efecto === efecto) o.estado = 'confirmado';
}
