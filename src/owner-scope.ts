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
