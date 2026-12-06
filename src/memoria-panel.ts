import { looksLikeCredential, MAX_ENTRY_CHARS, type MemoryStore } from './memory.js';

/**
 * Memoria visible y editable desde el panel (pieza 2 de la mejora «memoria como Claude»):
 * olvidar un recuerdo y corregirlo con un toque. Corregir NO reescribe: sustituye (el
 * viejo queda en «Historial», marcado como sustituido), así que una corrección mala se
 * puede deshacer a mano y nada se pierde sin que se vea. Olvidar sí borra, y por eso el
 * panel pide confirmación antes.
 */

export interface ResultadoMemoriaPanel {
  ok: boolean;
  mensaje: string;
  /** Código HTTP si no fue bien (400 texto no válido, 404 no existe, 409 ya sustituido). */
  estado?: 400 | 404 | 409;
  /** Id del recuerdo nuevo (solo al corregir). */
  id?: string;
}

/** Un id del panel: lo que genera el almacén (`m3f2a1b4`) o cualquiera sin espacios, corto. */
export function idMemoriaValido(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

export function olvidarRecuerdoPanel(
  memory: MemoryStore,
  scopes: readonly string[],
  id: string,
): ResultadoMemoriaPanel {
  return memory.forgetIn(scopes, id)
    ? { ok: true, mensaje: 'Olvidado.' }
    : { ok: false, estado: 404, mensaje: 'Ese recuerdo ya no existe.' };
}

export function corregirRecuerdoPanel(
  memory: MemoryStore,
  scopes: readonly string[],
  id: string,
  texto: string,
): ResultadoMemoriaPanel {
  const limpio = texto.trim();
  if (!limpio) return { ok: false, estado: 400, mensaje: 'El recuerdo no puede quedar vacío.' };
  if (/[\r\n]/.test(limpio)) {
    return { ok: false, estado: 400, mensaje: 'Un recuerdo es una sola línea.' };
  }
  if (limpio.length > MAX_ENTRY_CHARS) {
    return {
      ok: false,
      estado: 400,
      mensaje: `Demasiado largo (${limpio.length} de ${MAX_ENTRY_CHARS} caracteres).`,
    };
  }
  if (looksLikeCredential(limpio)) {
    return {
      ok: false,
      estado: 400,
      mensaje: 'Eso parece una contraseña o clave; va en el almacén de claves, no en la memoria.',
    };
  }
  for (const scope of new Set(scopes)) {
    const actual = memory.get(scope, id);
    if (!actual) continue;
    if (actual.supersededBy) {
      return { ok: false, estado: 409, mensaje: 'Ese recuerdo ya fue sustituido por otro.' };
    }
    if (actual.text === limpio) return { ok: true, id, mensaje: 'Sin cambios.' };
    const nuevo = memory.supersede(scope, id, limpio, {
      tags: actual.tags,
      ...(actual.caduca ? { caduca: actual.caduca } : {}),
    });
    return { ok: true, id: nuevo.id, mensaje: 'Corregido. El anterior queda en el historial.' };
  }
  return { ok: false, estado: 404, mensaje: 'Ese recuerdo ya no existe.' };
}
