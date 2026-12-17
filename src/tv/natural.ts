/**
 * Ordenes naturales en castellano para la tele -> accion de la tool `tv`.
 * Deterministas (sin LLM): sirven para atajos tipo /tv en Telegram y para que
 * el modelo no tenga que adivinar ids ni teclas. Si no se entiende, null: el
 * modelo sigue con las acciones explicitas.
 *
 *   "apaga la tele"            -> power on:false
 *   "enciende la tele"         -> power on:true
 *   "pon la tele"              -> power on:true
 *   "volumen a 20"             -> volume level:20
 *   "sube el volumen" / "baja 5" -> volumeStep steps:+3 / -5
 *   "silencio" / "quita el silencio" -> mute
 *   "canal 5" / "pon la 1" / "siguiente canal" -> channel
 *   "abre Netflix" / "pon YouTube" -> launch appId:<nombre>
 *   "pausa" / "dale al play"   -> media
 *   "pon el HDMI 2"            -> input hdmi2
 *   "que esta viendo" / "esta encendida" -> status
 *   "modo cine (con Netflix)"  -> scene cine
 */
import { APP_ALIASES, APP_NAMES, normalizeTvText } from './apps.js';
import { netflixTitle, TV_LINK_SOURCE, youtubeVideoId } from './search-recipes.js';
import { withoutTvPlace } from './target.js';

export type TvIntent =
  | { action: 'power'; on: boolean }
  | { action: 'volume'; level: number }
  | { action: 'volumeStep'; steps: number; requested?: number }
  | { action: 'volumeHalf' }
  | { action: 'mute'; on: boolean }
  | { action: 'channel'; channel: string }
  | { action: 'launch'; appId: string }
  | { action: 'media'; command: 'play' | 'pause' | 'stop' | 'rewind' | 'fastForward' }
  | { action: 'input'; input: string }
  | { action: 'status' }
  /** «conéctate a la TV», «conecta la televisión»: descubrir y emparejar sin tener nada configurado. */
  | { action: 'connect' }
  | { action: 'scene'; scene: string; appId?: string }
  | { action: 'key'; name: TvKeyName }
  | { action: 'picture'; pictureMode: string }
  /** Buscar dentro de una app con receta directa (YouTube, Netflix): src/tv/search-recipes.ts. */
  | { action: 'search'; text: string; appId: string };

/** Modos de imagen de LG que se pueden pedir con palabras («pon la imagen en estándar»). */
const PICTURE_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/^(?:estandar|normal)$/, 'standard'],
  [/^(?:oscura|eco|ahorro|ahorro de energia)$/, 'eco'],
  [/^(?:cine|pelicula|peli)$/, 'cinema'],
  [/^(?:viva|vivo|vivida|vivido|intensa|intenso|brillante)$/, 'vivid'],
  [/^(?:juego|juegos|videojuegos|gaming)$/, 'game'],
  [/^(?:deporte|deportes|futbol)$/, 'sports'],
];

const PICTURE_NAMES: Record<string, string> = {
  standard: 'estándar',
  eco: 'oscuro (eco)',
  cinema: 'cine',
  vivid: 'vivo',
  game: 'juego',
  sports: 'deportes',
};

/** Números en palabras (texto ya sin tildes), 0–100. */
const NUM_WORDS: Record<string, number> = {
  cero: 0,
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciseis: 16,
  diecisiete: 17,
  dieciocho: 18,
  diecinueve: 19,
  veinte: 20,
  veintiun: 21,
  veintiuno: 21,
  veintiuna: 21,
  veintidos: 22,
  veintitres: 23,
  veinticuatro: 24,
  veinticinco: 25,
  veintiseis: 26,
  veintisiete: 27,
  veintiocho: 28,
  veintinueve: 29,
  cien: 100,
};
const TENS: Record<string, number> = {
  treinta: 30,
  cuarenta: 40,
  cincuenta: 50,
  sesenta: 60,
  setenta: 70,
  ochenta: 80,
  noventa: 90,
};
/** «y <unidad>» tras una decena: «treinta y cinco». */
const Y_UNIT = '(?: y (?:un|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve))?';

/**
 * Número en cifras o en palabras (0–100): «7», «doce», «veinticinco», «treinta y
 * cinco», «cien». Cualquier otra cosa (incluido «veinte y cinco», que no es como
 * se escribe) → null: mejor no entender que entender otro número.
 */
export function spanishNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (/^\d{1,3}$/.test(s)) return Number(s);
  if (s in NUM_WORDS) return NUM_WORDS[s] ?? null;
  const m = /^([a-z]+)(?: y ([a-z]+))?$/.exec(s);
  const tens = m?.[1] ? TENS[m[1]] : undefined;
  if (tens === undefined) return null;
  if (m?.[2] === undefined) return tens;
  const unit = NUM_WORDS[m[2]];
  return unit !== undefined && unit >= 1 && unit <= 9 ? tens + unit : null;
}

/** Paso por defecto de "sube/baja el volumen" sin numero. */
export const DEFAULT_VOLUME_STEP = 3;

/** «a tope» / «al máximo» por voz: 100, el máximo de la tele (decisión de Nico, 30-oct-2026: «a tope es a tope»). */
export const VOLUME_TOPE = 100;
const MAX_VOLUME_STEP = 15;
/** «sube mucho», «baja bastante», «sube un montón»: paso grande, por debajo de MAX_VOLUME_STEP. */
export const BIG_VOLUME_STEP = 10;
const MUCHO = '(?:mucho|muchisimo|bastante|un monton|un mogollon)';
/**
 * «volumen al mínimo»: 1, no 0. A 0 la tele parece silenciada o rota; quien
 * quiera 0 o silencio lo pide («volumen a 0», «silencia la tele»).
 */
export const VOLUME_MINIMO = 1;

/** «… y la luz», «… y también las luces», «… y el altavoz»: otro aparato en la misma orden. */
const OTRO_APARATO =
  /\by (?:tambien )?(?:(?:la|el|las|los) )?(?:luz|luces|lampara|lamparas|radio|ventilador|aire|calefaccion|persiana|persianas|musica|altavoz|altavoces|ordenador|pc|movil|consola|equipo)\b/;

const COMPOUND =
  /\by (?:luego |despues )?(?:pon|ponme|abre|abreme|lanza|arranca|sube|subele|baja|bajale|apaga|apagala|enciende|enciendela|silencia|quita|cambia|vuelve|dale|pausa|para|reanuda|cambiala)\b/;

/**
 * Dos órdenes seguidas sin «y» («sube el volumen pon netflix», «abre netflix sube el
 * volumen»): el parser solo haría la mitad (o buscaría la app «netflix sube el volumen»).
 * «más baja» no es otra orden.
 */
const DOS_ORDENES =
  /^(?:pon|ponme|abre|abreme|lanza|arranca|sube|subele|baja|bajale|apaga|apagala|enciende|enciendela|silencia|quita|quitale|cambia|cambiala|vuelve|dale|pausa|para|reanuda)\b.*(?<!\b(?:mas|muy|tan|menos)) (?:pon|ponme|abre|abreme|lanza|arranca|sube|subele|baja|bajale|apaga|apagala|enciende|enciendela|silencia|quita|quitale|cambia|cambiala)\b/;

function num(s: string | undefined): number | null {
  return spanishNumber(s);
}

const TV = '(?:(?:la|el) )?(?:tele|tv|television|televisor|pantalla)';

const CUANTOS =
  '(?:\\d{1,3}|un|una|uno|dos|tres|cuatro|cinco|diez|quince|veinte|treinta|cuarenta|media|un par de)';
const HORA = '(?:\\d{1,2}|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)';

/**
 * Hora, plazo o condicion («en 10 minutos», «a las 12», «cuando acabe»,
 * «manana»…): el parser no programa nada, asi que una orden asi NO puede
 * ejecutarse al momento. Devolver null la deja al modelo, que si programa.
 */
const DEFERRED = new RegExp(
  [
    `\\ben ${CUANTOS} ?(?:min|mins|minutos?|seg|segundos?|h|horas?|rato|ratito)\\b`,
    '\\ben (?:un )?(?:rato|ratito|momento|poco)\\b',
    `\\bdurante ${CUANTOS}\\b`,
    '\\bdentro de\\b',
    `\\b(?:a|hasta) (?:las ${HORA}|la una)\\b`,
    '\\bhasta que\\b',
    '\\b(?:cuando|luego|despues|manana)\\b',
    '\\bmas tarde\\b',
    '\\b(?:esta|por la) (?:noche|tarde|manana)\\b',
  ].join('|'),
);

/**
 * Muletillas y vocativo delante de la orden: «oye, sube el volumen», «tele, baja
 * el volumen», «oye tele, apágala». No cambian la orden; se quitan antes de leerla.
 */
/**
 * «cambia a la 2», «pon la tele en la 1», «ponla en la 5», «cámbiala a la tres»;
 * también con «el»: «pon la tele en el 5», «ponla en el cinco».
 */
const cambiaALa = (cap: string): RegExp =>
  new RegExp(
    `^(?:(?:cambia|cambiala|cambialo)(?: (?:(?:la|el) )?(?:tele|tv|television|televisor))? a la|(?:pon|ponla|ponlo)(?: (?:(?:la|el) )?(?:tele|tv|television|televisor))? en (?:la|el)) (${cap})$`,
  );
const CAMBIA_A_LA_NUM = cambiaALa('\\d{1,2}');
const CAMBIA_A_LA_PALABRA = cambiaALa('[a-z]+');

const MULETILLA =
  /^(?:(?:oye|oiga|eh|ey|hey|venga|vale|ok|okay) )?(?:asistenta )?(?:(?:tele|tv|television|televisor) )?/;

/** «… en la tele» al final no forma parte de la orden («abre Netflix en la tele»). */
const EN_LA_TELE = / en (?:la |el )?(?:tele|tv|television|televisor|pantalla)$/;

/** «vuelve a <infinitivo>» → la orden en imperativo. */
const IMPERATIVO: Record<string, string> = {
  subir: 'sube',
  bajar: 'baja',
  poner: 'pon',
  encender: 'enciende',
  apagar: 'apaga',
  abrir: 'abre',
  quitar: 'quita',
  silenciar: 'silencia',
  pausar: 'pausa',
  cambiar: 'cambia',
};
const VUELVE_A = new RegExp(`^vuelve a (${Object.keys(IMPERATIVO).join('|')})(l[aeo]s?)?\\b`);

function normalizeOrder(text: string): string {
  return (
    normalizeTvText(text)
      // «pausa.», «abre youtube.»: el punto final del móvil no es parte de la orden.
      .replace(/[\s.]+$/, '')
      // «porfa», «porfi», «x favor», «xfa», «plis»: la cortesía no cambia la orden.
      .replace(
        /\bporf(?:a|i|is)(?:vor)?\b|\bpor favor\b|\bx ?fa(?:vor)?\b|\bplis\b|\bplease\b/g,
        '',
      )
      .trim()
      // «pausa, gracias», «sube el volumen, muchas gracias»: el gracias no cambia la orden.
      .replace(/(?:^| )(?:muchas )?gracias$/, '')
      .replace(MULETILLA, '')
      .replace(EN_LA_TELE, '')
      // «sube el volumen otra vez», «otra vez atrás», «pon otra vez netflix»: repetir
      // es la misma orden. «otra vez» a secas sigue sin orden (al modelo).
      .replace(/^(?:otra vez|de nuevo) /, '')
      .replace(/^([a-z]+) (?:otra vez|de nuevo) /, '$1 ')
      .replace(/ (?:otra vez|de nuevo)$/, '')
      // «vuelve a subir el volumen», «vuelve a ponerla»: el infinitivo es la orden.
      .replace(
        VUELVE_A,
        (_, verbo: string, cl?: string) => `${IMPERATIVO[verbo] ?? verbo}${cl ?? ''}`,
      )
      // «vol 20», «baja vol»: abreviatura de volumen.
      .replace(/\bvol\b/g, 'volumen')
      // «baja el sonido», «súbele el sonido»: es el volumen («quita el sonido» sigue siendo silencio).
      .replace(/^((?:sube|baja)(?:le|lo)?) (?:el )?sonido\b/, '$1 el volumen')
  );
}

/** Pregunta o queja sobre la tele, no una orden. */
const PREGUNTA =
  /^(?:como|por que|porque|para que|sabes|se puede|es posible)\b|\bse (?:apaga|apago|enciende|encendio|prende|prendio)\b/;

/**
 * Delante del verbo de encender/apagar solo vale una muletilla: «la luz, apágala»
 * habla de otra cosa y no puede apagar la tele.
 */
/** «apágala ya», «enciéndela ahora mismo»: no cambia la orden. */
const YA = '(?: (?:ya|ahora)(?: mismo)?)?';
const ANTES_DEL_VERBO = '^(?:(?:ya|venga|vale|bueno|pues|ahora|no|si|puedes|podrias) )*';

/** La orden lleva hora, plazo o condicion: no es para ejecutarla ya. */
export function tvOrderHasTime(text: string): boolean {
  // «pon en YouTube «Mañana» de Shakira»: entre comillas es el título, no una hora.
  return DEFERRED.test(normalizeOrder(text.replace(QUOTED_TITLE_G, ' ')));
}

/** Un título entre comillas («…», "…", “…”) dentro de una orden. */
const QUOTED_TITLE = /[«"“]([^«»"“”\r\n]{1,80})[»"”]/;
const QUOTED_TITLE_G = new RegExp(QUOTED_TITLE.source, 'g');

/** Teclas del mando que se piden por voz (todas están en la lista blanca de tools/tv.ts). */
export type TvKeyName = 'BACK' | 'HOME' | 'ENTER' | 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'EXIT';

const ARROWS: Record<string, TvKeyName> = {
  arriba: 'UP',
  abajo: 'DOWN',
  izquierda: 'LEFT',
  derecha: 'RIGHT',
};

const MEDIA_NAMES = {
  pause: 'pausar',
  play: 'reanudar',
  stop: 'parar',
  rewind: 'rebobinar',
  fastForward: 'avanzar rápido',
} as const;

const KEY_NAMES: Record<TvKeyName, string> = {
  BACK: 'volver atrás',
  HOME: 'ir a la pantalla de inicio',
  ENTER: 'pulsar OK',
  UP: 'pulsar arriba',
  DOWN: 'pulsar abajo',
  LEFT: 'pulsar izquierda',
  RIGHT: 'pulsar derecha',
  EXIT: 'salir de la app',
};

/**
 * «pausa la tele un rato», «baja la tele un poco», «pon la tele en pausa»: la tele
 * dicha en medio, con un final que no cambia la orden. Se quita la tele y se lee
 * otra vez (una sola). «en un rato» sigue siendo «más tarde» (DEFERRED).
 */
const TELE_EN_MEDIO = new RegExp(
  `^(.+?) (?:(?:a|de) )?${TV}( (?:un |una )?(?:poco|poquito|momento|momentito|segundo|segundito|rato|ratito)| ahi| en pausa)$`,
);

/** «2.5», «12,5»: número con decimales (la tele solo entiende enteros). */
const DECIMAL = /(\d{1,3})[.,](\d{1,2})(?!\d)/g;

/**
 * «si me duermo, apaga la tele», «apaga la tele si me duermo», «en cuanto me duerma,
 * apágala»: es una condición, no una orden para ahora; nunca se ejecuta al momento
 * (va al modelo). «sí, apaga la tele» (la coma se pierde: «si apaga la tele») sigue
 * siendo la orden: tras el «sí» viene el verbo y delante solo hay muletillas.
 */
const CONDICION =
  /\b(?:en cuanto|por si|en caso de|cada vez que|siempre que|a no ser que|salvo que)\b/;
const SI_Y_ORDEN =
  /^(?:pon|ponla|ponlo|ponme|abre|abreme|lanza|arranca|sube|subele|baja|bajale|apaga|apagala|apagalo|enciende|enciendela|silencia|mutea|quita|quitale|cambia|cambiala|vuelve|dale|pausa|para|reanuda|si)\b/;
const SOLO_MULETILLAS = /^(?:(?:ya|venga|vale|bueno|pues|ok|okay|oye|si)(?: |$))*$/;

function esCondicion(t: string): boolean {
  if (CONDICION.test(t)) return true;
  for (const m of t.matchAll(/(?<=^| )si (?=\S)/g)) {
    const antes = t.slice(0, m.index).trim();
    const despues = t.slice(m.index + m[0].length);
    if (!SOLO_MULETILLAS.test(antes) || !SI_Y_ORDEN.test(despues)) return true;
  }
  return false;
}

/**
 * El texto de una búsqueda tal y como lo escribió el dueño (en minúsculas):
 * el parser trabaja sin tildes, y «pon en YouTube Peña» buscaba «pena» (la ñ
 * cambia la palabra: «año» → «ano»). Si no se encuentra el tramo, la consulta
 * normalizada de siempre.
 */
export function searchTextAsWritten(original: string, query: string): string {
  const words = query.split(' ').filter(Boolean);
  if (words.length === 0) return query;
  let folded = '';
  for (let i = 0; i < original.length; i++) {
    const ch = original[i] ?? ' ';
    const f = ch
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    folded += f.length === 1 && /[a-z0-9.-]/.test(f) ? f : ' ';
  }
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(?<![a-z0-9])${esc.join(' +')}(?![a-z0-9])`);
  const m = re.exec(folded);
  if (!m) return query;
  return original
    .slice(m.index, m.index + m[0].length)
    .replace(/[^\p{L}\p{N}.-]+/gu, ' ')
    .trim()
    .toLowerCase();
}

const URL_IN_TEXT = new RegExp(TV_LINK_SOURCE, 'i');
/** «pon https://youtu.be/ID [en la tele]», «reproduce este vídeo <enlace>»: el enlace es de YouTube. */
const PLAY_YT_LINK =
  /^(?:pon|ponme|ponlo|ponla|ponmelo|ponmela|reproduce|reproduceme|abre|ensena|ensename)(?: (?:(?:este|el|ese) (?:video|enlace|link)|(?:en|por) (?:la tele|la tv|la television|youtube|you tube)))*$/;
/** «pon <enlace de Netflix> en la tele», «abre en Netflix este enlace <enlace>». */
const PLAY_NETFLIX_LINK =
  /^(?:pon|ponme|ponlo|ponla|ponmelo|ponmela|reproduce|reproduceme|abre|ensena|ensename)(?: (?:(?:este|el|ese) (?:titulo|enlace|link|capitulo|serie|peli|pelicula|documental)|(?:en|por) (?:la tele|la tv|la television|netflix)))*$/;

// Distingue «Jazz y blues» de otro encargo en el mismo mensaje. No se
// inspeccionan verbos dentro de un título citado ni de la URL de un vídeo.
const CLAUSULA_SIGUIENTE =
  /(?:[.!?]\s+|[;,\r\n]\s*|\s+(?:y(?:\s+(?:luego|despues|tambien|ademas|entonces))?|ademas|luego|despues|a continuacion)\s+)/i;
const PIDE_OTRO_PASO =
  /^(?:(?:y|ademas|luego|despues|tambien|entonces)\s+)?(?:(?:en|desde)\s+(?:(?:mi|el|la)\s+)?(?:iphone|ios|android|movil|telefono|pc|ordenador|navegador)\s+)?(?:(?:me|nos|puedes|podrias)\s+)*(?:lee(?:me)?|leer|mira(?:me)?|revisa|consulta|busca(?:me)?|buscar|compara|comprueba|ensena(?:me)?|dime)(?=\s+\S)/i;
const URLS_DE_LA_ORDEN = new RegExp(TV_LINK_SOURCE, 'gi');
const OBJETIVO_OTRO_PASO =
  /\b(?:notas?|agenda|calendario|listas?|archivos?|documentos?|correo|notificaciones?|iphone|ios|android|movil|telefono|pc|ordenador|navegador|amazon|ofertas?|portatil(?:es)?)\b/i;

export function tvTienePasosAdicionales(text: string): boolean {
  const visible = text
    .replace(QUOTED_TITLE_G, ' titulo ')
    .replace(URLS_DE_LA_ORDEN, ' enlace ')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\S\r\n]+/g, ' ');
  return visible
    .split(CLAUSULA_SIGUIENTE)
    .slice(1)
    .some((clausula) => PIDE_OTRO_PASO.test(clausula.trim()) && OBJETIVO_OTRO_PASO.test(clausula));
}

export function parseTvCommand(raw: string): TvIntent | null {
  if (tvTienePasosAdicionales(raw)) return null;
  const found = URL_IN_TEXT.exec(raw);
  const link = found?.[0];
  // «pon https://youtu.be/ID. en la tele»: la puntuación pegada al enlace fuera.
  const text = found
    ? `${raw.slice(0, found.index + found[0].length)} ${raw
        .slice(found.index + found[0].length)
        .replace(/^[.,;:!?)»”"']+/, '')}`
    : raw;
  const quoted = link ? null : searchWithQuotedTitle(text);
  if (quoted) return quoted;
  // Con un enlace, el resto de la orden se lee sin él: así un enlace largo
  // (…&list=…&t=90s) no pasa del tope de texto ni se lee como hora.
  const intent = link
    ? withLinkIntent(parseTvCommandNorm(text.replace(link, ' enlacedelvideo ')), text, link)
    : parseTvCommandNorm(text);
  if (intent?.action !== 'search') return intent;
  // «pon en YouTube https://youtu.be/ID»: el enlace tal cual (el id distingue mayúsculas).
  if (link && intent.text === link) return intent;
  return { ...intent, text: searchTextAsWritten(text, intent.text) };
}

/**
 * «pon en YouTube «Mañana» de Shakira»: el título entre comillas se lee aparte,
 * así «Mañana», «Lunes» o «Las 10» no se toman por una hora (antes iba al
 * modelo como orden diferida). Solo para buscar; el resto sigue igual.
 */
function searchWithQuotedTitle(text: string): TvIntent | null {
  const m = QUOTED_TITLE.exec(text);
  const title = m?.[1]?.trim();
  if (!m || !title) return null;
  const intent = parseTvCommandNorm(text.replace(m[0], ' zztitulozz '));
  if (intent?.action !== 'search' || !intent.text.includes('zztitulozz')) return null;
  const query = intent.text.replace('zztitulozz', title.toLowerCase()).replace(/\s+/g, ' ').trim();
  return { ...intent, text: query.length > 80 ? query.slice(0, 80) : query };
}

function withLinkIntent(intent: TvIntent | null, text: string, link: string): TvIntent | null {
  if (intent?.action === 'search' && intent.text === 'enlacedelvideo') {
    return { ...intent, text: link };
  }
  // «abre en la tele <enlace>» se leía como abrir la app «en la tele enlacedelvideo».
  if (intent && !(intent.action === 'launch' && intent.appId.includes('enlacedelvideo'))) {
    return intent;
  }
  const rest = normalizeOrder(text.replace(link, ' '));
  // «youtu.be/ID en la tele» (el enlace pegado y nada más que la tele): poner, sin verbo.
  const onlyTv = /^en (?:la |el )?(?:tele|tv|television|televisor)$/.test(rest);
  if (youtubeVideoId(link)) {
    return onlyTv || PLAY_YT_LINK.test(rest)
      ? { action: 'search', text: link, appId: 'youtube.leanback.v4' }
      : null;
  }
  // «pon https://www.netflix.com/title/ID en la tele»: ese título en Netflix.
  if (netflixTitle(link)) {
    return onlyTv || PLAY_NETFLIX_LINK.test(rest)
      ? { action: 'search', text: link, appId: 'netflix' }
      : null;
  }
  return null;
}

function parseTvCommandNorm(text: string): TvIntent | null {
  if (esCondicion(normalizeOrder(text))) return null;
  // «vol 2.5» ponía 2 (se perdía lo de detrás del punto). En el volumen se redondea
  // (2.5 → 3, 12,5 → 13); en cualquier otra orden un decimal no tiene sentido: al modelo.
  if (DECIMAL.test(text)) {
    DECIMAL.lastIndex = 0;
    const redondeado = text.replace(DECIMAL, (_, ent: string, dec: string) =>
      String(Math.round(Number(`${ent}.${dec}`))),
    );
    const intent = parseTvCommand(redondeado);
    return intent?.action === 'volume' || intent?.action === 'volumeStep' ? intent : null;
  }
  const direct = parseOne(text);
  if (direct) return direct;
  const t = normalizeOrder(text);
  const m = TELE_EN_MEDIO.exec(t);
  if (m?.[1] && m[2]) return parseOne(`${m[1]}${m[2]}`);
  // «sube el volumen de la tele a 20», «sube la tele a 25», «sube la tele 5».
  const v = VOLUMEN_DE_TELE.exec(t);
  if (v?.[1] && v[2]) return parseOne(`${v[1]}${v[2]}`);
  const s = SUBE_LA_TELE.exec(t);
  if (s?.[1] && s[2]) return parseOne(`${s[1]} el volumen${s[2]}`);
  // «sube el volumen que no se oye», «pausa que voy al baño»: el motivo no cambia la orden.
  const r = MOTIVO.exec(t);
  if (
    r?.[1] &&
    r[2] &&
    !DEFERRED.test(t) &&
    !PREGUNTA.test(t) &&
    !MOTIVO_NO.test(r[2]) &&
    // «pon la tele que empieza el partido»: «pon la tele» solo enciende dicha sola (Nico, 30-oct).
    !PON_LA_TELE.test(r[1]) &&
    parseTvCommand(r[2]) === null
  ) {
    return parseTvCommand(r[1]);
  }
  // «sube el volumen, no se oye» o «… . no se oye»: la coma (o el punto) separa la
  // orden de su motivo, como «que». «no, sube el volumen»: la coletilla de delante sobra.
  const c = COMA.exec(text);
  if (c?.[1] && c[2] && COLETILLA.test(normalizeTvText(c[1]))) {
    return c[2].includes('?') ? null : parseTvCommand(c[2]);
  }
  if (
    c?.[1] &&
    c[2] &&
    !c[2].includes('?') &&
    !DEFERRED.test(t) &&
    !PREGUNTA.test(t) &&
    !COMPOUND.test(t) &&
    !MOTIVO_NO.test(normalizeOrder(c[2])) &&
    !PON_LA_TELE.test(normalizeOrder(c[1])) &&
    parseTvCommand(c[2]) === null
  ) {
    return parseOne(c[1]);
  }
  return null;
}

/** «<orden>, <motivo>» (la primera coma, punto, punto y coma o exclamación). */
const COMA = /^((?:[^,.;!?]|\.(?=\d))+)[,.;!]+(.+)$/;
/** «no, …», «sí, …», «perdona, …»: delante de la orden no cambian nada. */
const COLETILLA = /^(?:no|si|vale|bueno|pues|perdona|perdon|gracias|ok|venga|oye|asistenta)$/;

const PON_LA_TELE = new RegExp(`^(?:pon|ponme|ponnos)${YA} ${TV}`);

/**
 * «conéctate a la TV», «conecta la televisión», «busca la tele», «configura la
 * tele»: querer conectar con la tele (descubrirla y emparejarla si no lo está).
 * Solo con la tele como objeto: «conecta el HDMI» o «busca en YouTube» no.
 */
const CONECTAR =
  /^(?:conectate|conectame|conecta|conectar|conecte|vincula|vinculate|vincular|empareja|emparejate|emparejar|configura|configurame|configurar|busca|buscame|buscar|encuentra|encuentrame|encontrar|localiza|localizame|localizar)(?: (?:me|te|nos))?(?: (?:con|a|en))? (?:la |el |mi |nuestra )?(?:tele|television|televisor|tv|pantalla)$/;

/** «<orden> que/porque <motivo>». */
const MOTIVO = /^(.+?) (?:que|porque|pq|xq) (.+)$/;
/**
 * El «que…» no es un motivo si señala algo («el volumen que tenía antes», «la peli que
 * estaba viendo») o trae otra orden («… que pongas netflix»): entonces va al modelo.
 */
const MOTIVO_NO =
  /\b(?:antes|estaba|estabamos|estaria|tenia|teniamos|habia|dije|dicho|puse|pusiste|pusimos|ultimo|ultima|mismo|misma|anterior|pon|pongas|ponga|ponme|ponla|sube|subas|baja|bajes|apaga|apagues|enciende|enciendas|abre|abras|cambia|cambies|quita|quites|silencia|pausa|pauses|dale|vuelve|vuelvas)\b/;

/** «el volumen de la tele …»: la tele sobra, el volumen es el de la tele. */
const VOLUMEN_DE_TELE = new RegExp(`^(.*\\bvolumen) de ${TV}( .+)$`);
/** «sube/baja la tele a 20» o «… 5»: es el volumen. */
const SUBE_LA_TELE = new RegExp(
  `^((?:sube|baja)(?:le|lo|la)?) ${TV}( (?:(?:a|al|hasta(?: el)?) )?(?:\\d{1,3}|[a-z]+))$`,
);

/**
 * Delante de «apaga la tele» no puede haber otra orden, un motivo ni un «no»:
 * «pausa que voy a apagar la tele» es una pausa, no apagar.
 */
const DELANTE_NO =
  /\b(?:que|porque|pq|xq|cuando|antes|despues|sin|para|hasta|no|voy|vas|vamos|iba|ibamos|pausa|pon|ponme|sube|subele|baja|bajale|quita|dale|abre|cambia|silencia|vuelve|reanuda)\b/;
/** «puedes / me podrías / quiero / hay que apagar la tele»: el infinitivo es la orden. */
const PIDE =
  '^(?:(?:ya|venga|vale|bueno|pues|ahora|ok|oye|hey) )*(?:(?:me|nos) )?(?:puedes|podrias|quiero|quisiera|necesito|hay que)(?: (?:me|nos))?$';

function esOrdenDeEnergia(t: string, verbos: string): boolean {
  if (/\bno (?:apagar|encender|prender)\b/.test(t)) return false;
  if (new RegExp(`${ANTES_DEL_VERBO}(?:${verbos})(?:${YA} ${TV})?${YA}$`).test(t)) return true;
  const m = new RegExp(`\\b(${verbos}) ${TV}\\b`).exec(t);
  if (!m?.[1]) return false;
  const delante = t.slice(0, m.index).trim();
  if (!delante) return true;
  if (m[1].endsWith('r')) return new RegExp(PIDE).test(delante);
  return !DELANTE_NO.test(delante);
}

/** Apps donde buscar es una sola orden sin teclado (recetas de src/tv/search-recipes.ts). */
const SEARCH_APPS: Record<string, string> = {
  youtube: 'youtube.leanback.v4',
  'you tube': 'youtube.leanback.v4',
  netflix: 'netflix',
};
const SEARCH_APP = '(youtube|you tube|netflix)';
const SEARCH_VERB = '(?:busca|buscame|buscar|pon|ponme|reproduce|pone)';
const SEARCH_FILLER =
  /^(?:(?:el|un|una|unos|unas|los|las|la|algun|alguna) )?(?:video|videos|cancion|canciones|tema|temas|clip|clips|trailer|capitulo|serie|peli|pelicula|documental)(?: de)? /;

/**
 * «busca Bailando en YouTube», «pon en YouTube Bailando de Enrique Iglesias»,
 * «pon el trailer de Dune en Netflix» → buscar dentro de esa app. Solo YouTube
 * y Netflix (búsqueda directa); Movistar Plus+ va al modelo (guía + teclado).
 */
function parseSearchInApp(t: string): TvIntent | null {
  const m =
    new RegExp(`^${SEARCH_VERB} en ${SEARCH_APP} (.+)$`).exec(t) ??
    new RegExp(`^${SEARCH_VERB} (.+) en ${SEARCH_APP}$`).exec(t);
  if (!m?.[1] || !m[2]) return null;
  const appWord = SEARCH_APPS[m[1]] ? m[1] : m[2];
  const rawQuery = SEARCH_APPS[m[1]] ? m[2] : m[1];
  const appId = SEARCH_APPS[appWord];
  if (!appId) return null;
  const query = rawQuery.replace(SEARCH_FILLER, '').trim();
  // «pon la tele en youtube», «pon algo en youtube», «pon youtube en youtube»: no hay qué buscar.
  if (
    !query ||
    query.length > 80 ||
    /^(?:la )?(?:tele|tv|television|algo|eso|esto|app)$/.test(query)
  ) {
    return null;
  }
  if (SEARCH_APPS[query] || APP_ALIASES[query] !== undefined) return null;
  return { action: 'search', text: query, appId };
}

function parseOne(text: string): TvIntent | null {
  const t = normalizeOrder(text);
  if (!t) return null;
  if (DEFERRED.test(t)) return null;
  // Preguntas («¿cómo se apaga la tele?», «¿por qué se apaga?», «¿se puede apagar?»)
  // y quejas («la tele no se enciende»): no son órdenes, van al modelo.
  if (PREGUNTA.test(t)) return null;
  // Dos ordenes encadenadas («enciende la tele y pon Netflix», «modo cine y sube»): el parser
  // solo ejecuta una, asi que haria la mitad en silencio. Mejor null y que
  // las atienda el modelo (o se pidan por separado). Va antes de modos y rutinas.
  if (COMPOUND.test(t) || DOS_ORDENES.test(t)) return null;
  // La orden también va para otro aparato («apaga la tele y la luz»): la tele sola sería la mitad.
  if (OTRO_APARATO.test(t)) return null;
  let m: RegExpExecArray | null;

  // «volumen +», «vol -», «volumen +5», «canal +»: como los botones del mando.
  // La normalización convierte «+» en « plus » (Disney+), y «−»/«–» del móvil en
  // espacio; se leen aquí antes de perderlos.
  m = /^(?:(?:el|la) )?(volumen|vol|canal) ?(plus|-) ?(\d{1,2})?$/.exec(
    normalizeOrder(text.replace(/[\u2212\u2013\u2014]/g, '-')),
  );
  if (m?.[1] && m[2]) {
    const up = m[2] === 'plus';
    if (m[1] === 'canal') return m[3] ? null : { action: 'channel', channel: up ? 'up' : 'down' };
    const n = m[3] === undefined ? DEFAULT_VOLUME_STEP : Number(m[3]);
    if (n > 0) {
      const steps = Math.min(MAX_VOLUME_STEP, n) * (up ? 1 : -1);
      return n > MAX_VOLUME_STEP
        ? { action: 'volumeStep', steps, requested: n }
        : { action: 'volumeStep', steps };
    }
  }

  // «vuelve atrás», «atrás», «pulsa el botón de atrás»: tecla BACK del mando.
  if (
    new RegExp(
      `^(?:(?:vuelve|volver|ve|vete|dale(?: al?)?|pulsa|presiona|toca)(?: (?:hacia|para))? )?(?:(?:el )?boton (?:de )?)?atras(?: (?:en|de) ${TV})?$`,
    ).test(t) ||
    // «volver», «vuelve», «regresa» a secas: también es la tecla atrás.
    new RegExp(`^(?:vuelve|volver|regresa|regresar)(?: (?:en|de) ${TV})?$`).test(t)
  ) {
    return { action: 'key', name: 'BACK' };
  }
  // «ve a inicio», «vuelve al inicio», «pulsa el botón de inicio», «pantalla de inicio»,
  // «home»: tecla HOME del mando (la pantalla de inicio de la tele).
  if (
    new RegExp(
      `^(?:(?:ve|vete|vuelve|volver|ir|regresa|regresar|vamos) (?:a|al|a la) |(?:dale(?: al?)?|pulsa|presiona|toca) (?:(?:el )?boton(?: de)? )?)?(?:(?:la )?(?:pantalla|menu) de )?(?:inicio|home)(?: (?:en|de) ${TV})?$`,
    ).test(t)
  ) {
    return { action: 'key', name: 'HOME' };
  }
  // Mando: «ok», «pulsa ok», «aceptar» (ENTER); «arriba», «pulsa abajo», «flecha izquierda»,
  // «muévete a la derecha» (flechas); «salir», «sal de la app» (EXIT).
  const PULSA =
    '(?:(?:pulsa|presiona|toca|dale(?: al?)?|da(?:le)? a) (?:(?:el )?boton(?: de)? )?)?';
  if (new RegExp(`^${PULSA}(?:ok|okay|aceptar|enter|intro)$`).test(t)) {
    return { action: 'key', name: 'ENTER' };
  }
  m = new RegExp(
    `^(?:${PULSA}(?:la )?(?:flecha (?:de )?)?|(?:muevete|ve|vete|baja|sube) (?:a la |hacia (?:la )?|para )?|a la |hacia (?:la )?)(arriba|abajo|izquierda|derecha)$`,
  ).exec(t);
  if (m?.[1] && ARROWS[m[1]]) {
    return { action: 'key', name: ARROWS[m[1]] as TvKeyName };
  }
  if (
    new RegExp(
      `^(?:${PULSA}salir|sal|sal de (?:la )?(?:app|aplicacion)|cierra (?:la|esta) (?:app|aplicacion))$`,
    ).test(t)
  ) {
    return { action: 'key', name: 'EXIT' };
  }
  // Modo de imagen: «pon la imagen en estándar», «imagen oscura», «pon el modo de imagen juego».
  // Va antes de las rutinas: «la imagen en modo cine» cambia la imagen, «modo cine» es la rutina.
  m = new RegExp(
    `^(?:(?:pon|poner|cambia|cambiar|deja|dejar)(?: (?:la|el))? )?(?:modo de imagen|imagen)(?: (?:en|a|al|de))?(?: modo)? ([a-z ]{2,30}?)(?: (?:en|de) ${TV})?$`,
  ).exec(t);
  if (m?.[1]) {
    const word = m[1].trim();
    const hit = PICTURE_WORDS.find(([re]) => re.test(word));
    if (hit) return { action: 'picture', pictureMode: hit[1] };
    return null;
  }

  // Rutinas: "modo cine", "pon el modo cine con Netflix", "noche de peli".
  if (/\bmodo (?:cine|pelicula|peli)\b|\bnoche de (?:cine|peli|pelicula)\b/.test(t)) {
    m = /\bcon ([a-z0-9][a-z0-9 .+-]{0,40})$/.exec(t);
    return { action: 'scene', scene: 'cine', ...(m?.[1] ? { appId: m[1].trim() } : {}) };
  }
  // "modo noche", "pon el modo nocturno": volumen bajo sin encender.
  if (/\bmodo (?:noche|nocturno)\b/.test(t)) {
    m = /\bcon ([a-z0-9][a-z0-9 .+-]{0,40})$/.exec(t);
    return { action: 'scene', scene: 'noche', ...(m?.[1] ? { appId: m[1].trim() } : {}) };
  }
  // «modo juego», «pon el modo deportes», «modo estándar/vivo/eco»: el modo de imagen
  // de la tele. «modo normal» a secas no: es ambiguo y va al modelo. («modo cine»
  // es la rutina de arriba, que además baja luces y abre la app).
  m = new RegExp(
    `^(?:(?:pon|ponme|poner|activa|activar|cambia a|cambiar a)(?: el)? )?modo (juego|juegos|videojuegos|gaming|deporte|deportes|futbol|estandar|vivo|viva|vivido|vivida|intenso|intensa|eco|ahorro|ahorro de energia)(?: (?:en|de) ${TV})?$`,
  ).exec(t);
  if (m?.[1]) {
    const word = m[1];
    const hit = PICTURE_WORDS.find(([re]) => re.test(word));
    if (hit) return { action: 'picture', pictureMode: hit[1] };
  }
  // "apaga todo" / "apagalo todo": aviso y apagar la tele.
  if (/^(?:apaga|apagar|apagalo|apagamelo) todo[\s,.!]*$/.test(t)) {
    return { action: 'scene', scene: 'apagar-todo' };
  }

  // Estado: preguntas, no ordenes.
  if (
    new RegExp(
      `\\b(?:que (?:esta|estan|hay) (?:viendo|puesto|poniendo)|^que hay$|que (?:estoy|estamos) viendo|que se ve|esta ${TV} (?:encendida|apagada)|esta encendida|esta apagada|estado de ${TV}|^(?:a )?que volumen (?:tiene|esta|hay|lleva)|^(?:a )?cuanto (?:volumen )?(?:tiene|esta|hay|lleva)(?: (?:el|de) volumen)?$|^(?:en )?que canal (?:tiene|esta|hay)(?: puesto)?|^que (?:app|aplicacion) (?:tiene|esta|hay)(?: (?:abierta|puesta))?$)\\b`,
    ).test(t)
  ) {
    return { action: 'status' };
  }

  // Sonido antes que energia: "apaga el sonido" es silenciar, no apagar la tele.
  if (
    /\b(?:quita|quitale|desactiva) (?:el )?(?:silencio|mute)\b|\b(?:activa|vuelve|devuelve|pon|vuelve a poner) (?:el )?sonido\b|\b(?:enciende|enciendele) (?:el )?(?:sonido|audio)\b|\bdesilencia|\bdesmute|\bunmute\b/.test(
      t,
    )
  ) {
    return { action: 'mute', on: false };
  }
  if (
    /^(?:(?:pon|ponla|ponlo|deja|dejala|dejalo)(?: la tele| la tv)? )?sin (?:sonido|voz)$/.test(
      t,
    ) ||
    /\b(?:silencia|silencio|mutea|mute|calla)\b|\b(?:apaga|quita|quitale|quitalo) (?:el )?(?:sonido|audio|volumen)\b/.test(
      t,
    )
  ) {
    return { action: 'mute', on: true };
  }

  if (esOrdenDeEnergia(t, 'apaga|apagar|apagame|apagala|apagalo')) {
    return { action: 'power', on: false };
  }
  if (
    esOrdenDeEnergia(
      t,
      'enciende|encender|enciendeme|enciendela|enciendelo|prende|prender|prendela',
    )
  ) {
    return { action: 'power', on: true };
  }
  // «pon la tele», «ponme la tv», «pon la tele ya»: encender (decisión de Nico,
  // 30-oct-2026). Solo la frase sola: con destino («pon la tele en la 5», «… a 20»,
  // «… más baja», «… en netflix») sigue con su regla o con el modelo.
  if (
    new RegExp(
      `${ANTES_DEL_VERBO}(?:pon|ponme|ponnos)${YA} (?:(?:la|el) )?(?:tele|tv|television|televisor)${YA}$`,
    ).test(t)
  ) {
    return { action: 'power', on: true };
  }
  // «conéctate a la TV», «conecta la televisión», «configura la tele»: descubrir
  // y emparejar (la tool lo hace; aquí solo se reconoce la intención).
  if (CONECTAR.test(t)) return { action: 'connect' };

  // "baja a la mitad", "volumen a la mitad": lee el volumen real y lo deja
  // en la mitad; nunca sube. "sube a la mitad" no entra (seria ambiguo).
  if (
    /^(?:(?:baja(?:le|lo)?|pon(?:me|le)?|deja(?:lo)?|reduce)(?: el)?(?: volumen)?(?: la (?:tele|tv))?|(?:el )?volumen) (?:(?:de|en) (?:la )?(?:tele|tv) )?(?:a|hasta) la mitad(?: (?:(?:a|de|en) )?(?:la )?(?:tele|tv))?$/.test(
      t,
    ) ||
    /^(?:(?:baja|pon|deja)(?:me|le|lo)? )?(?:la )?mitad de(?: el)? volumen$/.test(t)
  ) {
    return { action: 'volumeHalf' };
  }

  // "sube a tope", "volumen al maximo", "sube del todo": 100. Nico lo decidio el 30-oct-2026
  // («a tope es a tope»); antes era un tope de seguridad de 50.
  if (
    /^(?:sube(?:le|lo|la)?(?: (?:el volumen|la tele|la tv))?|pon(?:me)?(?:lo|la)?(?: (?:la tele|la tv))?|(?:pon(?:me)? )?el volumen|volumen) (?:(?:a|al) (?:tope|maximo|full)|del todo)(?: (?:(?:a|de) )?(?:la )?(?:tele|tv))?$/.test(
      t,
    )
  ) {
    return { action: 'volume', level: VOLUME_TOPE };
  }
  // «bájala a tope», «baja el volumen al máximo» o «del todo»: bajar todo lo posible es el mínimo
  // (VOLUME_MINIMO, 1), nunca 0 ni silencio.
  if (
    /^baja(?:le|lo|la)?(?: (?:el volumen|la tele|la tv))? (?:(?:a|al) (?:tope|maximo)|del todo)(?: (?:(?:a|de) )?(?:la )?(?:tele|tv))?$/.test(
      t,
    )
  ) {
    return { action: 'volume', level: VOLUME_MINIMO };
  }
  // «volumen máximo», «pon el volumen máximo» (sin «al»): igual que «al máximo»; «volumen mínimo»: 1.
  if (/^(?:(?:pon(?:me|le)? )?el )?volumen maximo$/.test(t))
    return { action: 'volume', level: VOLUME_TOPE };
  if (/^(?:(?:pon(?:me|le)? )?el )?volumen minimo$/.test(t)) {
    return { action: 'volume', level: VOLUME_MINIMO };
  }
  // «volumen al mínimo», «bájalo al mínimo»: VOLUME_MINIMO (1), nunca 0 ni silencio.
  if (
    /^(?:baja(?:le|lo|la)?(?: (?:el volumen|la tele|la tv))?|(?:pon(?:me|le|lo|la)? )?el volumen|volumen|pon(?:lo|la)) (?:a|al) (?:minimo|lo minimo)(?: (?:(?:a|de) )?(?:la )?(?:tele|tv))?$/.test(
      t,
    )
  ) {
    return { action: 'volume', level: VOLUME_MINIMO };
  }

  // Volumen absoluto: "volumen a 20", "pon el volumen al 15", "baja el volumen a 10".
  m =
    new RegExp(`\\bvolumen (?:a|al|en|hasta(?: el)?) (\\d{1,3}|[a-z]+${Y_UNIT})\\b`).exec(t) ??
    new RegExp(`^(?:(?:pon|ponme|deja)(?: el)? )?volumen (\\d{1,3}|[a-z]+${Y_UNIT})$`).exec(t) ??
    // «sube a 30», «baja a 10», «pon la tele a 15», «ponla a 20», «déjala a 12».
    new RegExp(
      `^(?:(?:sube(?:le|lo|la)?|baja(?:le|lo|la)?)(?: el volumen)?|(?:pon(?:me)?|deja)(?:lo|la)?(?: ${TV})?) (?:a|al|hasta(?: el)?) (\\d{1,3}|[a-z]+${Y_UNIT})$`,
    ).exec(t);
  if (m) {
    const level = num(m[1]);
    if (level !== null && level >= 0 && level <= 100) return { action: 'volume', level };
  }
  // Paso grande: «sube mucho», «bájale bastante», «sube un montón», «baja mucho más el volumen».
  m = new RegExp(
    `^(sube|subele|subelo|subela|baja|bajale|bajalo|bajala)(?: (?:el|al) volumen)? ${MUCHO}(?: mas)?(?: (?:el|al) volumen)?(?: (?:a |de )?${TV})?$`,
  ).exec(t);
  if (m?.[1]) {
    return {
      action: 'volumeStep',
      steps: m[1].startsWith('sube') ? BIG_VOLUME_STEP : -BIG_VOLUME_STEP,
    };
  }
  // «mucho más volumen», «bastante menos volumen», «mucho más alto», «ponla mucho más fuerte».
  if (
    new RegExp(`^${MUCHO} mas (?:de )?volumen$`).test(t) ||
    new RegExp(`\\b${MUCHO} mas (?:alto|alta|fuerte)\\b`).test(t)
  ) {
    return { action: 'volumeStep', steps: BIG_VOLUME_STEP };
  }
  if (
    new RegExp(`^${MUCHO} menos (?:de )?volumen$`).test(t) ||
    new RegExp(`\\b${MUCHO} mas (?:bajo|baja|bajito|bajita|flojo|flojito|suave)\\b`).test(t)
  ) {
    return { action: 'volumeStep', steps: -BIG_VOLUME_STEP };
  }
  // Volumen relativo: "sube el volumen", "baja 5", "sube un poco", "bajale dos",
  // "bajalo un poco", "sube un pelin" (aqui ya se habla de la tele: lo es el volumen).
  // La cantidad puede ir antes de «el volumen»: «baja un poco mas el volumen»,
  // «subele un poco al volumen», «baja dos el volumen».
  m = new RegExp(
    `^(sube|subele|subelo|subela|baja|bajale|bajalo|bajala)(?: el)?(?: volumen)?(?: un (?:poco|poquito|poquitin|pelin|pelito)(?: mas)?| mas| (\\d{1,2}|(?!(?:de|la|el|a|ya|ahora)\\b)[a-z]+${Y_UNIT})(?: puntos?| puntitos?| niveles?| veces| vez)?| (un par)(?: de (?:puntos?|puntitos?|niveles?|veces))?)?(?: (?:el|al) volumen)?(?: (?:a|de) ${TV}| (?:la |el )?(?:tele|tv|television|televisor))?${YA}$`,
  ).exec(t);
  if (m?.[1]) {
    // «un par (de puntos)»: 2.
    const n = m[3] !== undefined ? 2 : m[2] === undefined ? DEFAULT_VOLUME_STEP : num(m[2]);
    if (n !== null && n > 0) {
      const steps = Math.min(MAX_VOLUME_STEP, n);
      const signed = m[1].startsWith('sube') ? steps : -steps;
      // Se recorta a MAX_VOLUME_STEP por seguridad, pero se dice: «sube 20» no sube 15 en silencio.
      return n > MAX_VOLUME_STEP
        ? { action: 'volumeStep', steps: signed, requested: n }
        : { action: 'volumeStep', steps: signed };
    }
  }
  // «más volumen», «un poco más de volumen», «volumen (para) arriba»; «menos volumen», «volumen abajo».
  if (
    /^(?:(?:(?:pon|ponme|ponle|dale|dame) )?(?:un poco )?mas (?:de )?volumen|volumen (?:(?:para )?arriba|mas))$/.test(
      t,
    )
  ) {
    return { action: 'volumeStep', steps: DEFAULT_VOLUME_STEP };
  }
  if (
    /^(?:(?:(?:pon|ponme|ponle|dale|dame) )?(?:un poco )?menos (?:de )?volumen|volumen (?:(?:para )?abajo|menos))$/.test(
      t,
    )
  ) {
    return { action: 'volumeStep', steps: -DEFAULT_VOLUME_STEP };
  }
  // «más alto», «pon la tele más baja», «ponla más fuerte», «más bajito».
  if (/\bmas (?:alto|alta|fuerte)\b/.test(t)) {
    return { action: 'volumeStep', steps: DEFAULT_VOLUME_STEP };
  }
  if (/\bmas (?:bajo|baja|bajito|bajita|flojo|flojito|suave)\b/.test(t)) {
    return { action: 'volumeStep', steps: -DEFAULT_VOLUME_STEP };
  }

  // Canales.
  if (/^cambia (?:de|el) canal$/.test(t)) return { action: 'channel', channel: 'up' };
  if (
    /\b(?:siguiente canal|canal siguiente|sube (?:de |el |un )?canal|canal arriba|canal mas|otro canal)\b/.test(
      t,
    )
  ) {
    return { action: 'channel', channel: 'up' };
  }
  if (
    /\b(?:canal anterior|anterior canal|baja (?:de |el |un )?canal|canal abajo|canal menos)\b/.test(
      t,
    )
  ) {
    return { action: 'channel', channel: 'down' };
  }
  m =
    /\bcanal (?:numero )?(\d{1,4})\b/.exec(t) ??
    /^(?:pon|ponme|sintoniza) (?:la|el) (\d{1,2})$/.exec(t) ??
    // «cambia al 7», «cámbiala al 24», «cambia la tele al 3».
    new RegExp(`^(?:(?:cambia|cambiala|cambialo)(?: ${TV})?|pasa|pasate) al (\\d{1,2})$`).exec(t) ??
    CAMBIA_A_LA_NUM.exec(t);
  if (m?.[1]) return { action: 'channel', channel: String(Number(m[1])) };
  // "pon la uno", "canal cinco": numero en palabras (solo los de NUM_WORDS).
  m =
    /\bcanal (?:numero )?([a-z]+)$/.exec(t) ??
    /^(?:pon|ponme) (?:la|el) ([a-z]+)$/.exec(t) ??
    CAMBIA_A_LA_PALABRA.exec(t);
  const chWord = m?.[1] && /^[a-z]+$/.test(m[1]) ? spanishNumber(m[1]) : null;
  if (chWord !== null && chWord >= 1) {
    return { action: 'channel', channel: String(chWord) };
  }

  // Entradas.
  m = /\bhdmi ?([1-4])\b/.exec(t);
  if (m) return { action: 'input', input: `hdmi${m[1]}` };

  // Reproduccion.
  // «adelanta», «avance rápido», «rebobina el vídeo», «retrocede»: una pulsación de avance o
  // retroceso. Con segundos («adelanta 10 segundos») va al modelo: la tele no salta exacto.
  const QUE =
    '(?: (?:la|el) (?:peli|pelicula|serie|cancion|video|musica|capitulo|episodio|partido|programa))?';
  if (new RegExp(`^(?:adelanta|avanza|avance rapido|avanza rapido)${QUE}$`).test(t)) {
    return { action: 'media', command: 'fastForward' };
  }
  if (new RegExp(`^(?:rebobina|retrocede|atrasa)${QUE}$`).test(t)) {
    return { action: 'media', command: 'rewind' };
  }
  // «pausa la tele», «reanuda la tv», «quita la pausa a la tele»: la tele dicha al final.
  // «play a la peli», «dale al play a la serie», «ponle pausa a la peli»: lo que se
  // pausa o reanuda tampoco cambia la orden (la tecla es la misma).
  const sinTele = t
    .replace(new RegExp(` (?:(?:a|de) )?${TV}${YA}$`), '')
    .replace(
      / (?:(?:a|de|en|con) )?(?:la (?:peli|pelicula|serie|cancion|musica)|el (?:video|capitulo|episodio|partido|programa))$/,
      '',
    );
  if (
    /^(?:pausa|pause|pausala|pausalo|para|deten|detenla|detenlo|pon(?:le)?(?: la| el)? (?:pausa|pause)|pon(?:la|lo|le)? en pausa|(?:dale(?: al?| el| la)?|pulsa|presiona|toca)(?: (?:el )?boton(?: de)?)? (?:pausa|pause)|dale a la pausa|(?:pausa|para|deten) (?:la (?:peli|pelicula|serie|cancion|musica)|el (?:video|capitulo|episodio|partido|programa)))(?: (?:un )?(?:momento|momentito|segundo|segundito|rato|ratito)| ahi)?$/.test(
      sinTele,
    )
  ) {
    return { action: 'media', command: 'pause' };
  }
  if (
    /^(?:play|(?:dale(?: al?| el)?|pon(?:le)?(?: el)?|pulsa|presiona|toca)(?: (?:el )?boton(?: de)?)? play|dale a reproducir|(?:sigue|continua) reproduciendo|reanuda|continua|sigue|quita(?:le)? la pausa|(?:reanuda|continua|sigue con) (?:la (?:peli|pelicula|serie|cancion|musica)|el (?:video|capitulo|episodio|partido|programa)))$/.test(
      sinTele,
    )
  ) {
    return { action: 'media', command: 'play' };
  }
  // «stop», «pulsa stop», «dale al stop»: la tecla stop del mando (como en tools/tv.ts media).
  if (/^(?:(?:dale (?:al?)|pulsa|presiona|toca) )?stop$/.test(sinTele)) {
    return { action: 'media', command: 'stop' };
  }

  const busca = parseSearchInApp(t);
  if (busca) return busca;

  // Apps: "abre X" acepta cualquier nombre; "pon X" solo nombres conocidos
  // (si no, "pon la 1" o "pon algo de musica" lanzarian apps inventadas).
  m =
    /\b(?:abre|abreme|abrir|lanza|arranca|entra en|quiero ver) (?:la app de |la aplicacion de |el |la |los |las )?([a-z0-9][a-z0-9 .+-]{0,40})$/.exec(
      t,
    );
  const abre = m?.[1] ? appName(m[1]) : '';
  if (abre) return { action: 'launch', appId: abre };
  m =
    /\b(?:pon|ponme) (?:el |la )?([a-z0-9][a-z0-9 .+-]{0,40})$/.exec(t) ??
    /^(?:ve|vete|ir|vamos) a (?:la app de |el |la )?([a-z0-9][a-z0-9 .+-]{0,40})$/.exec(t);
  const pon = m?.[1] ? appName(m[1]) : '';
  if (pon && APP_ALIASES[pon] !== undefined) return { action: 'launch', appId: pon };

  return null;
}

/** Lo que va detrás del nombre de la app y no es parte de él. */
const APP_COLA = new RegExp(
  ` (?:ya|ahora(?: mismo)?|otra vez|de nuevo|gracias|un (?:rato|ratito|momento|segundo)|en ${TV})$`,
);

/** Lo que se está viendo, no una app: «abre la peli», «abre la serie». */
const LO_QUE_SE_VE =
  '(?:la |una |esa |esta )?(?:peli|pelicula|serie|cancion|musica)|(?:el |un |ese |este )?(?:video|capitulo|episodio|partido|programa)';

/**
 * «abre ya», «abre eso», «abre la app», «abre la tele»: no dicen qué app. Sin
 * nombre no se lanza nada (antes buscaba una app llamada «ya»); va al modelo.
 */
/** «abre el menú (de netflix)»: el menú no es una app, y la tele no tiene tecla de menú aquí. */
const MENU = '(?:el )?menu(?: de .+)?';

const SIN_APP = new RegExp(
  `^(?:ya|ahora(?: mismo)?|otra vez|de nuevo|gracias|eso|esto|esa|esta|algo|alguna|(?:una |alguna |esa |esta )?(?:app|apps|aplicacion|aplicaciones)|${TV}|${LO_QUE_SE_VE}|${MENU})$`,
);

/**
 * «abre youtube ya», «abre netflix, que quiero ver una peli», «abre netflix en la
 * tele un rato»: solo el nombre («youtube ya» no es ninguna app instalada).
 */
function appName(raw: string): string {
  let s = raw.trim().replace(/ que .*$/, '');
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(APP_COLA, '').trim();
  }
  // «abre la serie de netflix», «pon la peli en disney»: la app es lo de detrás.
  const deApp = DE_APP.exec(s);
  if (deApp?.[1])
    return APP_ALIASES[deApp[1]] !== undefined && !SOLO_TV.test(deApp[1]) ? deApp[1] : '';
  return SIN_APP.test(s) ? '' : s;
}

/** «la serie de netflix», «la peli en disney». */
const DE_APP = new RegExp(`^(?:${LO_QUE_SE_VE}) (?:de|en) (.+)$`);
const SOLO_TV = new RegExp(`^${TV}$`);

/** Como se entendio la orden, en castellano (para confirmar al usuario). */
/** «youtube» → «YouTube», «disney» → «Disney+»: el nombre de la app como se escribe. */
function appLabel(appId: string): string {
  return APP_NAMES[APP_ALIASES[appId] ?? appId] ?? appId;
}

export function describeTvIntent(i: TvIntent): string {
  switch (i.action) {
    case 'power':
      return i.on ? 'encender la tele' : 'apagar la tele';
    case 'volume':
      return `poner el volumen a ${i.level}`;
    case 'volumeHalf':
      return 'bajar el volumen a la mitad';
    case 'volumeStep':
      return `${i.steps > 0 ? `subir el volumen ${i.steps}` : `bajar el volumen ${-i.steps}`}${
        i.requested ? ` (pediste ${i.requested}; el máximo de una vez es ${Math.abs(i.steps)})` : ''
      }`;
    case 'mute':
      return i.on ? 'silenciar la tele' : 'quitar el silencio';
    case 'channel':
      return i.channel === 'up'
        ? 'pasar al siguiente canal'
        : i.channel === 'down'
          ? 'volver al canal anterior'
          : `poner el canal ${i.channel}`;
    case 'launch':
      return `abrir ${appLabel(i.appId)}`;
    case 'media':
      return MEDIA_NAMES[i.command];
    case 'input':
      return `cambiar a ${i.input.toUpperCase()}`;
    case 'status':
      return 'mirar el estado de la tele';
    case 'connect':
      return 'conectar con la tele';
    case 'scene':
      if (i.scene === 'apagar-todo') return 'apagarlo todo';
      return `activar el modo ${i.scene}${i.appId ? ` con ${appLabel(i.appId)}` : ''}`;
    case 'key':
      return KEY_NAMES[i.name];
    case 'picture':
      return `poner la imagen en modo ${PICTURE_NAMES[i.pictureMode] ?? i.pictureMode}`;
    case 'search':
      return `buscar «${i.text}» en ${appLabel(i.appId)}`;
  }
}

/**
 * Aviso extra para la respuesta cuando la orden no se cumple tal cual se pidió
 * (p. ej. «sube 20» se recorta a 15). null si no hay nada que avisar.
 */
export function tvIntentNotice(i: TvIntent): string | null {
  if (i.action === 'volumeStep' && i.requested) {
    const verbo = i.steps > 0 ? 'subir' : 'bajar';
    const hecho = i.steps > 0 ? 'subido' : 'bajado';
    const max = Math.abs(i.steps);
    return `Pediste ${verbo} ${i.requested}, pero de una vez ${i.steps > 0 ? 'subo' : 'bajo'} como mucho ${max}: lo he ${hecho} ${max}.`;
  }
  return null;
}

const SCREENSHOT_PC =
  /\b(?:ordenador|pc|port[aá]til|escritorio|windows|m[oó]vil|iphone|chrome|navegador|correo|telegram)\b/i;
const SCREENSHOT_TV_NOUN = '(?:(?:la|el|mi|nuestra|esa|esta) )?(?:tele|tv|television|televisor)';
const SCREENSHOT_SHOT_NOUN =
  '(?:(?:una?|la) )?(?:(?:captura|pantallazo|foto|imagen|screenshot)(?: de (?:la )?pantalla)?|pantalla)';
const SCREENSHOT_REQ_VERB =
  '(?:(?:(?:me|nos) )?(?:puedes|podrias|quiero|quisiera) )?(?:(?:ver|mirar|mira(?:me)?|(?:(?:me|nos) )?(?:da(?:me|nos|s)?|manda(?:me|nos|s)?|envia(?:me|nos|s)?|haz(?:me|nos)?|haces|hacer|saca(?:me|nos|s)?|sacar|toma(?:me|s)?|tomar|pasa(?:me|nos|s)?|pasar|muestra(?:me|nos|s)?|mostrar(?:me|nos)?|ensena(?:me|nos|s)?|ensenar(?:me|nos)?)|a ver) )?';
const SCREENSHOT_NOUN_RE = new RegExp(
  `^${SCREENSHOT_REQ_VERB}${SCREENSHOT_SHOT_NOUN}(?: (?:de(?:l)?|en))? ${SCREENSHOT_TV_NOUN}(?: ahora(?: mismo)?| ya)?$`,
);
const SCREENSHOT_DIRECT_RE = new RegExp(
  `^(?:(?:me|nos) )?(?:(?:puedes|podrias) )?(?:(?:(?:me|nos) )?(?:ensena(?:me|nos|s)?|ensenar(?:me|nos)?|muestra(?:me|nos|s)?|mostrar(?:me|nos)?|captura(?:me|s|r)?)|a ver) ${SCREENSHOT_TV_NOUN}(?: ahora(?: mismo)?| ya)?$`,
);
const SCREENSHOT_WHATS_ON_RE = new RegExp(
  `^(?:(?:me|nos) )?(?:(?:puedes|podrias) )?(?:(?:(?:me|nos) )?(?:ensena(?:me|nos|s)?|ensenar(?:me|nos)?|muestra(?:me|nos|s)?|mostrar(?:me|nos)?|mira(?:me|s)?)|a ver) (?:que (?:hay|se ve|sale|esta puesto)|lo que (?:hay|se ve|sale)) en (?:(?:la )?pantalla de )?${SCREENSHOT_TV_NOUN}(?: ahora(?: mismo)?| ya)?$`,
);

function matchesTvScreenshot(raw: string): boolean {
  const cleaned = normalizeTvText(raw)
    .replace(/\bporf(?:a|i|is)(?:vor)?\b|\bpor favor\b|\bx ?fa(?:vor)?\b|\bplis\b|\bplease\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:^| )(?:muchas )?gracias$/, '')
    .replace(/^(?:(?:oye|oiga|eh|ey|hey|venga|vale|ok|okay|bueno|pues) )+/, '')
    .replace(/^asistenta /, '')
    .trim();
  if (!cleaned) return false;
  if (
    DEFERRED.test(cleaned) ||
    esCondicion(cleaned) ||
    PREGUNTA.test(cleaned) ||
    COMPOUND.test(cleaned) ||
    OTRO_APARATO.test(cleaned)
  ) {
    return false;
  }
  return (
    SCREENSHOT_NOUN_RE.test(cleaned) ||
    SCREENSHOT_DIRECT_RE.test(cleaned) ||
    SCREENSHOT_WHATS_ON_RE.test(cleaned)
  );
}

/**
 * ¿Pide una captura de la pantalla de la tele (para mandar foto real, sin pasar por el modelo)?
 */
export function wantsTvScreenshot(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 100 || /[\r\n]/.test(trimmed)) return false;
  if (SCREENSHOT_PC.test(trimmed)) return false;
  if (matchesTvScreenshot(trimmed)) return true;
  const withoutPlace = withoutTvPlace(trimmed);
  return withoutPlace !== trimmed && matchesTvScreenshot(withoutPlace);
}
