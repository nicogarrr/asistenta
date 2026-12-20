import type { AgentTool } from '@earendil-works/pi-agent-core';
import { foldAccents } from '../text.js';
import {
  type DeferredSpec,
  deferredSpecs,
  LOADER_TOOL_NAME,
  threadAllowToolNames,
} from './capabilities.js';
import { lazySchema, Type } from './lazy-schema.js';
import { stripVoiceMarker } from './router.js';

/**
 * Conditional tool loading (P8 + optimización de tokens y caché).
 *
 * Every tool definition is sent on every request. Sending ~68 domain tools eagerly burns
 * ~26-30k tokens on a plain "Hola". Keeping only the core universal tools eager and
 * deferring domain tools cuts cold-chat tool overhead by ~80-85%.
 *
 * Cache-stability design:
 * - The loader tool's description is built ONCE (compact grouped catalog) and stays
 *   placed right after the base tools so loading a deferred tool NEVER mutates the
 *   leading `[...base, loader]` prefix (preserving KV/prompt cache).
 * - Loaded tools are appended in deterministic load order.
 * - `cargar_herramienta` accepts a single tool name, a comma-separated list ("computer, windows"),
 *   or a group name ("escritorio", "correo", "dispositivos", ...), loading all in one step.
 */
export type { DeferredSpec };

/** Derivado del catálogo de capacidades (core/capabilities.ts). */
export const DEFERRED_DEFAULTS: Record<string, DeferredSpec> = deferredSpecs();

const MCP_EMPLEO_SPEC: DeferredSpec = {
  group: 'empleo',
  pattern: /\b(empleo|sueldo|salario|trabajo|vacante|n[oó]mina|oferta|tech\s*pay)\b/i,
  purpose: 'salarios y empleo tech en España',
};

const MCP_OTHER_SPEC: DeferredSpec = {
  group: 'mcp',
  pattern: /\bmcp\b/i,
  purpose: 'herramientas MCP externas',
};

function autoMcpDeferredSpec(name: string): DeferredSpec | undefined {
  if (!name.startsWith('mcp_')) return undefined;
  return name.startsWith('mcp_empleo_') ? MCP_EMPLEO_SPEC : MCP_OTHER_SPEC;
}

const LoaderParams = lazySchema(() =>
  Type.Object({
    nombre: Type.String({
      description: 'Nombre de herramienta, lista separada por comas o nombre de grupo a cargar.',
    }),
  }),
);

export { LOADER_TOOL_NAME };

/**
 * Presupuesto de herramientas diferidas cargadas a la vez. Cada esquema diferido
 * medido pesa ~130-1.280 tokens (media de una muestra de 20: ~500) y, sin tope,
 * una herramienta cargada una vez viajaba en TODOS los turnos siguientes del hilo
 * (append-only): cargar un grupo de 12 o ir acumulando dominios convertía el hilo
 * en el modo full que el diferido quería evitar. Con tope, cargar por encima
 * desaloja la cargada hace más tiempo (LRU por carga/uso pedido); la desalojada
 * se puede recargar con el cargador, que sigue listándola. Si una petición
 * desborda el tope, los nombres explícitos tienen prioridad sobre los grupos
 * y el cargador señala lo pendiente para pedirlo después por nombre.
 */
export const MAX_LOADED_TOOLS = 10;

/** Turnos sin uso antes de dejar de enviar el esquema de una herramienta. */
export const LOADED_TOOL_IDLE_TURNS = 30;

/**
 * Tools every Telegram thread may call without asking. The loader is here because it
 * only changes which tools are listed; each call to browser/media still goes through
 * the gate on its own. Without it the safety net asks the user (or is denied when
 * nobody can approve) exactly when the keyword list missed.
 */
export const THREAD_ALLOW_TOOLS: string[] = threadAllowToolNames();

/** Solo para buscar en el catálogo: la llamada a la herramienta conserva su nombre exacto. */
function catalogKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[\s-]+/g, '_');
}

// «Ponme Movistar Plus, el partido de ayer y en mi iPhone…»: precargar TV
// solo para reproducción y sin otro destino en esa misma orden. No ejecuta
// nada ni modifica las decisiones de la Gate.
function pidePartidoMovistar(text: string): boolean {
  if (!/movistar/i.test(text)) return false;
  return text
    .split(/\by\b|[;\n]/i)
    .some(
      (orden) =>
        /(?:^|[.:!?\]]\s*)(?:pon(?:me)?|reproduce)\s+(?:en\s+)?movistar(?:\s*\+|\s+plus\b)[\s,:]+(?:(?:el|la|un|una)\s+)?(?:partido|repetici[oó]n)\b/i.test(
          orden.trim(),
        ) &&
        !/\b(?:iphone|android|m[óo]vil|tel[ée]fono|pc|ordenador|port[áa]til|navegador|chrome|tablet)\b/i.test(
          orden,
        ),
    );
}

// Solo para la precarga de delegate. Una mención, cita o pregunta sobre el
// tema no es un encargo. Los alias nuevos piden un verbo de acción; la
// detección histórica sigue valiendo fuera de citas y negaciones.
const TERMINOS_ENJAMBRE = /\b(?:swar[mn]|enjambre|agentes?)\b/i;
// Las comillas simples son ambiguas con apóstrofos. El resto, aunque se
// queden abiertas, interrumpen la detección hasta el final de la línea.
const CITAS_DELEGACION =
  /\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*(?:\x60|(?=\n|$))|«[^«»\n]*(?:»|(?=\n|$))|“[^“”\n]*(?:”|(?=\n|$))|‘[^‘’\n]*(?:’|(?=\n|$))|"[^"\n]*(?:"|(?=\n|$))|'[^'\n]*'/g;
const CABECERA_NOTA =
  /^\[(?:nota de voz transcrita|[aá]lbum de \d+ audios)(?: \(audio largo:[^\]]*\))?\]\s*/gim;
const INTRO_DELEGACION = /^[¿¡\s]*(?:(?:oye|vale|ok|perfecto|venga|por favor)\b[\s,:]+)*/;
const CONSULTA_DELEGACION =
  /^(?:(?:explicame|dime|cuentame|puedes explicarme)\s+)?(?:que|como|por que|para que|cuantos?|hablame de|noticias?|titular(?:es)?|ejemplo|traduce)\b/;
const NEGACION_DELEGACION = /\b(?:no(?!\s+solo\b)|nunca|jamas|sin|evita|en vez de|en lugar de)\b/;
const ORDEN_ENJAMBRE =
  /^(?:(?:puedes|podrias|vamos a)\s+)?(?:haz(?:me)?|hacer|monta(?:me|r)?|arma(?:me|r)?|crea(?:me|r)?|usa(?:me|r)?|activa(?:me|r)?|lanza(?:me|r)?)\s+(?:(?:un|el)\s+)?(?:modo\s+)?(?:swar[mn]|enjambre)(?!\s+de\s+(?!agentes\b))\b/;
const ORDEN_AGENTES =
  /^(?:(?:puedes|podrias|vamos a)\s+)?(?:lanza(?:me|r)?|usa(?:me|r)?|activa(?:me|r)?|arranca(?:me|r)?|pon(?:me|er)?)\s+(?:(?:a|los|otros)\s+)?(?:\d{1,2}|un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s+agentes?\b(?!\s+(?:de (?:policia|viajes|seguridad)|inmobiliarios|comerciales|secretos)\b)/;
const PRECARGA_JUEGO = /\b(?:steam|xbox|playstation|partida|videojuego)\b/;

function pideDelegacion(text: string, patron: RegExp): boolean {
  if (!patron.test(text) && !TERMINOS_ENJAMBRE.test(text)) return false;
  if (/^\s*\[mensaje reenviado\b/i.test(text)) return false;
  const literal = text
    .replace(/^[ \t]*>[^\n]*/gm, '')
    .replace(CITAS_DELEGACION, ' ')
    .replace(CABECERA_NOTA, '');
  return foldAccents(literal)
    .split(/[.!?;\n]+|\b(?:pero|en cambio)\s+/)
    .some((part) => {
      const clause = part.replace(INTRO_DELEGACION, '');
      if (CONSULTA_DELEGACION.test(clause)) return false;
      const at = clause.search(patron);
      if (at >= 0 && !NEGACION_DELEGACION.test(clause.slice(0, at))) return true;
      return (
        ORDEN_AGENTES.test(clause) || (ORDEN_ENJAMBRE.test(clause) && !PRECARGA_JUEGO.test(clause))
      );
    });
}

export class ToolLoadout {
  readonly #base: AgentTool[];
  readonly #deferred = new Map<string, { tool: AgentTool; spec: DeferredSpec }>();
  readonly #groups = new Map<string, string[]>();
  /** Preserva el orden de inserción (append-only) para no invalidar el prefijo en caché. */
  readonly #loaded: string[] = [];
  /** null marca una clave ambigua: solo sirve el nombre exacto. */
  readonly #byKey = new Map<string, string | null>();
  readonly #extras = new Map<string, AgentTool>();
  readonly #staticLoaderDesc: string;
  #version = 0;
  /** El reloj no avanza al refrescar las herramientas dentro de un turno. */
  #clock = 0;
  /** Mapa en orden LRU, independiente del orden de envío estable de #loaded. */
  readonly #touched = new Map<string, number>();

  constructor(
    tools: readonly AgentTool[],
    specs: Record<string, DeferredSpec> = DEFERRED_DEFAULTS,
  ) {
    this.#base = [];
    for (const t of tools) {
      const spec =
        (Object.hasOwn(specs, t.name) ? specs[t.name] : undefined) ?? autoMcpDeferredSpec(t.name);
      if (spec) {
        this.#deferred.set(t.name, { tool: t, spec });
        for (const name of [t.name, ...(spec.aliases ?? [])]) {
          const key = catalogKey(name);
          const prev = this.#byKey.get(key);
          this.#byKey.set(key, prev === undefined || prev === t.name ? t.name : null);
        }
        const g = spec.group && catalogKey(spec.group);
        if (g) {
          const list = this.#groups.get(g) ?? [];
          list.push(t.name);
          this.#groups.set(g, list);
        }
      } else {
        this.#base.push(t);
      }
    }
    this.#staticLoaderDesc = this.#buildStaticCatalogDescription();
  }

  #buildStaticCatalogDescription(): string {
    if (this.#deferred.size === 0) return 'Carga herramientas bajo demanda.';
    // Si son pocas (p.ej. tests o subconjuntos pequeños), incluye su propósito breve.
    if (this.#deferred.size <= 6) {
      const items = [...this.#deferred].map(([n, d]) => `${n} (${d.spec.purpose})`);
      return `Activa herramientas bajo demanda: ${items.join('; ')}. Acepta un nombre o varios separados por comas.`;
    }
    // Catálogo agrupado ultra-compacto (~550 chars para ~60 herramientas) y estático:
    // no cambia al cargar herramientas, manteniendo el prefijo de caché intacto.
    const segments: string[] = [];
    for (const [g, list] of this.#groups) segments.push(`${g}: ${list.join(', ')}`);
    const ungrouped = [...this.#deferred].filter(([, d]) => !d.spec.group?.trim()).map(([n]) => n);
    if (ungrouped.length) segments.push(`otras: ${ungrouped.join(', ')}`);
    return `Carga por nombre, lista separada por comas o grupo:nombre (máx. ${MAX_LOADED_TOOLS} diferidas): ${segments.join(' | ')}.`;
  }

  /** Changes whenever the active set changes, so callers can tell cheaply. */
  get version(): number {
    return this.#version;
  }

  get loaded(): string[] {
    return [...this.#loaded];
  }

  /**
   * Late registration for factory-built tools: appended to the active set and
   * bumps the version, so the next turn's context carries them without
   * rebuilding the agent. Removal is by name and also bumps.
   */
  registerExtra(tool: AgentTool): void {
    if (
      this.#extras.has(tool.name) ||
      this.#base.some((t) => t.name === tool.name) ||
      this.#deferred.has(tool.name)
    )
      return;
    this.#extras.set(tool.name, tool);
    this.#version++;
  }

  unregisterExtra(name: string): void {
    if (this.#extras.delete(name)) this.#version++;
  }

  load(name: string): boolean {
    if (!this.#deferred.has(name)) return false;
    this.#activate([name]);
    return true;
  }

  /** Usarla cuenta aunque el modelo no haya tenido que volver a pedirla al cargador. */
  markUsed(name: string): void {
    if (this.#touched.delete(name)) this.#touched.set(name, this.#clock);
  }

  /**
   * Un único lote para nombres, grupos y precarga. Primero se decide qué cabe.
   * Al tocar los seleccionados al final del mapa, el desalojo solo afecta a los
   * anteriores que nadie pidió. Una herramienta no figura dos veces en el recibo.
   */
  #activate(names: Iterable<string>) {
    const requested = [...new Set(names)];
    const added: string[] = [];
    const already: string[] = [];
    for (const name of requested.slice(0, MAX_LOADED_TOOLS)) {
      if (this.#touched.has(name)) {
        this.markUsed(name);
        already.push(name);
      } else {
        this.#touched.set(name, this.#clock);
        this.#loaded.push(name);
        this.#version++;
        added.push(name);
      }
    }
    for (const victim of this.#touched.keys()) {
      if (this.#touched.size <= MAX_LOADED_TOOLS) break;
      this.#drop(victim);
    }
    return { added, already, deferred: requested.slice(MAX_LOADED_TOOLS) };
  }

  #drop(name: string): void {
    this.#touched.delete(name);
    this.#loaded.splice(this.#loaded.indexOf(name), 1);
    this.#version++;
  }

  /** Carga los miembros del grupo que caben y devuelve las nuevas activaciones. */
  loadGroup(group: string): string[] {
    return this.#activate(this.#groups.get(catalogKey(group)) ?? []).added;
  }

  /** Precarga por patrón en el orden del catálogo, con el mismo límite que el cargador. */
  loadFor(prompt: string): string[] {
    // «Por voz desde /voz» no pide cámara ni micrófono. Dejar la marca en
    // la consulta renovaba media en cada turno y podía expulsar otra herramienta.
    const text = stripVoiceMarker(prompt);
    const matches: string[] = [];
    // Una captura del teléfono no necesita los esquemas del PC y de tres
    // controladores de iPhone. Conserva los destinos explícitos y el cargador.
    const stardive = /\b(?:stardive|ictrl|movil_control)\b/i.test(text);
    const mobile =
      stardive ||
      (this.#deferred.has('movil_control') &&
        /\b(?:iphone|android|m[óo]vil|tel[ée]fono)\b/i.test(text));
    const remoteScreen = mobile || /\b(?:tele|tv|televisi[óo]n|webos)\b/i.test(text);
    const desktop =
      /\b(?:pc|windows|ordenador|port[áa]til|escritorio|monitor|rat[óo]n|teclado)\b/i.test(text);
    const wda = /\b(?:wda|webdriveragent)\b/i.test(text);
    for (const [name, { spec }] of this.#deferred) {
      if (spec.pattern.global || spec.pattern.sticky) spec.pattern.lastIndex = 0;
      const matchesIntent =
        name === 'delegate' && spec === DEFERRED_DEFAULTS.delegate
          ? pideDelegacion(text, spec.pattern)
          : spec.pattern.test(text);
      if (
        !matchesIntent &&
        !(name === 'tv' && spec === DEFERRED_DEFAULTS.tv && pidePartidoMovistar(text))
      )
        continue;
      if (remoteScreen && !desktop && name === 'computer') continue;
      if (mobile && name === 'iphone_pantalla' && (stardive || !wda)) continue;
      if (stardive && name === 'iphone_orden') continue;
      matches.push(name);
    }
    return this.#activate(matches).added;
  }

  #loader(): AgentTool<ReturnType<typeof LoaderParams>> {
    return {
      name: LOADER_TOOL_NAME,
      label: 'Cargar herramienta',
      description: this.#staticLoaderDesc,
      parameters: LoaderParams(),
      executionMode: 'sequential',
      execute: async (_id, args) => {
        const eager = new Map(
          [...this.#base.map((t) => t.name), ...this.#extras.keys()].map((n) => [catalogKey(n), n]),
        );
        const explicit = new Set<string>();
        const groups = new Set<string>();
        const available = new Set<string>();
        const unknown = new Set<string>();
        for (const part of args.nombre.split(/[,;\n]+|\s+(?:y|and)\s+/i)) {
          const token = part.trim();
          if (!token) continue;
          // «correo» es una herramienta y también un grupo. El nombre gana
          // salvo que se pida el grupo explícitamente («grupo:correo»).
          const group = /^(?:grupo|group)\s*:\s*/i.exec(token);
          const key = catalogKey(token.slice(group?.[0].length ?? 0));
          const active = eager.get(key);
          const name = this.#deferred.has(token) ? token : this.#byKey.get(key);
          if (!group && active) available.add(active);
          else if (!group && name) explicit.add(name);
          else if (this.#groups.has(key)) groups.add(key);
          else unknown.add(token);
        }
        const { added, already, deferred } = this.#activate([
          ...explicit,
          ...[...groups].flatMap((key) => this.#groups.get(key) ?? []),
        ]);
        const alreadyActive = [...available, ...already];
        const notes: string[] = [];
        if (added.length) {
          notes.push(
            added.length === 1
              ? `Herramienta "${added[0]}" cargada. Ya puedes usarla en el siguiente paso.`
              : `Herramientas cargadas: ${added.join(', ')}. Ya puedes usarlas en el siguiente paso.`,
          );
        }
        if (alreadyActive.length) notes.push(`Ya disponibles: ${alreadyActive.join(', ')}.`);
        if (deferred.length) {
          notes.push(
            `Límite de ${MAX_LOADED_TOOLS} diferidas. Pide después por nombre: ${deferred.join(', ')}.`,
          );
        }
        if (unknown.size || !notes.length) {
          const pending = [...this.#deferred.keys()].filter((name) => !this.#touched.has(name));
          notes.push(
            `No existe la herramienta "${[...unknown].join(', ') || args.nombre.trim()}" para cargar. Disponibles: ${pending.join(', ') || 'ninguna'}.`,
          );
        }
        return {
          content: [{ type: 'text', text: notes.join(' ') }],
          details: {
            loaded: added.length > 0,
            names: added,
            ...(added.length ? { name: added[0] } : {}),
            ...(alreadyActive.length ? { alreadyActive } : {}),
            ...(deferred.length ? { deferred } : {}),
            ...(unknown.size ? { unknown: [...unknown] } : {}),
          },
        };
      },
    };
  }

  /**
   * Tools to send now: base + stable loader (while pending) + loaded in append order + extras.
   * Keeping the loader right after base with a static description ensures `[...base, loader]`
   * stays byte-identical across tool loads for prompt caching.
   */
  active(advanceTurn = true): AgentTool[] {
    if (advanceTurn) this.#clock++;
    // Caducidad: lo no vuelto a pedir en LOADED_TOOL_IDLE_TURNS turnos deja de
    // viajar. Recargable con el cargador (el catálogo no cambia).
    for (const name of [...this.#loaded]) {
      if (this.#clock - (this.#touched.get(name) ?? 0) > LOADED_TOOL_IDLE_TURNS) {
        this.#drop(name);
      }
    }
    const loaded = this.#loaded
      .map((n) => this.#deferred.get(n)?.tool)
      .filter((t): t is AgentTool => t !== undefined);
    const stillPending = this.#deferred.size > this.#touched.size;
    return [
      ...this.#base,
      ...(stillPending ? [this.#loader() as AgentTool] : []),
      ...loaded,
      ...this.#extras.values(),
    ];
  }
}
