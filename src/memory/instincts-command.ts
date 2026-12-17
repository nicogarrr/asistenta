/**
 * Gobierno del dueño sobre los instintos: verlos, confirmarlos y olvidarlos.
 *
 * Hasta ahora el store se escribía y se leía en el contexto, pero el dueño
 * no podía auditar qué daba el agente por hecho: `promote` no tenía llamante
 * y no había forma de borrar un patrón. `/instintos` cierra ese hueco con la
 * misma gramática que `/aprendido` + `/olvida`: lista numerada, borrar y
 * confirmar siempre por escrito, nunca con un botón de un toque.
 */
import {
  type Instinct,
  type InstinctStore,
  MATURE_THRESHOLD,
  RULE_THRESHOLD,
} from './instincts.js';

function estado(inst: Instinct): string {
  if (inst.confidence >= RULE_THRESHOLD) return 'regla: lo doy por hecho';
  if (inst.confidence >= MATURE_THRESHOLD) return 'hábito: lo tengo en cuenta';
  return 'observado: aún no influye';
}

/** Lista numerada de instintos fundidos entre las superficies del dueño. */
export function formatInstinctsList(instincts: readonly Instinct[]): string {
  if (!instincts.length) {
    return 'Todavía no he detectado ningún patrón tuyo. Cuando repitas una preferencia o una forma de trabajar, aparecerá aquí.';
  }
  const lines = instincts.map(
    (inst, i) =>
      `${i + 1}. [${inst.category}] ${inst.pattern} (${inst.confidence} veces, ${estado(inst)})`,
  );
  return [
    '🧠 Patrones que he aprendido de ti (todas tus superficies juntas):',
    ...lines,
    '',
    '«/instintos confirmar <n>» lo convierte en regla ya; «/instintos olvidar <n>» lo borra.',
  ].join('\n');
}

/** Una línea para /aprendido: la vista única de lo aprendido incluye instintos. */
export function instinctsSummaryLine(instincts: readonly Instinct[]): string {
  if (!instincts.length) return '';
  const reglas = instincts.filter((i) => i.confidence >= RULE_THRESHOLD).length;
  const habitos = instincts.filter(
    (i) => i.confidence >= MATURE_THRESHOLD && i.confidence < RULE_THRESHOLD,
  ).length;
  return `🧠 Además sigo ${instincts.length} patrones tuyos (${reglas} reglas, ${habitos} hábitos). Míralos con /instintos.`;
}

/**
 * `/instintos [confirmar|olvidar <n>]`: sin argumentos lista; con número
 * actúa sobre el n-ésimo de la lista. Devuelve el texto a responder.
 */
export function instinctsCommand(
  store: InstinctStore,
  scopes: readonly string[],
  args: string,
): string {
  const instincts = store.listIn(scopes);
  const m = /^(confirmar|olvidar|borrar)\s+(\d{1,3})[.)]?$/i.exec(args.trim());
  if (!m) {
    if (args.trim()) {
      return 'No te he pillado. /instintos lista tus patrones; /instintos confirmar <n> lo hace regla; /instintos olvidar <n> lo borra.';
    }
    return formatInstinctsList(instincts);
  }
  const n = Number.parseInt(m[2] as string, 10);
  const target = instincts[n - 1];
  if (!target) {
    return instincts.length
      ? `¿Cuál? Dime un número del 1 al ${instincts.length} (míralos con /instintos).`
      : 'No hay patrones que tocar todavía.';
  }
  if ((m[1] as string).toLowerCase() === 'confirmar') {
    store.promote(target.id);
    return `✅ Confirmado como regla: ${target.pattern}. Lo daré por hecho; si un día deja de valer, /instintos olvidar ${n}.`;
  }
  const deleted = store.forgetIn(scopes, target.id);
  return deleted > 0
    ? `🗑️ Olvidado: ${target.pattern}. Si vuelve a repetirse, empezará de cero.`
    : 'No he podido borrarlo; puede que ya estuviera borrado.';
}
