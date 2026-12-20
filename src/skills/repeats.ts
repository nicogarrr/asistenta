/** Recetas repetidas: borradores locales e inertes. Conserva la aceptación de ofertas antiguas. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Inbound } from '../channels/types.js';
import { looksLikeCredential } from '../memory.js';
import { aprendizajeTurnoPermitido } from '../personal/contexto.js';
import { isOwnerDm } from '../vigilante.js';
import type { RunStep } from './lessons.js';
import { serializeSkillMarkdown } from './store.js';
import type { Skill, SkillDraft } from './types.js';

/** Veces que tiene que repetirse la misma receta antes de ofrecerla. */
export const REPEAT_THRESHOLD = 3;
/** Herramientas/acciones distintas mínimas para que sea una receta. */
export const MIN_DISTINCT_STEPS = 3;
/** Recetas vistas que se recuerdan; las más antiguas se olvidan. */
export const MAX_TRACKED = 200;

/** Mirar y apuntar no es una receta: no cuentan. */
const IGNORED = new Set(['read', 'list', 'memory', 'skills', 'done', 'ask', 'cargar_herramienta']);

const LABEL = /^[a-z][a-z0-9_-]{0,29}$/;

interface Entry {
  count: number;
  offered: boolean;
  seen: number;
}

const CHECKED: ReadonlyMap<string, string> = new Map([
  ['list', 'Listar los archivos pertinentes.'],
  ['read', 'Leer los archivos pertinentes.'],
  ['memory: recall', 'Consultar las notas pertinentes.'],
  ['web: public_search', 'Buscar fuentes públicas.'],
  ['web: fetch', 'Leer las fuentes seleccionadas.'],
  ['fetch', 'Leer la fuente seleccionada.'],
  ['browser: snapshot', 'Revisar el estado de la página.'],
]);
const NON_STEPS = new Set(['done', 'cargar_herramienta']);
// Fuera de memoria y con prefijo oculto, incluso si una bóveda abarca todo el estado.
export const REPEAT_DRAFTS_DIR = '.borradores-habilidades';

type ConversationResult = {
  steps: readonly RunStep[];
  error: string | null;
  blocked: number;
  toolErrors: number;
  toolCalls: number;
  stopReason: string;
};

// This classifier runs on adapter metadata. Text and tool outputs never enter the writer.
export function conversationRepeatId(opts: {
  stateDir: string;
  inbound: Inbound;
  ownerId: number | null;
  external: boolean;
  tainted: boolean;
  panel: boolean;
}): string | null {
  const { inbound: m } = opts;
  if (
    opts.external ||
    opts.tainted ||
    opts.panel ||
    !m.authorised ||
    m.isGroup ||
    !isOwnerDm(m, opts.ownerId) ||
    !m.messageId.trim() ||
    m.forwardedFrom ||
    m.replyQuote ||
    m.replyQuotePart ||
    m.replyToMessageId ||
    !m.text.trim() ||
    looksLikeCredential(m.text) ||
    !aprendizajeTurnoPermitido(opts.stateDir, 'automatico', m.text)
  )
    return null;
  return fingerprint([m.channel, m.account, m.chatId, m.messageId]);
}

function fingerprint(parts: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function completedReadingRecipe(result: ConversationResult): string[] | null {
  const completed =
    result.stopReason === 'stop' ||
    (result.stopReason === 'toolUse' && result.steps.at(-1)?.tool === 'done');
  if (
    !completed ||
    result.error !== null ||
    result.blocked !== 0 ||
    result.toolErrors !== 0 ||
    result.toolCalls !== result.steps.length
  )
    return null;
  const recipe = new Set<string>();
  for (const step of result.steps) {
    if (!step.ok || step.warn) return null;
    if (NON_STEPS.has(step.tool) && !step.action) continue;
    const key = step.action ? `${step.tool}: ${step.action}` : step.tool;
    if (!CHECKED.has(key)) return null;
    recipe.add(key);
  }
  return recipe.size >= MIN_DISTINCT_STEPS ? [...recipe] : null;
}

interface State {
  entries: Record<string, Entry>;
  automatic: Record<string, { turns: string[]; seen: number; written?: boolean }>;
  pending: { key: string; draft: SkillDraft } | null;
}

export interface RepeatOffer {
  key: string;
  draft: SkillDraft;
  /** Una línea para el final de la respuesta. */
  line: string;
}

/** La receta del turno: pasos que funcionaron, sin repetir, en orden. */
export function recipeOf(steps: readonly RunStep[]): string[] {
  const out: string[] = [];
  for (const step of steps) {
    if (!step.ok || IGNORED.has(step.tool) || !LABEL.test(step.tool)) continue;
    const action = LABEL.test(step.action) ? step.action : '';
    const key = action ? `${step.tool}: ${action}` : step.tool;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

function sameRecipe(skill: Skill, recipe: readonly string[]): boolean {
  const steps = new Set(skill.steps);
  return recipe.every((step) => steps.has(step));
}

export class RepeatTracker {
  readonly #file: string;
  readonly #draftsDir: string | undefined;
  #state: State;

  constructor(file: string, draftsDir?: string) {
    this.#file = file;
    this.#draftsDir = draftsDir;
    this.#state = this.#load();
  }

  /** Oferta pendiente de un sí, si la hay. */
  get pending(): { key: string; draft: SkillDraft } | null {
    return this.#state.pending;
  }

  /**
   * Apunta la receta de un turno. Devuelve una oferta la vez que llega a
   * REPEAT_THRESHOLD, si no hay ya una habilidad con esos pasos y no se ofreció.
   */
  observe(
    steps: readonly RunStep[],
    existing: readonly Skill[],
    now = Date.now(),
  ): RepeatOffer | null {
    const recipe = recipeOf(steps);
    if (recipe.length < MIN_DISTINCT_STEPS) return null;
    const key = [...recipe].sort().join(' | ');
    const entry = this.#state.entries[key] ?? { count: 0, offered: false, seen: now };
    entry.count += 1;
    entry.seen = now;
    this.#state.entries[key] = entry;
    let offer: RepeatOffer | null = null;
    if (
      entry.count >= REPEAT_THRESHOLD &&
      !entry.offered &&
      !existing.some((skill) => sameRecipe(skill, recipe))
    ) {
      entry.offered = true;
      const tools = [...new Set(recipe.map((step) => step.split(':')[0]))];
      const draft: SkillDraft = {
        name: `Receta ${tools.join(' + ')}`,
        description: `Lo que hago a menudo con ${tools.join(', ')}`,
        category: 'repetidas',
        whenToUse: `Cuando me pidan otra vez lo que hice con ${tools.join(', ')}.`,
        steps: recipe,
        notes: [`Ofrecida tras repetirse ${entry.count} veces.`],
        outward: true,
      };
      this.#state.pending = { key, draft };
      offer = {
        key,
        draft,
        line: `🔁 Esto ya lo he hecho ${entry.count} veces (${tools.join(', ')}). ¿Lo guardo como habilidad? Dime «sí, guárdala».`,
      };
    }
    this.#prune();
    this.#save();
    return offer;
  }

  /** Guarda un borrador aislado, nunca una habilidad activa ni una oferta aceptable por el modelo. */
  observeConversation(
    message: string,
    result: ConversationResult,
    existing: readonly Skill[],
    now = Date.now(),
  ): string | null {
    if (!this.#draftsDir || !/^[0-9a-f]{64}$/.test(message)) return null;
    const recipe = completedReadingRecipe(result);
    if (!recipe || existing.some((skill) => sameRecipe(skill, recipe))) return null;
    const key = fingerprint(recipe);
    const entries = this.#state.automatic;
    const entry = entries[key] ?? { turns: [], seen: now };
    if (entry.written) return null;
    if (Object.entries(entries).some(([k, e]) => k !== key && e.turns.includes(message)))
      return null;
    if (!entry.turns.includes(message) && entry.turns.length < REPEAT_THRESHOLD) {
      entry.turns.push(message);
      entry.seen = now;
      entries[key] = entry;
      const keys = Object.keys(entries);
      if (keys.length > MAX_TRACKED) {
        keys
          .filter((k) => k !== key)
          .sort((a, b) => (entries[a]?.seen ?? 0) - (entries[b]?.seen ?? 0))
          .slice(0, keys.length - MAX_TRACKED)
          .forEach((k) => {
            delete entries[k];
          });
      }
      if (!this.#save()) {
        this.#state = this.#load();
        return null;
      }
    }
    if (entry.turns.length < REPEAT_THRESHOLD) return null;
    const id = `repetida-${key.slice(0, 16)}`;
    const dir = join(this.#draftsDir, id);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(dir, 'SKILL.md'),
        serializeSkillMarkdown({
          id,
          name: `Receta de lectura ${key.slice(0, 8)}`,
          description: 'Borrador de una secuencia de lectura observada en turnos privados.',
          category: 'repetidas',
          whenToUse: 'Solo para revisión manual. No es una instrucción activa.',
          steps: recipe.map((step) => CHECKED.get(step) ?? ''),
          notes: ['Observada en 3 mensajes distintos. No autoriza herramientas ni acciones.'],
          disabled: true,
          outward: true,
          version: 1,
          trust: 'community',
          createdAt: now,
          updatedAt: now,
        }),
        { encoding: 'utf8', mode: 0o600, flag: 'wx' },
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return null;
      entry.written = true;
      this.#save();
      return null;
    }
    entry.written = true;
    this.#save();
    return id;
  }

  /** El dueño dijo que sí: devuelve la receta pendiente y la quita. */
  takePending(): SkillDraft | null {
    const pending = this.#state.pending;
    if (!pending) return null;
    this.#state.pending = null;
    this.#save();
    return pending.draft;
  }

  #prune(): void {
    const keys = Object.keys(this.#state.entries);
    if (keys.length <= MAX_TRACKED) return;
    keys
      .sort((a, b) => (this.#state.entries[a]?.seen ?? 0) - (this.#state.entries[b]?.seen ?? 0))
      .slice(0, keys.length - MAX_TRACKED)
      .forEach((key) => {
        delete this.#state.entries[key];
      });
  }

  #load(): State {
    try {
      if (!existsSync(this.#file)) return { entries: {}, automatic: {}, pending: null };
      const raw = JSON.parse(readFileSync(this.#file, 'utf8')) as Partial<State>;
      const entries =
        raw.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries)
          ? raw.entries
          : {};
      const pending =
        raw.pending && typeof raw.pending === 'object' && Array.isArray(raw.pending.draft?.steps)
          ? raw.pending
          : null;
      const automatic = Object.fromEntries(
        Object.entries(raw.automatic ?? {}).filter(
          ([key, entry]) =>
            /^[0-9a-f]{64}$/.test(key) &&
            Array.isArray(entry?.turns) &&
            entry.turns.length <= REPEAT_THRESHOLD &&
            new Set(entry.turns).size === entry.turns.length &&
            entry.turns.every((turn) => typeof turn === 'string' && /^[0-9a-f]{64}$/.test(turn)) &&
            typeof entry.seen === 'number',
        ),
      );
      return { entries, automatic, pending };
    } catch {
      // Un fichero roto no tumba nada: se empieza de cero.
      return { entries: {}, automatic: {}, pending: null };
    }
  }

  #save(): boolean {
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      const tmp = `${this.#file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.#state), { mode: 0o600 });
      renameSync(tmp, this.#file);
      return true;
    } catch {
      // Sin disco no se ofrece nada nuevo; el turno sigue igual.
      return false;
    }
  }
}
