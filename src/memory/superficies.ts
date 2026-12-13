/**
 * Memoria compartida entre superficies (frente A, orden 2026-12-12: «meter
 * todo lo que Muse tiene»).
 *
 * El problema que cierra: la memoria vivía por chat y el «dueño» solo se
 * reconocía con un inbound vivo de Telegram (`isOwnerDm` exige userId del
 * mensaje). Un turno del panel, una rutina o un tick de objetivo corren en
 * el hilo privado del dueño pero sin inbound vivo, así que no veían perfil,
 * ni memoria curada, ni recall transversal: la misma persona, tres memorias.
 *
 * La regla aquí es de ámbito, no de mensaje: un hilo cuyo ámbito es el chat
 * privado del dueño (o `local`, su propia máquina) ES una superficie del
 * dueño, venga el turno de Telegram, del panel, de voz o de una rutina
 * programada en ese hilo. Un grupo o el privado de otra persona nunca lo es,
 * y nada de esto deja salir memoria del dueño hacia fuera: solo amplía lo
 * que las superficies del dueño pueden leer de sí mismas.
 *
 * Este es el ÚNICO dueño del concepto «superficie del dueño» (ronda 3):
 * el antiguo `owner-scopes.ts` duplicaba la misma regla con otra semántica
 * (incluía el ámbito unificado de instintos y las formas sintéticas
 * `local`/DM antiguo; este módulo no) y ya no existe. `esSuperficieDueno`
 * e `isOwnerSurfaceScope` son la misma función, y `ambitosCompartidosDueno`
 * es `ownerReadScopes`: una sola respuesta a «qué puede leer el dueño».
 *
 * Y la otra mitad: explicación de origen. Cada hecho sabe en qué ámbito se
 * escribió, cuándo y a qué sustituyó; `explicarOrigen` lo cuenta en español
 * para que «¿de dónde sabes eso?» tenga respuesta verificable, no una
 * invención del modelo.
 */
import { type MemoryEntry, type MemoryStore, memoryScopesFor } from '../memory.js';
import { isOwnerPrivateScope } from '../owner-scope.js';

export type Superficie =
  | 'chat privado del dueño'
  | 'hilo del dueño'
  | 'memoria unificada del dueño'
  | 'grupo'
  | 'local'
  | 'otro chat';

/**
 * Ámbito canónico donde se observan los instintos del dueño, sea cual sea
 * la superficie: un hábito visto en voz y en Telegram suma en el mismo
 * contador en vez de repartirse entre scopes que nunca maduran.
 */
export const OWNER_UNIFIED_SCOPE = 'owner:unificado';

/** Qué superficie es un ámbito, en palabras para el dueño. */
export function superficieDeAmbito(
  scope: string,
  ownerId: string | number | null | undefined,
): Superficie {
  if (scope === OWNER_UNIFIED_SCOPE) return 'memoria unificada del dueño';
  if (scope === 'local' || scope.startsWith('local#')) return 'local';
  if (scope.startsWith('telegram:group:') || /telegram:[^:#]+:-\d+/.test(scope)) return 'grupo';
  if (ownerId !== null && ownerId !== undefined && isOwnerPrivateScope(scope, ownerId)) {
    return scope.endsWith('#main') || !scope.includes('#')
      ? 'chat privado del dueño'
      : 'hilo del dueño';
  }
  return 'otro chat';
}

/**
 * ¿Este ámbito es una superficie del dueño (Telegram DM, panel y voz sobre
 * ese hilo, rutinas/ticks programados en él, o la máquina local)? Sin dueño
 * configurado solo `local` cuenta: sin identidad verificada no se comparte.
 */
export function esSuperficieDueno(
  scope: string,
  ownerId: string | number | null | undefined,
): boolean {
  const s = superficieDeAmbito(scope, ownerId);
  return (
    s === 'chat privado del dueño' ||
    s === 'hilo del dueño' ||
    s === 'memoria unificada del dueño' ||
    s === 'local'
  );
}

/** Alias histórico (antes en owner-scopes.ts): es exactamente la misma regla. */
export const isOwnerSurfaceScope = esSuperficieDueno;

/**
 * Ámbitos que una superficie del dueño comparte consigo misma: su chat
 * privado (principal e hilos) y `local`. Nunca grupos ni privados ajenos:
 * compartir entre superficies del dueño no es leer conversaciones de otros.
 * Desde una superficie que no es del dueño devuelve solo su propio ámbito.
 */
export function ambitosCompartidosDueno(
  scope: string,
  todos: readonly string[],
  ownerId: string | number | null | undefined,
): string[] {
  return ownerReadScopes(scope, todos, ownerId);
}

/**
 * Ámbitos que lee una superficie. Si es del dueño: la unión de todas sus
 * superficies conocidas (`allScopes`, p. ej. `memory.scopes()`), con el
 * ámbito propio primero (gana los empates de recall) y las formas que
 * pueden no tener fichero todavía (`local`, DM antiguo) incluidas para que
 * lo recién escrito en otra superficie se vea sin esperar a que exista
 * fichero. Si no es del dueño: lo de siempre, sin cruzar chats. Escribir
 * sigue yendo al ámbito de la superficie (sin migración de datos): la
 * unión al leer es lo que lo convierte en una sola memoria.
 */
export function ownerReadScopes(
  currentScope: string,
  allScopes: readonly string[],
  ownerId: string | number | undefined | null,
): string[] {
  const own = memoryScopesFor(currentScope).read;
  if (!esSuperficieDueno(currentScope, ownerId)) return [...own];
  const out: string[] = [...own];
  const push = (s: string) => {
    if (s && !out.includes(s)) out.push(s);
  };
  for (const s of allScopes) {
    if (esSuperficieDueno(s, ownerId)) push(s);
  }
  push('local');
  if (ownerId !== undefined && ownerId !== null && String(ownerId) !== '') {
    push(`telegram:dm:${String(ownerId)}#main`);
  }
  return out;
}

/**
 * Ámbitos de instintos que lee/escribe una superficie: el unificado del
 * dueño más los ámbitos históricos de sus superficies (los instintos ya
 * observados por chat no se pierden: se leen fundidos). Fuera del dueño,
 * solo su ámbito de escritura, como siempre.
 */
export function ownerInstinctScopes(
  currentScope: string,
  allScopes: readonly string[],
  ownerId: string | number | undefined | null,
): string[] {
  if (!esSuperficieDueno(currentScope, ownerId)) {
    return [memoryScopesFor(currentScope).write];
  }
  return [OWNER_UNIFIED_SCOPE, ...ownerReadScopes(currentScope, allScopes, ownerId)];
}

/** Dónde se observa un instinto nuevo desde esta superficie. */
export function ownerInstinctWriteScope(
  currentScope: string,
  ownerId: string | number | undefined | null,
): string {
  return esSuperficieDueno(currentScope, ownerId)
    ? OWNER_UNIFIED_SCOPE
    : memoryScopesFor(currentScope).write;
}

export interface HechoConOrigen {
  entry: MemoryEntry;
  scope: string;
  superficie: Superficie;
}

/**
 * Búsqueda con origen: recall por ámbito (el recall conjunto pierde de qué
 * chat salió cada hecho) y fusión sin duplicados, vigente primero.
 */
export function buscarConOrigen(
  store: MemoryStore,
  scopes: readonly string[],
  query: string,
  ownerId: string | number | null | undefined,
  limit = 10,
): HechoConOrigen[] {
  const vistos = new Set<string>();
  const out: HechoConOrigen[] = [];
  for (const scope of scopes) {
    for (const entry of store.recallIn([scope], query)) {
      const clave = `${entry.id}\n${entry.text}`;
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      out.push({ entry, scope, superficie: superficieDeAmbito(scope, ownerId) });
    }
  }
  return out
    .sort((a, b) => Number(a.entry.supersededBy !== null) - Number(b.entry.supersededBy !== null))
    .slice(0, limit);
}

/** Localiza un hecho por id entre ámbitos, con el ámbito del que salió. */
export function localizarHecho(
  store: MemoryStore,
  scopes: readonly string[],
  id: string,
): { entry: MemoryEntry; scope: string } | null {
  for (const scope of scopes) {
    const entry = store.getIn([scope], id);
    if (entry) return { entry, scope };
  }
  return null;
}

/**
 * Explicación de origen de un hecho: qué dice, cuándo se guardó, en qué
 * superficie/ámbito, si sigue vigente y la cadena de sustituciones en los
 * dos sentidos. Devuelve null si el id no está en los ámbitos visibles:
 * explicar nunca debe filtrar un hecho que esa superficie no puede leer.
 */
export function explicarOrigen(
  store: MemoryStore,
  scopes: readonly string[],
  id: string,
  ownerId: string | number | null | undefined,
): string | null {
  const hit = localizarHecho(store, scopes, id);
  if (!hit) return null;
  const { entry, scope } = hit;
  const lineas = [
    `«${entry.text}»`,
    `Guardado el ${entry.date}${entry.time ? ` a las ${entry.time}` : ''} en tu ${superficieDeAmbito(scope, ownerId)} (ámbito ${scope}${entry.tema ? `, tema ${entry.tema}` : ''}).`,
  ];
  if (entry.tags.length) lineas.push(`Etiquetas: ${entry.tags.join(', ')}.`);
  if (entry.caduca) lineas.push(`Vale hasta el ${entry.caduca}.`);
  // Cadena hacia atrás: lo que este hecho sustituyó (puede vivir en el mismo ámbito).
  for (const prevId of entry.supersedes) {
    const prev = store.getIn([scope], prevId);
    lineas.push(
      prev
        ? `Sustituyó el ${entry.date} a [${prev.id}] (${prev.date}): «${prev.text}».`
        : `Sustituyó a [${prevId}], que ya no está en este ámbito.`,
    );
  }
  if (entry.supersededBy) {
    const next = store.getIn([scope], entry.supersededBy);
    lineas.push(
      next
        ? `Ya no está vigente: lo sustituyó [${next.id}] (${next.date}): «${next.text}».`
        : `Ya no está vigente: lo sustituyó [${entry.supersededBy}].`,
    );
  } else {
    lineas.push('Sigue vigente.');
  }
  return lineas.join('\n');
}

/**
 * El dueño también por mensajería tras flag (WhatsApp/Signal).
 *
 * Hasta aquí «superficie del dueño» era solo el DM de Telegram y `local`:
 * si Nicolás enciende WhatsApp (PA_WHATSAPP_CANAL=1, su número en
 * PA_WHATSAPP_CANAL_DUENO), su hilo era un chat más — sin nota personal,
 * sin preferencias del perfil y sin `/personal` (entrevista, feedback
 * útil/no útil, evals), aunque el adaptador ya lo marcaba `authorised`.
 * La misma persona en otra superficie no puede perder su perfil.
 *
 * Reglas, fail-closed como el resto de canales tras flag:
 * - Solo con el flag del canal en «1» exacto: apagado, ni el hilo viejo
 *   de una rutina cuenta como dueño.
 * - Solo DM: en WhatsApp chatId === userId (el número); en Signal el
 *   grupo lleva chatId `group:…` y nunca cuenta, aunque el dueño hable.
 * - El número tiene que estar en la lista del dueño del `.env`
 *   (PA_WHATSAPP_CANAL_DUENO / PA_SIGNAL_CANAL_DUENO), la misma que usa
 *   el adaptador para `authorised`: aquí se vuelve a comprobar, no se
 *   fía uno del ámbito solo.
 * Telegram no pasa por aquí: su dueño ya lo decide `isOwnerDm`.
 */
const CANALES_DUENO_MENSAJERIA = [
  { channel: 'whatsapp', flag: 'PA_WHATSAPP_CANAL', lista: 'PA_WHATSAPP_CANAL_DUENO' },
  { channel: 'signal', flag: 'PA_SIGNAL_CANAL', lista: 'PA_SIGNAL_CANAL_DUENO' },
] as const;

const soloDigitos = (s: string): string => s.replace(/\D/g, '');

function numerosDueno(
  canal: (typeof CANALES_DUENO_MENSAJERIA)[number],
  env: Record<string, string | undefined>,
): Set<string> {
  if (env[canal.flag] !== '1') return new Set();
  return new Set(
    (env[canal.lista] ?? '')
      .split(/[,;\s]+/)
      .map(soloDigitos)
      .filter((n) => n.length >= 7),
  );
}

/**
 * ¿Este entrante es el DM del dueño por WhatsApp/Signal? Exige además
 * `authorised` del adaptador: dos comprobaciones de la misma lista.
 */
export function esDmDuenoMensajeria(
  inbound: { channel: string; chatId: string; userId: string; authorised: boolean },
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!inbound.authorised || inbound.chatId !== inbound.userId) return false;
  const canal = CANALES_DUENO_MENSAJERIA.find((c) => c.channel === inbound.channel);
  if (!canal) return false;
  return numerosDueno(canal, env).has(soloDigitos(inbound.userId));
}

/**
 * ¿Este hilo (clave `canal:cuenta:chatId[:hilo]`, ver chatKey) es el DM
 * del dueño por WhatsApp/Signal? Es la versión por ámbito de
 * `esDmDuenoMensajeria`, para turnos sin entrante vivo (rutinas, voz
 * sobre ese hilo): el chatId del DM es el número del dueño.
 */
export function esHiloDuenoMensajeria(
  threadKey: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const [channel, , chatId] = threadKey.split(':');
  const canal = CANALES_DUENO_MENSAJERIA.find((c) => c.channel === channel);
  if (!canal || !chatId || chatId.startsWith('group')) return false;
  return numerosDueno(canal, env).has(soloDigitos(chatId));
}
