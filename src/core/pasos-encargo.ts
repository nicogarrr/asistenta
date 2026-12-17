import type { RunStep } from '../skills/lessons.js';
import type { EfectoTv, EstadoTv } from '../tv/recibo-turno.js';
import { idPasoMovil } from './hecho.js';

// Catálogo cerrado. Ni el nombre de la app ni la respuesta del modelo o de la
// página son un justificante. Los id de llamada y de recibo solo viven en RAM.
const nombres = {
  tv: 'Tele',
  iphone: 'iPhone',
  pc: 'PC',
} as const;
type Equipo = keyof typeof nombres;
const operaciones = {
  buscar: 'búsqueda',
  contenido: 'reproducción',
  app: 'apertura de la aplicación',
  mando: 'control',
  atajo: 'orden de Atajos',
  gesto: 'gesto',
  leer: 'lectura de pantalla',
  abrir: 'apertura de la página',
  pagina: 'lectura de la página',
  accion: 'acción en el navegador',
} as const;

const estados = {
  pendiente: 'sin registro',
  incierto: 'sin confirmar',
  denegado: 'sin permiso',
  omitido: 'no ejecutado',
  respuesta: 'respuesta recibida',
  verificado: 'comprobado',
} as const;

type Estado = keyof typeof estados;
type Operacion = keyof typeof operaciones;
type Paso = { equipo: Equipo; operacion?: Operacion; estado: Estado };
export type Corte = { pasos: Paso[]; parcial: boolean };

export function presentarCorte(corte: Corte): string[] {
  return corte.pasos.map(({ equipo, operacion, estado }) =>
    [nombres[equipo], ...(operacion ? [operaciones[operacion]] : []), estados[estado]].join(' · '),
  );
}

// Recuerda cada equipo incluso si los gestos de uno ocuparon muchos pasos.
// Una comprobación posterior de otra acción no tapa una duda previa.
export function resumenCorte(corte: Corte): string {
  const peso: Record<Estado, number> = {
    incierto: 6,
    pendiente: 5,
    denegado: 4,
    omitido: 3,
    verificado: 2,
    respuesta: 1,
  };
  const equipos = new Map<Equipo, Paso>();
  for (const p of corte.pasos) {
    const previo = equipos.get(p.equipo);
    if (!previo || peso[p.estado] >= peso[previo.estado]) equipos.set(p.equipo, p);
  }
  const frases = [...equipos.values()].map(({ equipo, estado }) => {
    const d = { tv: 'la tele', iphone: 'el iPhone', pc: 'el PC' }[equipo];
    if (estado === 'pendiente') return `no consta ningún paso en ${d}`;
    if (estado === 'incierto') return `queda algo sin confirmar en ${d}`;
    if (estado === 'denegado') return `faltó permiso en ${d}`;
    if (estado === 'omitido') return `un paso no llegó a ejecutarse en ${d}`;
    if (estado === 'verificado') return `se comprobó la acción en ${d}`;
    return `recibí respuesta ${equipo === 'tv' ? 'de la tele' : `del ${nombres[equipo]}`}`;
  });
  return frases.join('; ') + (corte.parcial ? '. El registro es parcial' : '');
}

// Son pistas de presentación, no un plan ejecutable. «Sin registro» no
// significa «no ocurrió»: puede faltar incluso el último guardado en disco.
export function equiposMencionados(texto: string): Equipo[] {
  const equipos = new Set<Equipo>();
  const patron =
    /\b(tele(?:visi[oó]n|visor)?|tv|movistar\s*plus|iphone|ordenador|pc|navegador)\b|\bmovistar\s*\+/giu;
  for (const [palabra] of texto.matchAll(patron)) {
    equipos.add(
      /^iphone$/i.test(palabra)
        ? 'iphone'
        : /^(ordenador|pc|navegador)$/i.test(palabra)
          ? 'pc'
          : 'tv',
    );
  }
  return [...equipos];
}

function identificar(
  tool: string,
  accion: string,
  iphone: boolean,
  efecto?: EfectoTv,
): [Equipo, Operacion] | undefined {
  if (tool === 'tv') {
    if (efecto === 'contenido' || efecto === 'app') return ['tv', efecto];
    return ['tv', accion === 'search' ? 'buscar' : 'mando'];
  }
  if (tool === 'iphone_orden' && accion !== 'estado' && accion !== 'configurar')
    return ['iphone', 'atajo'];
  if (tool === 'movil_control' && iphone && accion !== 'estado') {
    return ['iphone', accion === 'leer' || accion === 'pantalla' ? 'leer' : 'gesto'];
  }
  if (tool === 'browser')
    return ['pc', accion === 'open' ? 'abrir' : accion === 'snapshot' ? 'pagina' : 'accion'];
  return undefined;
}

export type Acuse = {
  bloqueado: boolean;
  fallo: boolean;
  tv?: EstadoTv;
  movil?: RunStep['movil'];
  reciboFinal?: string;
  respuesta?: boolean;
};

// Una respuesta de lectura no verifica ningún cambio (ni siquiera en el
// mismo dispositivo). Las llamadas de escritura no se dan por hechas por ok.
export function hayRespuesta(tool: string, accion: string, resultado: unknown): boolean {
  const d = (resultado as { details?: Record<string, unknown> } | undefined)?.details;
  if (!d || d.captcha || d.skipped) return false;
  if (tool === 'tv') return accion === 'search' && Array.isArray(d.results);
  if (tool === 'movil_control')
    return (accion === 'leer' || accion === 'pantalla') && d.entrega === 'hecho';
  if (tool !== 'browser') return false;
  if (accion === 'open')
    return typeof d.status === 'number' && d.status >= 200 && d.status < 300 && !d.retryFromRoot;
  if (accion === 'snapshot') return typeof d.lines === 'number' && d.lines > 0;
  return false;
}

// Excluye duplicados (pueden referirse a otro turno), recibos sin guardar,
// resultados de lectura y adaptadores sin el contrato de un gesto final.
export function reciboDelGesto(resultado: unknown): string | undefined {
  const d = (resultado as { details?: Record<string, unknown> } | null)?.details;
  if (!d || d.duplicada || d.recibo_pendiente_actualizar || d.estado_run !== 'needs') return;
  if (d.hito !== 'verificacion-pendiente' || typeof d.run_id !== 'string' || !d.run_id) return;
  if (d.entrega !== 'hecho' && d.entrega !== 'desconocido') return;
  if (typeof d.recibo_final === 'string' && /^recibo-[a-f0-9]{32}$/.test(d.recibo_final))
    return d.recibo_final;
}

type Comprobante = { indice: number; id?: string };
type Guardar = (corte: Corte, comprobante?: Comprobante) => void;

export class PasosEncargo {
  readonly #guardar: Guardar;
  readonly #corte: Corte;
  readonly #llamadas = new Map<string, Paso | null>();
  readonly #previos = new WeakMap<Paso, ReadonlySet<Paso | null>>();
  readonly #pendientes = new Map<string, Paso | null>();

  constructor(equipos: Equipo[], guardar: Guardar) {
    this.#guardar = guardar;
    this.#corte = {
      pasos: equipos.map((equipo) => ({ equipo, estado: 'pendiente' })),
      parcial: false,
    };
  }

  antes(id: string, tool: string, accion: string, iphone: boolean, efecto?: EfectoTv): void {
    if (this.#corte.parcial) return;
    const destino = identificar(tool, accion, iphone, efecto);
    if (!destino) {
      if (this.#llamadas.has(id)) this.#llamadas.set(id, null);
      return;
    }
    const [equipo, operacion] = destino;
    const { pasos } = this.#corte;
    if (pasos.length >= 24) {
      this.#corte.parcial = true;
      this.#llamadas.clear();
      this.#guardar(this.#corte);
      return;
    }
    const paso: Paso = { equipo, operacion, estado: 'incierto' };
    if (operacion === 'leer') this.#previos.set(paso, new Set(this.#pendientes.values()));
    const falta = pasos.findIndex((p) => p.equipo === equipo && !p.operacion);
    if (falta >= 0) pasos.splice(falta, 1);
    // El historial conserva el orden de inicio, no el orden de respuesta.
    const pendientes = pasos.findIndex((p) => !p.operacion);
    pasos.splice(pendientes < 0 ? pasos.length : pendientes, 0, paso);
    this.#llamadas.set(id, id && !this.#llamadas.has(id) ? paso : null);
    this.#guardar(this.#corte);
  }

  despues(id: string, acuse: Acuse): void {
    const paso = this.#llamadas.get(id);
    if (!paso) return;
    this.#llamadas.set(id, null);
    const { movil, tv } = acuse;
    let comprobante: Comprobante | undefined;
    if (acuse.bloqueado) paso.estado = 'denegado';
    else if (!acuse.fallo) {
      if (paso.equipo === 'tv' && tv === 'confirmado') paso.estado = 'verificado';
      else if (paso.equipo === 'tv' && tv === 'no-realizado') paso.estado = 'omitido';
      else if (paso.operacion === 'gesto' && movil?.estado === 'no-enviado')
        paso.estado = 'omitido';
      else if (paso.operacion === 'gesto' && movil?.estado === 'pendiente' && movil.id) {
        comprobante = {
          indice: this.#corte.pasos.indexOf(paso),
          id:
            !this.#pendientes.has(movil.id) &&
            idPasoMovil('iphone', true, acuse.reciboFinal) === movil.id
              ? acuse.reciboFinal
              : undefined,
        };
        this.#pendientes.set(movil.id, this.#pendientes.has(movil.id) ? null : paso);
      } else if (acuse.respuesta) {
        paso.estado = 'respuesta';
        if (paso.operacion === 'leer' && movil?.estado === 'verificado' && movil.id) {
          const anterior = this.#pendientes.get(movil.id);
          if (anterior && this.#previos.get(paso)?.has(anterior)) anterior.estado = 'verificado';
          this.#pendientes.set(movil.id, null);
        }
      }
    }
    this.#guardar(this.#corte, comprobante);
  }
}
