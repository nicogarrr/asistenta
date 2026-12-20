import { type EfectoTv, type EstadoTv, huellaAliasTv, type ReciboTv } from '../tv/recibo-turno.js';

export type PendienteTv = Pick<ReciboTv, 'efecto' | 'alias'> & {
  estado: Exclude<EstadoTv, 'confirmado'>;
};

/** No hay emparejamiento entre recibos: una lectura o una acción posterior no prueba la anterior. */
export function tvPendientes(recibos: readonly ReciboTv[]): PendienteTv[] {
  return recibos.flatMap((r) =>
    r.estado === 'confirmado'
      ? []
      : [{ efecto: r.efecto, estado: r.estado, ...(r.alias ? { alias: r.alias } : {}) }],
  );
}

const CIERRE_TV = /^(?:[✅✔]\s*)?(?:todo\s+)?(?:listo|hecho|ya est[áa])[.!;]?$/iu;
const ES_TV =
  /(?:^(?:la\s+tele(?:visi[oó]n)?|el\s+televisor|la\s+tv)\b|\b(?:en|encendid[oa]|apagad[oa]|volumen\s+de)\s+(?:la\s+tele(?:visi[oó]n)?|el\s+televisor|la\s+tv)\b)/i;
const NEGADA =
  /\b(?:no\s+(?:he|se|ha|est[aá]|pude)|sin\s+confirmar|pendiente|no\s+consta|no\s+responde|no\s+confirm[oó]|no\s+se\s+pudo)\b/i;
const INICIO =
  /^(?:[✅✔]\s*)?(?:(?:listo|hecho)[,.:]?\s+)?(?:ya\s+)?(?:(?:te\s+)?he\s+(?:puesto|reproducido|abierto|lanzado|encendido|apagado|bajado)|(?:la\s+tele(?:visi[oó]n)?|el\s+televisor|la\s+tv)\b.+\b(?:est[aá]|ya|reproduce)|(?:se\s+)?est[aá]\s+(?:puesto|reproduciendo|encendida|apagada)|el\s+volumen\b.+\b(?:est[aá]|ha quedado))(?=\s|[.:,;!?]|$)/iu;

// La afirmación puede empezar por el contenido, no por la tele. Solo una
// frase declarativa con un destino explícito y sin una segunda cláusula.
const REPRODUCCION_EXPLICITA =
  /^(?:[✅✔]\s*)?(?:el\s+(?:partido|v[ií]deo|cap[ií]tulo)|la\s+(?:pel[ií]cula|repetici[oó]n))\s+(?:ya\s+)?(?:se\s+)?est[aá]\s+reproduciendo\s+en\s+(?:la\s+tele(?:visi[oó]n)?|el\s+televisor|la\s+tv)(?:\s+(?:del|de(?: la| los| las)?|en(?: el| la)?)\s+(?![^,.;!?]*\b(?:y|o|pero)\b)[\p{L}\d -]{1,60})?[.!;]?$/iu;

function efectoAfirmado(text: string): EfectoTv | undefined {
  if (/\b(?:encendid[oa]|encendida)\b/i.test(text)) return 'encender';
  if (/\b(?:apagad[oa]|apagada)\b/i.test(text)) return 'apagar';
  if (/\bvolumen\b/i.test(text)) return 'volumen';
  if (
    /\b(?:reprodu(?:cido|ce|ciendo|ci[eé]ndose)|v[ií]deo|partido|pel[ií]cula|repetici[oó]n|cap[ií]tulo|enlace)\b/i.test(
      text,
    )
  )
    return 'contenido';
  if (/\b(?:abierto|lanzado|puesto|abierta|en\s+primer\s+plano)\b/i.test(text)) return 'app';
  return undefined;
}

/** Solo afirmaciones directas. No confundir la frase sincera «orden enviada» con reproducción. */
export function afirmacionTvSinPrueba(
  text: string,
  pendientes: readonly PendienteTv[],
  recibos: readonly ReciboTv[] = [],
): boolean {
  const frase = text.trim().replace(/^(?:[-*]\s+|[*_]{1,2})+|[*_]{1,2}$/g, '');
  if (
    !pendientes.length ||
    NEGADA.test(frase) ||
    /\b(?:orden enviada|acabo de pedir|envi[eé] la orden)\b/i.test(frase)
  )
    return false;
  if (CIERRE_TV.test(frase)) return true;
  const reproduccionExplicita = REPRODUCCION_EXPLICITA.test(frase);
  if (!reproduccionExplicita && (!ES_TV.test(frase) || !INICIO.test(frase))) return false;
  const efecto = reproduccionExplicita ? 'contenido' : efectoAfirmado(frase);
  const relacionados = pendientes.filter(
    (p) => p.efecto === efecto || (p.efecto === 'contenido' && efecto === 'app'),
  );
  if (!relacionados.length) return false;
  const nombre = frase.match(
    /\b(?:tele(?:visi[oó]n)?|televisor|tv)\s+(?:del|de(?: la| los| las)?|en(?: el| la)?)\s+([^,.;!?]{1,60})[.?!;]?$/iu,
  )?.[1];
  if (nombre) {
    const alias = huellaAliasTv(nombre);
    // El nombre escrito en la salida no prueba nada. Evita atribuirle el
    // fallo de otra tele solo si ESA tele y efecto ya están acreditados.
    if (
      !relacionados.some((p) => !p.alias || p.alias === alias) &&
      recibos.some((r) => r.alias === alias && r.efecto === efecto && r.estado === 'confirmado')
    )
      return false;
  }
  return true;
}

export function sinConfirmacionTv(pendientes: readonly PendienteTv[]): string {
  return pendientes.every((p) => p.estado === 'no-realizado')
    ? '⚠️ La orden de la tele no se llegó a ejecutar.'
    : '⚠️ El resultado de la orden de TV no está confirmado. Comprueba la tele antes de repetir.';
}
