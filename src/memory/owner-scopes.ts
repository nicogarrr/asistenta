/**
 * Memoria única del dueño entre superficies.
 *
 * El mismo dueño habla por Telegram (clave real `telegram:<cuenta>:<id>`),
 * por el panel/voz (`telegram:dm:<id>`, forma antigua) y por la consola
 * local (`local`). Cada superficie escribía y leía su propio ámbito, así
 * que una regla aprendida en el panel no existía en Telegram y un hecho
 * contado en la consola no salía en el chat: tres memorias del mismo dueño.
 *
 * La unificación es de LECTURA y solo hacia dentro: desde una superficie
 * del dueño se lee la unión de todas sus superficies; desde un grupo o el
 * chat de otra persona se lee exactamente lo de siempre
 * (`memoryScopesFor`), nunca la memoria del dueño. Escribir sigue yendo al
 * ámbito de la superficie (sin migración de datos): la unión al leer es lo
 * que lo convierte en una sola memoria, y borrar por id busca en la unión.
 */
import { memoryScopesFor } from '../memory.js';
import { isOwnerPrivateScope } from '../owner-scope.js';

/**
 * Ámbito canónico donde se observan los instintos del dueño, sea cual sea
 * la superficie: un hábito visto en voz y en Telegram suma en el mismo
 * contador en vez de repartirse entre scopes que nunca maduran.
 */
export const OWNER_UNIFIED_SCOPE = 'owner:unificado';

/** ¿Este ámbito es una superficie privada del dueño (Telegram, panel/voz, consola)? */
export function isOwnerSurfaceScope(
  scope: string,
  ownerId: string | number | undefined | null,
): boolean {
  if (scope === 'local' || scope.startsWith('local#')) return true;
  if (scope === OWNER_UNIFIED_SCOPE) return true;
  if (ownerId === undefined || ownerId === null || String(ownerId) === '') return false;
  return isOwnerPrivateScope(scope, ownerId);
}

/**
 * Ámbitos que lee una superficie. Si es del dueño: la unión de todas sus
 * superficies conocidas (`allScopes`, p. ej. `memory.scopes()`), con el
 * ámbito propio primero (gana los empates de recall) y las formas que
 * pueden no tener fichero todavía (`local`, DM antiguo) incluidas para que
 * lo recién escrito en otra superficie se vea sin esperar a que exista
 * fichero. Si no es del dueño: lo de siempre, sin cruzar chats.
 */
export function ownerReadScopes(
  currentScope: string,
  allScopes: readonly string[],
  ownerId: string | number | undefined | null,
): string[] {
  const own = memoryScopesFor(currentScope).read;
  if (!isOwnerSurfaceScope(currentScope, ownerId)) return [...own];
  const out: string[] = [...own];
  const push = (s: string) => {
    if (s && !out.includes(s)) out.push(s);
  };
  for (const s of allScopes) {
    if (isOwnerSurfaceScope(s, ownerId)) push(s);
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
  if (!isOwnerSurfaceScope(currentScope, ownerId)) {
    return [memoryScopesFor(currentScope).write];
  }
  return [OWNER_UNIFIED_SCOPE, ...ownerReadScopes(currentScope, allScopes, ownerId)];
}

/** Dónde se observa un instinto nuevo desde esta superficie. */
export function ownerInstinctWriteScope(
  currentScope: string,
  ownerId: string | number | undefined | null,
): string {
  return isOwnerSurfaceScope(currentScope, ownerId)
    ? OWNER_UNIFIED_SCOPE
    : memoryScopesFor(currentScope).write;
}
