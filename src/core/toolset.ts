import type { AgentTool } from '@earendil-works/pi-agent-core';
import {
  type DeferredSpec,
  deferredSpecs,
  LOADER_TOOL_NAME,
  threadAllowToolNames,
} from './capabilities.js';
import { lazySchema, Type } from './lazy-schema.js';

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
 * Tools every Telegram thread may call without asking. The loader is here because it
 * only changes which tools are listed; each call to browser/media still goes through
 * the gate on its own. Without it the safety net asks the user (or is denied when
 * nobody can approve) exactly when the keyword list missed.
 */
export const THREAD_ALLOW_TOOLS: string[] = threadAllowToolNames();

export class ToolLoadout {
  readonly #base: AgentTool[];
  readonly #deferred = new Map<string, { tool: AgentTool; spec: DeferredSpec }>();
  readonly #groups = new Map<string, string[]>();
  /** Preserva el orden de inserción (append-only) para no invalidar el prefijo en caché. */
  readonly #loaded: string[] = [];
  readonly #loadedSet = new Set<string>();
  readonly #extras = new Map<string, AgentTool>();
  readonly #staticLoaderDesc: string;
  #version = 0;

  constructor(
    tools: readonly AgentTool[],
    specs: Record<string, DeferredSpec> = DEFERRED_DEFAULTS,
  ) {
    this.#base = [];
    for (const t of tools) {
      const spec = specs[t.name] ?? autoMcpDeferredSpec(t.name);
      if (spec) {
        this.#deferred.set(t.name, { tool: t, spec });
        const g = spec.group?.trim().toLowerCase();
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
    const byGroup = new Map<string, string[]>();
    const ungrouped: string[] = [];
    for (const [name, { spec }] of this.#deferred) {
      const g = spec.group?.trim().toLowerCase();
      if (g) {
        const list = byGroup.get(g) ?? [];
        list.push(name);
        byGroup.set(g, list);
      } else {
        ungrouped.push(name);
      }
    }
    const segments: string[] = [];
    for (const [g, list] of byGroup) segments.push(`${g}: ${list.join(', ')}`);
    if (ungrouped.length) segments.push(`otras: ${ungrouped.join(', ')}`);
    return `Carga tools por nombre, lista o grupo: ${segments.join(' | ')}.`;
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
    if (!this.#loadedSet.has(name)) {
      this.#loadedSet.add(name);
      this.#loaded.push(name);
      this.#version++;
    }
    return true;
  }

  /** Carga un grupo entero (p. ej. "escritorio") y devuelve las herramientas activadas. */
  loadGroup(group: string): string[] {
    const members = this.#groups.get(group.trim().toLowerCase());
    if (!members) return [];
    const added: string[] = [];
    for (const name of members) {
      if (!this.#loadedSet.has(name) && this.load(name)) added.push(name);
    }
    return added;
  }

  /** Load every deferred tool whose pattern matches the text. Returns what was added. */
  loadFor(text: string): string[] {
    const added: string[] = [];
    for (const [name, { spec }] of this.#deferred) {
      if (!this.#loadedSet.has(name) && spec.pattern.test(text)) {
        this.load(name);
        added.push(name);
      }
    }
    return added;
  }

  #loader(): AgentTool<ReturnType<typeof LoaderParams>> {
    return {
      name: LOADER_TOOL_NAME,
      label: 'Cargar herramienta',
      description: this.#staticLoaderDesc,
      parameters: LoaderParams(),
      executionMode: 'sequential',
      execute: async (_id, args) => {
        const tokens = args.nombre
          .split(/[,;\n]+/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        const baseByLower = new Map(this.#base.map((t) => [t.name.toLowerCase(), t.name]));
        const extraByLower = new Map([...this.#extras.keys()].map((n) => [n.toLowerCase(), n]));
        const loadedNow: string[] = [];
        const alreadyActive: string[] = [];
        const unknown: string[] = [];
        for (const token of tokens) {
          const baseName = baseByLower.get(token);
          const extraName = extraByLower.get(token);
          if (baseName) {
            alreadyActive.push(baseName);
          } else if (extraName) {
            alreadyActive.push(extraName);
          } else if (this.#loadedSet.has(token)) {
            alreadyActive.push(token);
          } else if (this.#deferred.has(token)) {
            this.load(token);
            loadedNow.push(token);
          } else if (this.#groups.has(token)) {
            const members = this.#groups.get(token) ?? [];
            for (const m of members) {
              if (this.#loadedSet.has(m)) {
                alreadyActive.push(m);
              } else {
                this.load(m);
                loadedNow.push(m);
              }
            }
          } else {
            unknown.push(token);
          }
        }
        const uniqueLoaded = [...new Set(loadedNow)];
        const uniqueAlready = [...new Set(alreadyActive)];
        if (uniqueLoaded.length > 0 && unknown.length === 0) {
          const baseText =
            uniqueLoaded.length === 1
              ? `Herramienta "${uniqueLoaded[0]}" cargada. Ya puedes usarla en el siguiente paso.`
              : `Herramientas cargadas: ${uniqueLoaded.join(', ')}. Ya puedes usarlas en el siguiente paso.`;
          const alreadyNote =
            uniqueAlready.length > 0
              ? ` Ya ${uniqueAlready.length === 1 ? 'estaba disponible' : 'estaban disponibles'}: ${uniqueAlready.join(', ')}.`
              : '';
          return {
            content: [{ type: 'text', text: `${baseText}${alreadyNote}` }],
            details: {
              loaded: true,
              names: uniqueLoaded,
              name: uniqueLoaded[0],
              ...(uniqueAlready.length > 0 ? { alreadyActive: uniqueAlready } : {}),
            },
          };
        }
        if (uniqueLoaded.length === 0 && uniqueAlready.length > 0 && unknown.length === 0) {
          const text =
            uniqueAlready.length === 1
              ? `Ya tienes "${uniqueAlready[0]}" disponible; úsala directamente sin cargarla.`
              : `Ya tienes disponibles: ${uniqueAlready.join(', ')}; úsalas directamente sin cargarlas.`;
          return {
            content: [{ type: 'text', text }],
            details: { loaded: false, names: [], alreadyActive: uniqueAlready },
          };
        }
        const pending = [...this.#deferred]
          .filter(([n]) => !this.#loadedSet.has(n))
          .map(([n]) => n);
        const groups = [...this.#groups.keys()];
        const partial = uniqueLoaded.length ? `Cargadas: ${uniqueLoaded.join(', ')}. ` : '';
        const alreadyPrefix = uniqueAlready.length
          ? `Ya disponibles: ${uniqueAlready.join(', ')}. `
          : '';
        const text = `${partial}${alreadyPrefix}No existe la herramienta "${unknown.join(', ') || args.nombre.trim()}" para cargar. Disponibles: ${pending.join(', ') || 'ninguna'}${groups.length ? ` (grupos: ${groups.join(', ')})` : ''}.`;
        return {
          content: [{ type: 'text', text }],
          details: {
            loaded: uniqueLoaded.length > 0,
            names: uniqueLoaded,
            ...(uniqueAlready.length > 0 ? { alreadyActive: uniqueAlready } : {}),
            unknown,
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
  active(): AgentTool[] {
    const loaded = this.#loaded
      .map((n) => this.#deferred.get(n)?.tool)
      .filter((t): t is AgentTool => t !== undefined);
    const stillPending = this.#deferred.size > this.#loadedSet.size;
    return [
      ...this.#base,
      ...(stillPending ? [this.#loader() as AgentTool] : []),
      ...loaded,
      ...this.#extras.values(),
    ];
  }
}
