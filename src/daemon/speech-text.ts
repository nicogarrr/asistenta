import { cleanChatText } from '../core/chat-clean.js';
import { sliceSafe } from '../text.js';

const VOICE_PROMPT_PREFIX =
  /^\s*(?:\[Por voz desde \/voz[^\]]*\]|\[nota de voz transcrita(?:\s*\([^)]*\))?\]\s*[:\-–—]?)\s*/i;
const HORIZONTAL_RULE_LINE = /^[ \t]*(?:---+|_{3,}|\*{3,})[ \t]*$/;

function stripVoicePromptPrefixes(text: string): string {
  let out = text;
  while (VOICE_PROMPT_PREFIX.test(out)) {
    out = out.replace(VOICE_PROMPT_PREFIX, '');
  }
  return out;
}

/**
 * El texto que se va a decir en voz alta (nota de voz, altavoz, tele): sin
 * Markdown, sin emojis ni símbolos que la voz lee por su nombre, y cortado en un
 * fin de frase. Movido tal cual desde cli.ts (paso P2 de ARCHITECTURE.md); cli.ts
 * lo reexporta para no cambiar ningún import.
 */

/** Omite el código antes de aplicar el presupuesto de voz. Si la respuesta se
 * cortó dentro del bloque, no hay que recitar el resto por faltar el cierre. */
function omitCodeBlocks(text: string): string {
  if (!text.includes('```') && !text.includes('~~~')) return text.replace(/\r\n?/g, '\n');
  const lines: string[] = [];
  let fence = '';
  let quoted = false;
  for (const line of text.split(/\r\n?|\n/)) {
    if (fence) {
      // Una cadena que contiene la marca o una cerca más corta no cierran el bloque.
      const end = quoted ? line.trim().replace(/^(?:>[ \t]*)+/, '') : line.trim();
      if (end.startsWith(fence) && /^(?:`+|~+)$/.test(end)) fence = '';
      continue;
    }

    let spoken = '';
    let from = 0;
    for (const { 0: mark, index } of line.matchAll(/`{3,}|~{3,}/g)) {
      const after = index + mark.length;
      if (fence) {
        // Bloque de una línea: la prosa que sigue al cierre sí se lee.
        if (mark.startsWith(fence)) {
          fence = '';
          from = after;
        }
        continue;
      }
      const prefix = line.slice(from, index);
      const intro = prefix.trim();
      // Admite «Mira: ```js» sin confundir «escribe ~~~ para abrir» con un bloque.
      if (
        intro &&
        !intro.endsWith(':') &&
        !intro.startsWith('>') &&
        !line.includes(mark, after) &&
        !/^[\w+#.-]*[ \t]*$/.test(line.slice(after))
      )
        continue;
      spoken += `${prefix} (bloque de codigo omitido) `;
      fence = mark;
      quoted = intro.startsWith('>');
    }
    lines.push(fence ? spoken : spoken + line.slice(from));
  }
  return lines.join('\n');
}

/**
 * Text destined for speech.
 *
 * Markdown is read terribly aloud, and a 900-character answer becomes a 90-second
 * voice note nobody asked for. Code blocks are dropped entirely and replaced by a
 * marker, because a model quoting a stack trace at 2am on a phone is useless.
 */
export function trimForSpeech(text: string): string {
  const withoutMarkers = stripVoicePromptPrefixes(cleanChatText(stripVoicePromptPrefixes(text)));
  const withoutRules = omitCodeBlocks(withoutMarkers)
    .split('\n')
    .filter((line) => !HORIZONTAL_RULE_LINE.test(line))
    .join('\n');
  const cleaned = withoutRules
    .replace(/<(think|thinking|reasoning|tool_call|tool_result)>[\s\S]*?<\/\1>/gi, '')
    .replace(/\[object Object\]|<\|(?:im_end|endoftext|eot_id)\|>/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/file:\/\/\S+/gi, '')
    .replace(/\b[A-Za-z]:\\[^\s,;)]+/g, '')
    .replace(/\\\\[A-Za-z0-9._?-]+\\[^\s,;)]+/g, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{24,}\b/gi, '')
    // Emojis y viñetas: la voz los lee como nombres («cara sonriente», «guion»).
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, '')
    .replace(/^[ \t]*[-•·][ \t]+/gm, '')
    // Símbolos de texto que no son emoji: flechas, estrellas, marcas, cajas. SAPI
    // los lee por su nombre («flecha a la derecha», «estrella negra») o se traba.
    .replace(
      /[ \t]*(?:[\u2190-\u21FF\u27F0-\u27FF\u2900-\u297F\u2B00-\u2B2F]|-{1,2}>|={1,2}>|<-{1,2})[ \t]*/g,
      ', ',
    )
    .replace(/[\u2600-\u27BF\u25A0-\u25FF\u2700-\u27BF\u2022\u2023\u2043\u2219\u00B7]/g, ' ')
    // Un salto de línea sin puntuación (listas) es una pausa, no una frase pegada.
    .replace(/([^\s.!?…:;,])[ \t]*\n+/g, '$1. ')
    .replace(/[*_#>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/,\s*,+/g, ',')
    .replace(/\.{2,}/g, '.')
    .trim();
  if (cleaned.length <= 900) return cleaned;
  // Cortar en el último fin de frase (o palabra) antes del tope: nunca a media palabra.
  const head = cleaned.slice(0, 900);
  const sentenceEnd = Math.max(
    head.lastIndexOf('. '),
    head.lastIndexOf('? '),
    head.lastIndexOf('! '),
  );
  const cut =
    sentenceEnd >= 450
      ? sentenceEnd + 1
      : head.lastIndexOf(' ') >= 450
        ? head.lastIndexOf(' ')
        : 900;
  return `${sliceSafe(cleaned, cut).trimEnd()}...`;
}
