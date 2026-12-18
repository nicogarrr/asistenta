/**
 * Sesión multimodal única: UN solo motor (`LoopEngine`, loop tipo Skydive)
 * alimentado por todas las superficies, sin motores duplicados.
 *
 * - Voz: parciales de Soniox, mensajes `parcial`/`final`/`texto` del
 *   protocolo voz-live y órdenes escritas del daemon entran por el mismo
 *   `LoopSpeech` (el parcial prepara, el final manda).
 * - Pantalla: frames del PC (WindowsScreen) y frames continuos del
 *   PuenteMovil Stardive (iPhone/Android) entran por la misma cola de uno
 *   (`LatestFrame`) con la misma caducidad por secuencia.
 * - Ejecución: PC con guarda de foco/ventana/UAC (`foco.ts`); móvil con
 *   confirmación por gesto mutante (la política de siempre de
 *   `movil_control`: cada toque pregunta, sin «Siempre»), además de la Gate
 *   de lo irreversible que ya pone el motor.
 * - Latencia instrumentada por etapa y fuente sobre `LatencyStats` (el mismo
 *   del daemon): captura→tick, modelo→primer comando, ejecución e
 *   instrucción→acción. Sin inventar: etapa sin muestras = sin dato.
 * - Skills S5: sugerencia semántica (híbrida léxico+coseno de
 *   `memory/semantic.ts`, la misma de `tools/skills.ts`) para la orden en
 *   curso, con abstención si nada encaja.
 * - Dashboard: evals + latencias + failover (circuit breaker) en un objeto
 *   JSON, texto y HTML escapado, para el panel (`/api/multimodal`) y el
 *   resumen de `pa loop`.
 *
 * Hardware real no fingido: nada de esto se ha probado en el Windows/iPhone
 * de Nico en esta ronda; los tests usan puente/modelo/ejecutor simulados y
 * la latencia instrucción→clic real sigue pendiente de medir en su PC.
 */

import { LatencyStats, type LatencySummary, secondsEs } from '../daemon/latency.js';
import { type EvalScore, formatNota } from '../evals/nota.js';
import { type Embedder, hybridRankDetailed } from '../memory/semantic.js';
import type { PeticionMovil, PlataformaMovil, PuenteMovil } from '../movil/puente.js';
import type {
  FinalSttVozLive,
  ParcialSttVozLive,
  TextoClienteVozLive,
} from '../webui/voz-live-protocolo.js';
import { evaluarGuardaFoco, type VentanaFoco } from './foco.js';
import {
  type LoopApprover,
  type LoopCommand,
  LoopEngine,
  type LoopEvent,
  type LoopExecutor,
  type LoopFrame,
  type LoopModel,
  type LoopSpeech,
  speechText,
} from './loop.js';

export type FuenteMultimodal = 'pc' | 'iphone' | 'android';
export type EtapaLatencia =
  | 'captura'
  | 'modelo-primer-comando'
  | 'ejecucion'
  | 'instruccion-accion';

export const ETAPAS_LATENCIA: readonly EtapaLatencia[] = [
  'captura',
  'modelo-primer-comando',
  'ejecucion',
  'instruccion-accion',
];

/**
 * Latencias del loop por etapa y fuente, acotadas (100 muestras por serie,
 * como el daemon). Reutiliza `LatencyStats`: mismos percentiles en todo el
 * sistema, ningún motor de estadísticas nuevo.
 */
export class LatenciasMultimodal {
  readonly #series = new Map<string, LatencyStats>();

  record(fuente: FuenteMultimodal, etapa: EtapaLatencia, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const clave = `${fuente}:${etapa}`;
    let serie = this.#series.get(clave);
    if (!serie) {
      serie = new LatencyStats(100);
      this.#series.set(clave, serie);
    }
    serie.record(ms);
  }

  /** Resumen por `fuente:etapa`; las series sin muestras no aparecen. */
  snapshot(): Record<string, LatencySummary> {
    const out: Record<string, LatencySummary> = {};
    for (const [clave, serie] of this.#series) {
      const resumen = serie.summary();
      if (resumen) out[clave] = resumen;
    }
    return out;
  }

  /** Líneas legibles; sin muestras lo dice, no inventa un cero bonito. */
  lineas(): string[] {
    const snap = this.snapshot();
    const claves = Object.keys(snap).sort();
    if (!claves.length) return ['Latencias del loop: aún sin muestras en este proceso.'];
    return claves.map((clave) => {
      const s = snap[clave] as LatencySummary;
      return `${clave}: mediana ${secondsEs(s.medianMs)}, p95 ${secondsEs(s.p95Ms)} (${s.count} muestras)`;
    });
  }
}

/** Registro compartido del proceso: lo que ve el dashboard del daemon. */
export const latenciasMultimodalCompartidas = new LatenciasMultimodal();

/* ------------------------------------------------------------ voz → loop */

/**
 * Adaptador voz-live → LoopSpeech. Un turno nuevo (otro `turnoId`) reinicia;
 * seq que no avanza dentro del turno se ignora (parcial viejo no pisa al
 * nuevo); `final` cierra la frase (`ended`) y el siguiente parcial abre otra.
 */
export class VozLiveALoop {
  #turnoId: string | null = null;
  #seq = -1;
  #speech: LoopSpeech = { finalText: '', provisionalText: '', ended: false, at: 0 };

  get speech(): LoopSpeech {
    return this.#speech;
  }

  /** Devuelve el LoopSpeech nuevo, o null si el mensaje no aporta voz. */
  aceptar(
    msg: ParcialSttVozLive | FinalSttVozLive | TextoClienteVozLive,
    now: number,
  ): LoopSpeech | null {
    if (msg.tipo === 'texto') {
      const texto = msg.texto.trim();
      if (!texto) return null;
      this.#turnoId = null;
      this.#seq = -1;
      this.#speech = { finalText: texto, provisionalText: '', ended: true, at: now };
      return this.#speech;
    }
    if (msg.turnoId !== this.#turnoId) {
      this.#turnoId = msg.turnoId;
      this.#seq = -1;
      this.#speech = { finalText: '', provisionalText: '', ended: false, at: now };
    }
    if (msg.seq <= this.#seq) return null;
    this.#seq = msg.seq;
    const texto = msg.texto.trim();
    this.#speech =
      msg.tipo === 'final'
        ? { finalText: texto, provisionalText: '', ended: true, at: now }
        : { finalText: '', provisionalText: texto, ended: false, at: now };
    return this.#speech;
  }
}

/** Orden escrita del daemon/chat → LoopSpeech cerrado (manda, no prepara). */
export function ordenDaemonALoop(texto: string, now: number): LoopSpeech | null {
  const limpio = texto.trim();
  if (!limpio) return null;
  return { finalText: limpio, provisionalText: '', ended: true, at: now };
}

/* ------------------------------------------------- PuenteMovil continuo */

/** Dimensiones de un PNG desde su IHDR, o null si no es un PNG legible. */
export function dimensionesPng(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24) return null;
  if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  if (png.toString('latin1', 12, 16) !== 'IHDR') return null;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width === 0 || height === 0 || width > 16384 || height > 16384) return null;
  return { width, height };
}

export interface FrameMovilOpciones {
  /**
   * Tamaño del espacio de coordenadas del gesto (puntos en iPhone, píxeles
   * en Android, como sale en «leer»). Sin él, el frame sirve para mirar pero
   * el ejecutor se niega a tocar: la captura PNG puede venir a otra escala
   * (retina) y tocar a ciegas es peor que no tocar.
   */
  coordenadas?: { width: number; height: number };
  now?: number;
}

/**
 * Una captura del puente → frame del loop. Null si el puente falla o la
 * captura no es válida (el llamador sigue capturando; un frame malo no
 * tumba la sesión ni se ofrece al modelo).
 */
export async function frameDesdePuente(
  puente: Pick<PuenteMovil, 'llamar'>,
  plataforma: PlataformaMovil,
  opts: FrameMovilOpciones = {},
): Promise<Omit<LoopFrame, 'seq' | 'hash'> | null> {
  const r = await puente.llamar({ plataforma, accion: 'pantalla' });
  if (!r.ok || !r.imagenPngBase64) return null;
  const image = Buffer.from(r.imagenPngBase64, 'base64');
  const dims = dimensionesPng(image);
  if (!dims) return null;
  return {
    at: opts.now ?? Date.now(),
    image,
    mimeType: 'image/png',
    width: dims.width,
    height: dims.height,
    nativeWidth: opts.coordenadas?.width ?? 0,
    nativeHeight: opts.coordenadas?.height ?? 0,
  };
}

export interface ExecutorMovilOpciones {
  /**
   * Confirmación por gesto mutante, la política de `movil_control`. Sin
   * confirmador, ningún gesto mutante corre (fail-closed); la Gate del motor
   * sigue preguntando además por lo irreversible.
   */
  confirmar?: (cmd: LoopCommand, peticion: PeticionMovil) => Promise<boolean>;
  onDescartado?: (cmd: LoopCommand, motivo: string) => void;
}

/**
 * LoopCommand → gesto del PuenteMovil, continuo sobre el mismo motor.
 * Coordenadas 0–1000 del modelo → espacio del dispositivo según el frame.
 * `move` no existe en móvil (no hay cursor): se ignora sin tocar.
 */
export function executorMovil(
  puente: Pick<PuenteMovil, 'llamar'>,
  plataforma: PlataformaMovil,
  opts: ExecutorMovilOpciones = {},
): LoopExecutor {
  return {
    async ejecutar(cmd: LoopCommand, frame: LoopFrame): Promise<void> {
      if (cmd.kind === 'move' || cmd.kind === 'noop' || cmd.kind === 'done') return;
      let peticion: PeticionMovil | null = null;
      if (cmd.kind === 'click' || cmd.kind === 'scroll') {
        if (frame.nativeWidth <= 0 || frame.nativeHeight <= 0) {
          opts.onDescartado?.(cmd, 'sin-espacio-coordenadas');
          return;
        }
        const x = Math.round((cmd.x / 1000) * frame.nativeWidth);
        const y = Math.round((cmd.y / 1000) * frame.nativeHeight);
        peticion =
          cmd.kind === 'click'
            ? { plataforma, accion: 'tocar', x, y, etiqueta: cmd.label }
            : {
                plataforma,
                accion: 'deslizar',
                x,
                y,
                x2: x,
                y2: Math.max(
                  0,
                  Math.min(
                    frame.nativeHeight,
                    y - cmd.notches * Math.round(frame.nativeHeight / 4),
                  ),
                ),
              };
      } else if (cmd.kind === 'type') {
        peticion = { plataforma, accion: 'escribir', texto: cmd.text };
      } else if (cmd.kind === 'key') {
        const key = cmd.key.toLowerCase();
        if (key === 'escape' && plataforma === 'android') {
          peticion = { plataforma, accion: 'atras' };
        } else if (key === 'home') {
          peticion = { plataforma, accion: 'inicio' };
        } else {
          opts.onDescartado?.(cmd, 'tecla-sin-equivalente-movil');
          return;
        }
      }
      if (!peticion) return;
      const confirmado = opts.confirmar ? await opts.confirmar(cmd, peticion) : false;
      if (!confirmado) {
        opts.onDescartado?.(cmd, 'sin-confirmacion-movil');
        return;
      }
      const r = await puente.llamar(peticion);
      if (!r.ok) opts.onDescartado?.(cmd, `puente:${r.entrega}`);
    },
  };
}

/* ------------------------------------------------------- sesión única */

export interface SesionMultimodalOpciones {
  fuente: FuenteMultimodal;
  model: LoopModel;
  executor: LoopExecutor;
  approver?: LoopApprover;
  maxFrameAgeMs?: number;
  maxTicks?: number;
  now?: () => number;
  latencias?: LatenciasMultimodal;
  /**
   * Sonda de foco (solo PC): ventana en primer plano ahora mismo. Si se da,
   * cada comando se contrasta con el foco del frame que lo originó
   * (`ofrecerFrame(..., foco)`) y lo que no cuadre se descarta antes de
   * ejecutar. Sin sonda no hay guarda (móvil, tests).
   */
  sondaFoco?: () => Promise<VentanaFoco | null>;
  onEvent?: (event: LoopEvent | EventoMultimodal) => void;
}

export type EventoMultimodal =
  | { type: 'descartado-foco'; cmd: LoopCommand; seq: number; motivo: string }
  | { type: 'voz'; origen: 'voz-live' | 'soniox' | 'daemon'; ended: boolean };

export interface ContadoresSesion {
  ticks: number;
  ejecutados: number;
  descartadosCaducados: number;
  descartadosFoco: number;
  denegadosGate: number;
  noops: number;
  done: boolean;
}

/**
 * La sesión: envuelve UN `LoopEngine` instrumentando modelo y ejecutor.
 * Capturar/oir sigue siendo del llamador (WindowsScreen, Soniox, puente);
 * aquí solo se unifican entrada, guardas, latencia y contadores.
 */
export class SesionMultimodal {
  readonly engine: LoopEngine;
  readonly latencias: LatenciasMultimodal;
  readonly #fuente: FuenteMultimodal;
  readonly #now: () => number;
  readonly #vozLive = new VozLiveALoop();
  readonly #focoPorSeq = new Map<number, VentanaFoco | null>();
  readonly #contadores: ContadoresSesion = {
    ticks: 0,
    ejecutados: 0,
    descartadosCaducados: 0,
    descartadosFoco: 0,
    denegadosGate: 0,
    noops: 0,
    done: false,
  };
  #speechAt = 0;
  readonly #onEvent?: SesionMultimodalOpciones['onEvent'];

  constructor(opts: SesionMultimodalOpciones) {
    this.#fuente = opts.fuente;
    this.#now = opts.now ?? Date.now;
    this.latencias = opts.latencias ?? latenciasMultimodalCompartidas;
    this.#onEvent = opts.onEvent;
    const latencias = this.latencias;
    const fuente = this.#fuente;
    const now = this.#now;

    const model: LoopModel = async function* (input) {
      const t0 = now();
      let primerComando = true;
      for await (const chunk of opts.model(input)) {
        if (primerComando && chunk.includes('\n')) {
          primerComando = false;
          latencias.record(fuente, 'modelo-primer-comando', now() - t0);
        }
        yield chunk;
      }
    };

    const executor: LoopExecutor = {
      ejecutar: async (cmd, frame) => {
        if (opts.sondaFoco) {
          const actual = await opts.sondaFoco().catch(() => null);
          const veredicto = evaluarGuardaFoco(this.#focoPorSeq.get(frame.seq), actual, cmd);
          if (!veredicto.permitido) {
            this.#contadores.descartadosFoco += 1;
            opts.onEvent?.({
              type: 'descartado-foco',
              cmd,
              seq: frame.seq,
              motivo: veredicto.motivo,
            });
            return;
          }
        }
        const t0 = now();
        await opts.executor.ejecutar(cmd, frame);
        latencias.record(fuente, 'ejecucion', now() - t0);
        if (this.#speechAt > 0) {
          latencias.record(fuente, 'instruccion-accion', now() - this.#speechAt);
        }
      },
    };

    this.engine = new LoopEngine({
      model,
      executor,
      approver: opts.approver,
      maxFrameAgeMs: opts.maxFrameAgeMs,
      maxTicks: opts.maxTicks,
      now: this.#now,
      onEvent: (e) => {
        if (e.type === 'tick') this.#contadores.ticks += 1;
        else if (e.type === 'ejecutado') this.#contadores.ejecutados += 1;
        else if (e.type === 'descartado-caducado') this.#contadores.descartadosCaducados += 1;
        else if (e.type === 'denegado-gate') this.#contadores.denegadosGate += 1;
        else if (e.type === 'noop') this.#contadores.noops += 1;
        else if (e.type === 'done') this.#contadores.done = true;
        opts.onEvent?.(e);
      },
    });
  }

  get contadores(): ContadoresSesion {
    return { ...this.#contadores, ticks: this.engine.ticks, done: this.engine.done };
  }

  /** Frame nuevo (PC o puente). `foco` solo en PC; `capturaMs` si se midió. */
  ofrecerFrame(
    shot: Omit<LoopFrame, 'seq' | 'hash'> & { hash?: string },
    extra: { foco?: VentanaFoco | null; capturaMs?: number } = {},
  ): LoopFrame | null {
    const frame = this.engine.frames.offer(shot);
    if (frame) {
      if (extra.foco !== undefined) this.#focoPorSeq.set(frame.seq, extra.foco);
      // Solo se recuerda el foco de los últimos frames: acotado siempre.
      if (this.#focoPorSeq.size > 8) {
        const vieja = this.#focoPorSeq.keys().next().value;
        if (vieja !== undefined) this.#focoPorSeq.delete(vieja);
      }
      if (extra.capturaMs !== undefined) {
        this.latencias.record(this.#fuente, 'captura', extra.capturaMs);
      }
    }
    return frame;
  }

  /** Voz de cualquier superficie, mismo LoopSpeech. */
  setSpeech(speech: LoopSpeech, origen: 'voz-live' | 'soniox' | 'daemon'): void {
    if (speech.ended && speechText(speech)) this.#speechAt = speech.at;
    this.engine.setSpeech(speech);
    this.#onEvent?.({ type: 'voz', origen, ended: speech.ended });
  }

  aceptarVozLive(
    msg: ParcialSttVozLive | FinalSttVozLive | TextoClienteVozLive,
  ): LoopSpeech | null {
    const speech = this.#vozLive.aceptar(msg, this.#now());
    if (speech) this.setSpeech(speech, 'voz-live');
    return speech;
  }

  aceptarOrdenDaemon(texto: string): LoopSpeech | null {
    const speech = ordenDaemonALoop(texto, this.#now());
    if (speech) this.setSpeech(speech, 'daemon');
    return speech;
  }

  maybeTick(signal: AbortSignal): Promise<boolean> {
    return this.engine.maybeTick(signal);
  }
}

/* ------------------------------------------------------------ skills S5 */

export interface SkillSugerible {
  name: string;
  description: string;
}

export interface SkillSugerida {
  name: string;
  score: number;
  lexicalScore: number;
  semanticScore: number;
}

function tokens(texto: string): Set<string> {
  return new Set(
    texto
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9ñ]+/)
      .filter((t) => t.length > 2),
  );
}

/** Léxico simple y explicable: tokens de la orden presentes en la skill. */
export function lexicalSkillScore(skill: SkillSugerible, query: string): number {
  const enSkill = tokens(`${skill.name} ${skill.description}`);
  let score = 0;
  for (const t of tokens(query)) if (enSkill.has(t)) score += 1;
  return score;
}

/**
 * Sugerencia de skill para la orden en curso con el ranking híbrido S5
 * (léxico + coseno) que ya usa `tools/skills.ts`. Sin embedder, solo léxico.
 * Abstención: si nada supera el suelo, lista vacía (mejor ninguna skill que
 * una skill equivocada empujando al loop). Solo sugiere nombres: el contenido
 * de la skill lo carga el camino de siempre, no la pantalla.
 */
export async function sugerirSkillsMultimodal(
  query: string,
  skills: readonly SkillSugerible[],
  opts: { embedder?: Embedder; limit?: number } = {},
): Promise<SkillSugerida[]> {
  const limit = Math.max(1, Math.min(5, opts.limit ?? 3));
  if (!query.trim() || skills.length === 0) return [];
  if (opts.embedder) {
    try {
      const hits = await hybridRankDetailed({
        query,
        items: skills,
        text: (s) => `${s.name}. ${s.description}`,
        lexical: (s, q) => lexicalSkillScore(s, q),
        embedder: opts.embedder,
        limit,
      });
      return hits.map((h) => ({
        name: h.item.name,
        score: h.score,
        lexicalScore: h.lexicalScore,
        semanticScore: h.semanticScore,
      }));
    } catch {
      // Embedder caído: cae a léxico, como tools/skills.ts. No tumba el loop.
    }
  }
  return skills
    .map((s) => ({
      name: s.name,
      score: lexicalSkillScore(s, query),
      lexicalScore: lexicalSkillScore(s, query),
      semanticScore: 0,
    }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/* ------------------------------------------------------------- dashboard */

export interface FailoverSnapshot {
  modelo: string;
  fallos: number;
  kind: string;
  /** Ms de enfriamiento restantes; 0 = disponible. */
  restanteMs: number;
}

export interface DashboardMultimodal {
  generadoEn: number;
  evals: { nota: string; total: number; porCategoria: Record<string, string> } | null;
  latencias: Record<string, LatencySummary>;
  failover: FailoverSnapshot[];
  sesion: ContadoresSesion | null;
  /** Lo que este proceso no puede saber, dicho en el propio dashboard. */
  limites: string[];
}

/**
 * Dashboard evals/latencias/failover desde datos reales del proceso.
 * `evals: null` significa «sin nota en este proceso», nunca un cero.
 */
export function construirDashboardMultimodal(input: {
  evals?: EvalScore | null;
  latencias: LatenciasMultimodal;
  failover?: readonly FailoverSnapshot[];
  sesion?: ContadoresSesion | null;
  now?: number;
}): DashboardMultimodal {
  const porCategoria: Record<string, string> = {};
  if (input.evals) {
    for (const [cat, nota] of Object.entries(input.evals.porCategoria)) {
      porCategoria[cat] = formatNota(nota);
    }
  }
  return {
    generadoEn: input.now ?? Date.now(),
    evals: input.evals
      ? { nota: formatNota(input.evals.nota), total: input.evals.total, porCategoria }
      : null,
    latencias: input.latencias.snapshot(),
    failover: [...(input.failover ?? [])],
    sesion: input.sesion ?? null,
    limites: [
      'Latencias solo de este proceso y desde su arranque; pa loop en otra terminal no se ve aquí.',
      'Sin evals corridas en este proceso no hay nota: no se inventa.',
      'Hardware real (Windows/iPhone de Nico) sin medir en esta ronda.',
    ],
  };
}

export function dashboardTexto(d: DashboardMultimodal): string {
  const lineas: string[] = ['Dashboard multimodal'];
  lineas.push(
    d.evals
      ? `Evals: nota ${d.evals.nota} (${d.evals.total} tareas)`
      : 'Evals: sin nota en este proceso.',
  );
  const claves = Object.keys(d.latencias).sort();
  if (!claves.length) lineas.push('Latencias: aún sin muestras.');
  for (const clave of claves) {
    const s = d.latencias[clave] as LatencySummary;
    lineas.push(
      `Latencia ${clave}: mediana ${secondsEs(s.medianMs)}, p95 ${secondsEs(s.p95Ms)} (${s.count})`,
    );
  }
  if (!d.failover.length) lineas.push('Failover: ningún circuito abierto ni con fallos.');
  for (const f of d.failover) {
    lineas.push(
      `Failover ${f.modelo}: ${f.kind}, ${f.fallos} fallos, ${
        f.restanteMs > 0 ? `enfriando ${secondsEs(f.restanteMs)}` : 'disponible'
      }`,
    );
  }
  if (d.sesion) {
    lineas.push(
      `Sesión: ${d.sesion.ticks} ticks, ${d.sesion.ejecutados} ejecutados, ` +
        `${d.sesion.descartadosCaducados} caducados, ${d.sesion.descartadosFoco} por foco, ` +
        `${d.sesion.denegadosGate} denegados por Gate.`,
    );
  }
  return lineas.join('\n');
}

function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** HTML mínimo y escapado para la tarjeta del panel. Sin scripts. */
export function dashboardHtml(d: DashboardMultimodal): string {
  const filas = dashboardTexto(d)
    .split('\n')
    .slice(1)
    .map((l) => `<li>${escaparHtml(l)}</li>`)
    .join('');
  return `<section class="multimodal-dashboard"><h2>Multimodal</h2><ul>${filas}</ul></section>`;
}
