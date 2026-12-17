/**
 * Procedural memory as a tool: the model reads, writes and refines its own
 * skills (see src/skills/ for the storage and the auto-creation heuristics).
 *
 * One tool with an action, like `memory`: six separate tool names would cost six
 * chances for the model to forget the capability exists. The write actions are
 * `sequential` because save/improve are read-modify-write on a file and two of
 * them in the same batch could drop a version bump.
 *
 * The interesting action is `suggest`. A model that has to notice on its own
 * that "this task was worth saving" never does — the moment passes and the next
 * run relearns the same procedure. So after a complex, novel task the model
 * hands over the transcript and gets a yes/no plus a ready-made draft. Saving
 * stays an explicit second call: learning must never be a side effect.
 */
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { log } from '../log.js';
import { type Embedder, type EmbeddingCacheStore, hybridRank } from '../memory/semantic.js';
import { decideToSave } from '../skills/autocreate.js';
import type { RepeatTracker } from '../skills/repeats.js';
import { checkSkill, type SelfCheckEnv } from '../skills/selfcheck.js';
import { type SkillStore, scoreSkill } from '../skills/store.js';

export const SKILLS_TOOL_NAME = 'skills';

const SkillsParams = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('list'),
      Type.Literal('read'),
      Type.Literal('save'),
      Type.Literal('improve'),
      Type.Literal('search'),
      Type.Literal('suggest'),
      Type.Literal('disable'),
      Type.Literal('enable'),
      Type.Literal('pin'),
      Type.Literal('unpin'),
      Type.Literal('remove'),
      Type.Literal('check'),
      Type.Literal('accept'),
    ]),
    id: Type.Optional(
      Type.String({
        description: 'read/improve/disable/enable/pin/unpin/remove: skill id (slug).',
      }),
    ),
    name: Type.Optional(
      Type.String({ description: 'save: short name (same name updates version).' }),
    ),
    description: Type.Optional(Type.String({ description: 'save: one-line summary.' })),
    category: Type.Optional(
      Type.String({ description: 'save: e.g. sistema, navegación, escritorio (default general).' }),
    ),
    whenToUse: Type.Optional(Type.String({ description: 'save: user trigger phrase.' })),
    steps: Type.Optional(
      Type.Array(Type.String(), { description: 'save: ordered imperative steps.' }),
    ),
    outward: Type.Optional(
      Type.Boolean({ description: 'save: true if it acts externally (default true).' }),
    ),
    needs: Type.Optional(
      Type.Array(Type.String(), {
        description: 'save: required setup (correo, navegador, casa...).',
      }),
    ),
    tool: Type.Optional(Type.String({ description: 'save: factory tool fab_<id> if any.' })),
    newSteps: Type.Optional(
      Type.Array(Type.String(), { description: 'improve: full replacement steps.' }),
    ),
    reason: Type.Optional(Type.String({ description: 'improve: why steps changed.' })),
    query: Type.Optional(Type.String({ description: 'search: keywords.' })),
    transcript: Type.Optional(
      Type.String({ description: 'suggest: task transcript with tool calls.' }),
    ),
    result: Type.Optional(Type.String({ description: 'suggest: final outcome text.' })),
  }),
);

export interface SkillsToolDeps {
  store: SkillStore;
  /** S5: present only when PA_SEMANTIC_RECALL=1; failures fall back to lexical. */
  semantic?: Embedder;
  /** Caché persistente en SQLite para reutilizar embeddings de habilidades entre arranques. */
  embeddingCache?: EmbeddingCacheStore;
  /** Para el auto-chequeo: qué hay configurado y qué herramientas hay cargadas. */
  checkEnv?: () => SelfCheckEnv | Promise<SelfCheckEnv>;
  /** Recetas repetidas: la oferta «¿la guardo como habilidad?» pendiente de un sí. */
  repeats?: RepeatTracker;
  /** Se leyó una habilidad para seguirla: cuenta un uso (/funciones uso). */
  onUse?: (id: string) => void;
}

export function createSkillsTool(deps: SkillsToolDeps): AgentTool<ReturnType<typeof SkillsParams>> {
  const { store, semantic, embeddingCache, checkEnv, repeats } = deps;
  return {
    name: SKILLS_TOOL_NAME,
    label: 'Skills',
    description: [
      'Procedural memory: reusable SKILL.md recipes for tasks.',
      'list: show all skills (id, name, trigger); read: load steps before repeating a task; search: match keywords.',
      'save: store or update (version++) a skill with ordered imperative steps; set outward=true unless read-only, plus needs/tool for new abilities ("quiero que puedas…").',
      'check: run auto-check on a skill (steps, setup, factory tool); run right after saving a new ability and report gaps.',
      'improve: replace steps with reason from real experience.',
      'suggest: evaluate transcript+result after a novel multi-tool task; if worth=true, save its draft.',
      'disable/enable: toggle; remove: move to trash on explicit request; pin/unpin: prevent archive proposals.',
      'accept: save pending "🔁 … ¿Lo guardo como habilidad?" offer after user says yes.',
    ].join('\n'),
    parameters: SkillsParams(),
    executionMode: 'sequential',
    execute: async (_id, args) => {
      switch (args.action) {
        case 'list': {
          const skills = store.list();
          if (skills.length === 0) {
            return {
              content: [{ type: 'text', text: 'Todavía no hay ningún skill guardado.' }],
              details: { count: 0, ids: [] },
            };
          }
          return {
            content: [
              {
                type: 'text',
                text: skills
                  .map(
                    (skill) =>
                      `- ${skill.id} (v${skill.version}${skill.disabled ? ', desactivada' : ''}${skill.outward ? ', pide permiso' : ''}): ${skill.name} -> ${skill.whenToUse}`,
                  )
                  .join('\n'),
              },
            ],
            details: { count: skills.length, ids: skills.map((skill) => skill.id) },
          };
        }

        case 'read': {
          const id = String(args.id ?? '').trim();
          if (!id) throw new Error('la acción read necesita id');
          const skill = store.read(id);
          if (!skill) {
            return {
              content: [{ type: 'text', text: `No hay ningún skill con id ${id}.` }],
              details: { id, found: false },
            };
          }
          try {
            deps.onUse?.(skill.id);
          } catch {}
          return {
            content: [{ type: 'text', text: store.export(id) }],
            details: { id, found: true, name: skill.name, version: skill.version },
          };
        }

        case 'save': {
          const name = String(args.name ?? '').trim();
          const description = String(args.description ?? '').trim();
          const whenToUse = String(args.whenToUse ?? '').trim();
          const steps = (args.steps ?? []).map((step) => String(step).trim()).filter(Boolean);
          if (!name || !description || !whenToUse || steps.length === 0) {
            throw new Error('la acción save necesita name, description, whenToUse y steps');
          }
          const id = store.save({
            name,
            description,
            category: String(args.category ?? '').trim(),
            whenToUse,
            steps,
            // Ante la duda, pide permiso: solo un false explícito lo quita.
            outward: args.outward !== false,
            needs: (args.needs ?? []).map((need) => String(need)),
            ...(args.tool ? { tool: String(args.tool) } : {}),
          });
          return {
            content: [
              { type: 'text', text: `Skill guardado: ${id} (v${store.read(id)?.version ?? 1}).` },
            ],
            details: { id, version: store.read(id)?.version ?? 1 },
          };
        }

        case 'accept': {
          const draft = repeats?.takePending() ?? null;
          if (!draft) {
            return {
              content: [{ type: 'text', text: 'No tengo ninguna habilidad pendiente de guardar.' }],
              details: { saved: false },
            };
          }
          const id = store.save(draft);
          return {
            content: [
              {
                type: 'text',
                text: `Guardada como habilidad «${draft.name}». Antes de enviar, reservar o gastar nada te pediré permiso.`,
              },
            ],
            details: { saved: true, id },
          };
        }

        case 'improve': {
          const id = String(args.id ?? '').trim();
          const reason = String(args.reason ?? '').trim();
          const newSteps = (args.newSteps ?? []).map((step) => String(step).trim()).filter(Boolean);
          if (!id || !reason || newSteps.length === 0) {
            throw new Error('la acción improve necesita id, newSteps y reason');
          }
          store.improve(id, newSteps, reason);
          return {
            content: [
              {
                type: 'text',
                text: `Skill ${id} mejorado a v${store.read(id)?.version ?? 1}. El motivo y los pasos retirados quedan en ## Notes.`,
              },
            ],
            details: { id, version: store.read(id)?.version ?? 1, steps: newSteps },
          };
        }

        case 'pin':
        case 'unpin': {
          const id = String(args.id ?? '').trim();
          if (!id) throw new Error(`la acción ${args.action} necesita id`);
          const ok = store.setPinned(id, args.action === 'pin');
          const text = !ok
            ? `No tengo ninguna habilidad «${id}».`
            : args.action === 'pin'
              ? `📌 Fijada «${id}»: no te la propondré archivar aunque no se use.`
              : `Soltada «${id}»: puede volver a salir en /funciones archivar si no se usa.`;
          return {
            content: [{ type: 'text', text }],
            details: { id, action: args.action, found: ok },
          };
        }

        case 'disable':
        case 'enable':
        case 'remove': {
          const id = String(args.id ?? '').trim();
          if (!id) throw new Error(`la acción ${args.action} necesita id`);
          const ok =
            args.action === 'remove'
              ? store.remove(id)
              : store.setDisabled(id, args.action === 'disable');
          const done = {
            disable: `Hecho, ya no uso «${id}». Si la quieres de vuelta, dímelo.`,
            enable: `Hecho, vuelvo a usar «${id}».`,
            remove: `Borrada «${id}». Queda en la papelera de habilidades por si acaso.`,
          }[args.action];
          return {
            content: [{ type: 'text', text: ok ? done : `No tengo ninguna habilidad «${id}».` }],
            details: { id, action: args.action, found: ok },
          };
        }

        case 'check': {
          const id = String(args.id ?? '').trim();
          if (!id) throw new Error('la acción check necesita id');
          const skill = store.read(id);
          if (!skill) {
            return {
              content: [{ type: 'text', text: `No tengo ninguna habilidad «${id}».` }],
              details: { id, found: false },
            };
          }
          const result = checkSkill(skill, (await checkEnv?.()) ?? {});
          return {
            content: [{ type: 'text', text: result.summary }],
            details: { id, found: true, ...result },
          };
        }

        case 'search': {
          const query = String(args.query ?? '').trim();
          if (!query) throw new Error('la acción search necesita query');
          let hits = store.search(query);
          if (semantic) {
            // S5: semantic re-rank catches paraphrases the lexical scorer misses.
            try {
              hits = await hybridRank({
                query,
                items: store.list().filter((s) => !s.disabled),
                text: (s) => `${s.name} ${s.description} ${s.whenToUse} ${s.category}`,
                lexical: scoreSkill,
                embedder: semantic,
                limit: 10,
                cache: embeddingCache,
                scope: 'skills',
                entryId: (s) => s.id,
              });
            } catch (err) {
              log.warn('semantic skill search unavailable, lexical fallback', { err: String(err) });
            }
          }
          if (hits.length === 0) {
            return {
              content: [{ type: 'text', text: 'Ningún skill coincide con esa búsqueda.' }],
              details: { count: 0, ids: [] },
            };
          }
          return {
            content: [
              {
                type: 'text',
                text: hits.map((skill) => `- ${skill.id}: ${skill.description}`).join('\n'),
              },
            ],
            details: { count: hits.length, ids: hits.map((skill) => skill.id) },
          };
        }

        case 'suggest': {
          const transcript = String(args.transcript ?? '').trim();
          const result = String(args.result ?? '').trim();
          if (!transcript) throw new Error('la acción suggest necesita transcript');
          const decision = decideToSave(transcript, result, store.list());
          const lines = [decision.reason];
          const draft = decision.draft;
          if (draft) {
            lines.push(
              '',
              'Propuesta:',
              `name: ${draft.name}`,
              `description: ${draft.description}`,
              `category: ${draft.category}`,
              `whenToUse: ${draft.whenToUse}`,
              `steps: ${draft.steps.join(' | ')}`,
              '',
              'Si te parece bien, guárdala con action=save y estos mismos campos.',
            );
          }
          return {
            content: [{ type: 'text', text: lines.join('\n') }],
            details: { worth: decision.worth, reason: decision.reason, draft: draft ?? null },
          };
        }

        default:
          throw new Error(`acción desconocida: ${String(args.action)}`);
      }
    },
  };
}
