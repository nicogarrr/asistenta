/**
 * ¿Este ámbito es del chat privado del dueño en Telegram? Acepta la forma antigua
 * `telegram:dm:<id>[#hilo]` y la clave real `telegram:<cuenta>:<id>[:<hilo>][#nombre]`
 * (src/channels/types.ts). Nunca un grupo (`telegram:group:…` o id negativo), ni el privado
 * de otra persona (el id se compara entero: 42 no casa con 421).
 */
export function isOwnerPrivateScope(scope: string, ownerId: string | number): boolean {
  const owner = String(ownerId);
  if (owner === '') return false;
  const legacy = `telegram:dm:${owner}`;
  if (scope === legacy || scope.startsWith(`${legacy}#`)) return true;
  const real = /^telegram:(?!group:)[^:#]+:(\d+)(?::\d+)?(?:#.*)?$/.exec(scope);
  return real?.[1] === owner;
}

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
