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
  | 'grupo'
  | 'local'
  | 'otro chat';

/** Qué superficie es un ámbito, en palabras para el dueño. */
export function superficieDeAmbito(
  scope: string,
  ownerId: string | number | null | undefined,
): Superficie {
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
  return s === 'chat privado del dueño' || s === 'hilo del dueño' || s === 'local';
}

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
  const propios = [...memoryScopesFor(scope).read];
  if (!esSuperficieDueno(scope, ownerId)) return propios;
  const compartidos = todos.filter((s) => esSuperficieDueno(s, ownerId));
  return [...new Set([...propios, ...compartidos])];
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
