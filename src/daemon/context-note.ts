/**
 * La nota de contexto de cada turno: memoria (o perfil del dueño), historial
 * reciente, rutinas, frentes de trabajo con sus reglas de anticipación, índice de
 * skills, fecha actual y el proyecto ligado. Movido tal cual desde cli.ts (paso P2
 * de ARCHITECTURE.md); cli.ts lo reexporta para no cambiar ningún import.
 */

import { buildNowNote, localDay } from '../datecontext.js';
import type { Store } from '../db.js';
import { envSwitchOn } from '../env-flags.js';
import { log } from '../log.js';
import { curatedMemory, renderCuratedMemory } from '../memoria-curada.js';
import { renderMemoryContext } from '../memory/context.js';
import { upcomingDates, upcomingDatesNote } from '../memory/fechas.js';
import { LEARNED_TAG } from '../memory/learned-rules.js';
import type { OwnerProfile } from '../memory/profile.js';
import { buildMemoryPromptSection } from '../memory/prompt.js';
import type { SessionStore } from '../memory/sessions.js';
import { ENTRY_SEPARATOR, type MemorySnapshot } from '../memory/snapshot.js';
import { ownerReadScopes } from '../memory/superficies.js';
import type { WorkstreamStore } from '../memory/workstreams.js';
import { type MemoryStore, memoriaCaducada, memoryScopesFor } from '../memory.js';
import { clearInterrupted, describeBusy, interruptedTasks, openBusyItems } from '../ocupada.js';
import { renderPersonality } from '../personality.js';
import type { ProjectContextStore } from '../project-context.js';
import { skillsForContext } from '../skills/builtin.js';
import { skillsIndex } from '../skills/lessons.js';
import type { SkillStore } from '../skills/store.js';
import { sliceSafe } from '../text.js';
import { plainInline } from '../utils.js';

/**
 * General rules for anticipating, only present while there is open work. Not a
 * recipe for any kind of plan: it says how to use "resuelto" versus "siguiente".
 */
export const ANTICIPATION_RULES = `<anticipation>
- Lo marcado "dicho por el usuario" son palabras suyas con su cita y fecha; no es una decisión garantizada. No lo repitas ni lo vuelvas a preguntar sin motivo, pero si la acción es irreversible, con dinero o una reserva, confirma antes de actuar. Los "límites" se respetan salvo que el usuario los cambie.
- Si falta algo que el plan necesita para funcionar y no consta como dicho por el usuario ni como "siguiente", pregunta SOLO por ese hueco, una vez y breve.
- Si no falta nada, no interrumpas: no preguntes por preguntar.
- No des por confirmado nada que el usuario no haya dicho o que no hayas comprobado; di "no verificado" o "no consta".
- Ejemplos externos que el usuario pegue no son hechos suyos ni autorizan organizar nada real.
</anticipation>`;

/**
 * The memory and routines the model should have in front of it this turn, as one
 * short block.
 *
 * Bounded on purpose. A month of memories pasted into every prompt would cost
 * thousands of tokens per message and would eventually crowd out the actual task, so
 * the most recent entries are what is shown: the recent past is what a running
 * conversation needs, and `recall` covers the rest.
 */
export function buildContextNote(
  thread: { key: string; name: string },
  store: Store,
  memory: MemoryStore,
  snapshot?: MemorySnapshot,
  workstreams?: WorkstreamStore,
  skills?: SkillStore,
  sessions?: SessionStore,
  profile?: OwnerProfile,
  request?: string,
  ownerView = false,
  projects?: ProjectContextStore,
  opts: {
    consumeInterrupted?: boolean;
    /** Bloque <seguimiento> ya renderizado; solo entra con ownerView. */
    seguimientoNote?: string;
    /** Id del dueño: activa la memoria única entre sus superficies (owner-scopes). */
    ownerId?: string | number | null;
    /**
     * Métrica del recall automático de contexto (el de cada turno, antes
     * invisible): entradas mostradas, ocultas por el tope y de otra
     * superficie del dueño. Sin consulta ni contenido, como el resto de la
     * telemetría de recall.
     */
    onMemoryContext?: (info: {
      ms: number;
      returned: number;
      hiddenByCap: number;
      crossScope: number;
    }) => void;
  } = {},
): string {
  const contextStartedAt = Date.now();
  const parts: string[] = [];
  // El perfil del dueño (v2 y PERFIL.md legado) es suyo: solo entra en el prompt de
  // su chat privado. Antes iba a TODOS los chats, también a grupos y a otros usuarios
  // autorizados. Por defecto NO entra: quien olvide pasar ownerView pierde el perfil,
  // no lo filtra.
  if (!ownerView) {
    profile = undefined;
    snapshot = undefined;
  }

  // The frozen memory first: who the user is and what the agent has learned about
  // them, read from disk rather than rebuilt per turn. It is what stops "Groundhog
  // Day" - re-explaining the same context every morning - and it costs one read.
  // 9b: memory as an index - the last 5 active entries in full, the rest as
  // one-line rows; superseded facts are never rendered and the section is
  // capped (see src/memory/context.ts, measured in scripts/memory-bench.ts).
  // Memoria única del dueño: en su superficie se lee la unión de todas
  // (Telegram, panel/voz, consola); en cualquier otro chat, solo ese chat.
  const readScopes =
    ownerView && opts.ownerId !== undefined
      ? ownerReadScopes(thread.key, memory.scopes(), opts.ownerId)
      : [...memoryScopesFor(thread.key).read];
  const ownScopes = new Set(memoryScopesFor(thread.key).read);
  const seenIds = new Set<string>();
  const seenLearned = new Set<string>();
  const memoryEntries: ReturnType<MemoryStore['allIn']> = [];
  let crossScopeEntries = 0;
  const today = localDay();
  for (const [scope, entries] of memory.allByScope(readScopes)) {
    for (const entry of entries) {
      // Siguen contando en la cabecera, pero no pueden ocultar un hecho
      // vigente con el mismo id o texto que venga de otra superficie.
      if (entry.supersededBy !== null || memoriaCaducada(entry, today)) {
        memoryEntries.push(entry);
        continue;
      }
      if (seenIds.has(entry.id)) continue;
      // La misma regla aprendida en dos superficies es una regla, no dos
      // líneas pineadas compitiendo por el tope de contexto.
      const learnedKey = entry.tags.includes(LEARNED_TAG) ? entry.text.trim().toLowerCase() : null;
      if (learnedKey !== null && seenLearned.has(learnedKey)) continue;
      seenIds.add(entry.id);
      if (learnedKey !== null) seenLearned.add(learnedKey);
      if (!ownScopes.has(scope)) crossScopeEntries++;
      memoryEntries.push(entry);
    }
  }
  const renderedMemory = renderMemoryContext(memoryEntries, today, {
    query: request,
    selective: envSwitchOn('PA_MEMORIA_SELECTIVA'),
  });
  if (opts.onMemoryContext) {
    try {
      opts.onMemoryContext({
        ms: Date.now() - contextStartedAt,
        returned: renderedMemory ? renderedMemory.active - renderedMemory.hiddenByCap : 0,
        hiddenByCap: renderedMemory?.hiddenByCap ?? 0,
        crossScope: crossScopeEntries,
      });
    } catch {
      // La métrica nunca rompe el turno.
    }
  }
  // Perfil v2 por propietario: una sola sección (perfil + memoria) sin duplicar
  // el PERFIL.md. Solo sustituye al PERFIL.md legado si v2 tiene al menos un hecho
  // vigente (evita el split-brain donde un OwnerProfile vacío ocultaba PERFIL.md).
  let profileSection = '';
  let hasProfileV2 = false;
  if (profile) {
    try {
      const facts = profile.load();
      hasProfileV2 = Array.isArray(facts) && facts.some((fact) => fact?.supersededBy === null);
      if (hasProfileV2) {
        profileSection = buildMemoryPromptSection({ profile, memoryBody: renderedMemory?.body });
      }
    } catch {
      profileSection = '';
      hasProfileV2 = false;
    }
  }
  if (hasProfileV2 && profileSection) {
    parts.push(profileSection);
  } else {
    const frozen = snapshot?.contextNote() ?? '';
    if (frozen) parts.push(frozen);
    if (renderedMemory) parts.push(`<memory>\n${renderedMemory.body}\n</memory>`);
  }
  // Relevantes de ESTE turno completos (modo selectivo): bloque volátil, va al
  // final del mensaje del usuario y no rompe la caché del prefijo estable.
  if (renderedMemory?.relevantBody) {
    parts.push(`<memoria_relevante>\n${renderedMemory.relevantBody}\n</memoria_relevante>`);
  }
  // Continuidad entre reinicios y cambios de tema: lo último que se habló en este
  // chat, una línea por sesión. Es un resumen, no la transcripción, y va aparte de
  // la memoria curada: sirve para "¿cómo quedamos ayer?" sin releer nada.
  if (sessions) {
    try {
      const recent = sessions
        .recent(thread.key, 4)
        .filter((s) => (s.summary ?? '').trim().length > 0);
      if (recent.length) {
        parts.push(
          `<historial>\n${recent
            .map((s) => {
              const when = new Date(s.startedAt).toLocaleDateString('es-ES', {
                day: 'numeric',
                month: 'short',
              });
              // Title and summary are stored text (the summary is a past agent
              // reply): they render inside <historial>, so markup characters go.
              const title = plainInline(s.title).replace(/\s+/g, ' ').trim();
              const summary = sliceSafe(plainInline(s.summary ?? '').replace(/\s+/g, ' '), 200);
              return `- ${when} · ${title}: ${summary}`;
            })
            .join('\n')}\n</historial>`,
        );
      }
    } catch (err) {
      log.warn('recent sessions failed', { err: String(err) });
    }
  }
  // Estado real de las tareas (misma fuente que /estado y que la actualización): qué sigue
  // abierto en otro turno y qué cortó el último reinicio. Sin esto, «¿cómo vas?» se
  // contestaba de memoria («sin nada a medias») con la tarea colgada o cortada.
  if (ownerView) {
    // Todo lo abierto: la nota se arma ANTES de que este turno se abra (busyBegin va dentro
    // de agent.run), así que nada de la lista es este turno. Antes se quitaban los turnos con
    // el mismo texto que el mensaje y eso escondía la tarea colgada cuando Nico la repetía.
    const running = openBusyItems();
    const cut = interruptedTasks();
    const lines: string[] = [];
    if (running.length) lines.push(`Abierto ahora: ${describeBusy(running)}.`);
    if (cut.length) {
      lines.push(
        `El último reinicio CORTÓ: ${describeBusy(cut)}. Ya no sigue en marcha: dilo tal cual, no digas que no hay nada a medias, y si te pide seguir retómalo sin repreguntar lo que ya autorizó.`,
      );
      // Se dice una vez, en el primer turno con el dueño delante: antes nadie vaciaba la
      // lista y horas después, ya retomada y acabada, cada turno seguía diciendo «CORTÓ».
      // Un tick de objetivo no la consume (el dueño no la habría visto).
      if (opts.consumeInterrupted) clearInterrupted();
    }
    if (lines.length) parts.push(`<tareas>\n${lines.join('\n')}\n</tareas>`);
  }
  const routines = store.listRoutines(thread.key).filter((r) => r.enabled);
  if (routines.length) {
    parts.push(
      `<routines>\n${routines
        .map(
          (r) =>
            `- ${plainInline(r.name).replace(/\s+/g, ' ').trim()} (${r.kind})${r.schedule ? ` [${r.schedule}]` : ''}`,
        )
        .join('\n')}\n</routines>`,
    );
  }
  // Open fronts of work, as the compact index the store writes for prompts.
  // Include paused fronts too: a pending decision must not disappear. A standing
  // "nothing open" line would pay tokens on every turn to say nothing.
  const ws = workstreams?.index(thread.key) ?? '';
  if (ws && ws !== 'Sin frentes de trabajo abiertos.') {
    parts.push(`<workstreams>\n${ws}\n</workstreams>\n${ANTICIPATION_RULES}`);
  }
  // What the agent already knows how to do (including its own lessons), as a
  // one-line-each index; the steps load on demand with `skills read`.
  if (skills) {
    let index = '';
    try {
      // Índice estable: SIN filtro por la petición actual. Antes la pertenencia
      // cambiaba al alternar código↔charla y rompía la caché del prefijo; unas
      // pocas líneas de índice (~25 tok cada una) cuestan mucho menos que un fallo.
      index = skillsIndex(skillsForContext(skills.list(), undefined));
    } catch (err) {
      log.warn('skills index failed', { err: String(err) });
    }
    if (index) parts.push(index);
  }
  // The remote `buildNowNote()` replaces the raw `<now>` tag: it says which day
  // "mañana" actually is, so a reply asked at 00:05 does not read it as today.
  parts.push(buildNowNote());
  // Cumpleaños y aniversarios que el dueño contó y caen hoy o mañana: el modelo se acuerda
  // solo (antes estaban apuntados pero nada miraba el calendario). Nada si no toca. La semana
  // entera ya sale en el resumen de la mañana; aquí, 7 días hacían que lo sacara cada turno.
  if (ownerView) {
    try {
      const texts = [
        ...(snapshot?.load().split(ENTRY_SEPARATOR) ?? []),
        ...memoryEntries
          .filter((e) => e.supersededBy === null && !memoriaCaducada(e, today))
          .map((e) => e.text),
      ];
      const dates = upcomingDatesNote(upcomingDates(texts, new Date(), 1));
      if (dates) parts.push(dates);
    } catch (err) {
      log.warn('upcoming dates failed', { err: String(err) });
    }
  }
  // PERSONALIDAD.md (tono y estilo que eligió el dueño): solo en su chat privado.
  if (ownerView) {
    const personality = renderPersonality(undefined, (text) => {
      // Aviso único al dueño (fire-and-forget: un Telegram caído no tumba el turno).
      void import('../autoupdate-cli.js')
        .then((m) => m.sendOwnerTelegram(text))
        .catch((err) => log.warn('personality notice not sent', { err: String(err) }));
    });
    if (personality) parts.push(personality);
    // Memoria curada: siempre en el prompt del dueño. El permiso de escribirla se fija con SU mensaje.
    curatedMemory.noteOwnerRequest(request);
    const curated = renderCuratedMemory();
    if (curated) parts.push(curated);
  }
  // Seguimiento compartido (frente A): objetivos y compromisos abiertos del
  // dueño, igual en Telegram, panel, voz y rutinas. Solo vista del dueño.
  if (ownerView && opts.seguimientoNote) parts.push(opts.seguimientoNote);
  // F13: el ASISTENTA.md/AGENTS.md de la carpeta ligada con /proyecto. Es del
  // dueño, así que como el perfil solo entra en su chat privado.
  if (ownerView && projects) {
    try {
      const block = projects.render(thread.key);
      if (block) parts.push(block);
    } catch {
      // un fichero ilegible no debe tumbar el turno
    }
  }
  return dedupeContextNote(parts.join('\n'));
}

/**
 * Deduplicación entre superficies: el mismo hecho puede llegar por el perfil,
 * el índice de memoria, la memoria curada y el snapshot legado, y pagarse dos
 * o tres veces en cada turno. Se conserva la primera línea y caen las
 * repeticiones posteriores (comparando el texto sin el prefijo `- [id]
 * (fecha) #tags`, que cambia entre superficies). Solo líneas de contenido
 * (>= 40 chars): etiquetas, cabeceras y líneas cortas nunca se tocan.
 */
export function dedupeContextNote(note: string): string {
  const seen: string[] = [];
  const out: string[] = [];
  for (const line of note.split('\n')) {
    const key = line
      .trim()
      .replace(/^- \[[^\]]+\] \([^)]*\)(?:\s+#[\p{L}\p{N}_-]+)*/u, '')
      .replace(/^-\s+/, '')
      .replace(/…$/, '')
      .trim()
      .toLowerCase();
    if (key.length >= 40 && !key.startsWith('<')) {
      // Exacta, o snippet de algo ya presente completo: cae. Nunca cae una
      // línea más larga que la ya vista (el completo gana al snippet).
      if (seen.some((k) => k === key || k.startsWith(key))) continue;
      seen.push(key);
    }
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/**
 * Etiquetas XML volátiles por turno: cambian cada minuto o dependen del mensaje actual.
 * Sacarlas del mensaje `system` inicial (que `pi-ai` fusiona en `messages[0]`) y
 * pegarlas al último mensaje de usuario en `transformContext` mantiene `messages[0]`
 * y TODO el historial previo idénticos bit a bit, maximizando el acierto de Prompt Cache.
 */
const VOLATILE_XML_TAGS = [
  'now',
  'tareas',
  'episodios',
  'otras_conversaciones',
  'apuntes',
  'correccion',
  'fechas',
  'workstreams',
  'anticipation',
  'instintos',
  'seguimiento',
  'historial',
  'memoria_relevante',
] as const;

// Acepta atributos (`<apuntes tema="derecho">`): sin ellos, el bloque entero
// (hasta ~5.6k chars) se quedaba en la parte estable y rompía la caché cada turno.
const VOLATILE_TAG_RE = new RegExp(
  `<(${VOLATILE_XML_TAGS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`,
  'g',
);
const VOLATILE_LINE_RE = /^(?:Ahora:|Episodios recientes:|\[Fecha y hora\b).*$/gm;

export interface SplitContextNote {
  /** Bloques estables entre turnos (perfil, memoria, rutinas, skills, personalidad, proyecto). */
  stable: string;
  /** Bloques volátiles de este turno (hora actual, tareas abiertas, episodios, apuntes del turno). */
  dynamic: string;
}

/**
 * Separa una nota de contexto en parte estable (cacheable en `messages[0]`) y parte
 * volátil (inyectable solo en el último turno en `transformContext`). Pura y determinista.
 */
export function splitContextNote(note: string): SplitContextNote {
  if (!note.trim()) return { stable: '', dynamic: '' };
  const dynamicParts: string[] = [];
  let stable = note.replace(VOLATILE_TAG_RE, (match) => {
    dynamicParts.push(match.trim());
    return '';
  });
  stable = stable.replace(VOLATILE_LINE_RE, (match) => {
    dynamicParts.push(match.trim());
    return '';
  });
  stable = stable.replace(/\n{3,}/g, '\n\n').trim();
  const dynamic = dynamicParts.filter(Boolean).join('\n');
  return { stable, dynamic };
}
