import { foldAccents } from '../text.js';

const wordsCache = new Map<string, string[]>();

/**
 * Un separador en una etiqueta («cable-usb») también delimita una palabra.
 * Las notas se repiten turno a turno y la consulta se compila una vez: la
 * caché por texto evita replegar acentos y re-tokenizar cada nota en cada
 * turno. Acotada y solo para textos cortos (una consulta-documento no entra).
 */
export function memoryWords(text: string): string[] {
  if (text.length > 512) return foldAccents(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  const cached = wordsCache.get(text);
  if (cached) return cached;
  const words = foldAccents(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (wordsCache.size >= 4096) wordsCache.clear();
  wordsCache.set(text, words);
  return words;
}

/**
 * Variantes regulares de número. Se generan en la consulta, nunca recortando
 * la nota por prefijo: una cifra o el nombre Ana deben coincidir enteros.
 * Las dos lecturas de -es cubren «trenes» y «coches».
 */
function variants(word: string): string[] {
  if (word.length < 3 || !/^\p{L}+$/u.test(word)) return [];
  const out = [word.endsWith('z') ? `${word.slice(0, -1)}ces` : `${word}s`];
  if (/[lrndj]$/.test(word)) out.push(`${word}es`);
  if (word.length >= 4 && /[aeiou]s$/.test(word)) out.push(word.slice(0, -1));
  if (word.length >= 5 && /[lrndj]es$/.test(word)) out.push(word.slice(0, -2));
  if (word.length >= 5 && word.endsWith('ces')) out.push(`${word.slice(0, -3)}z`);
  return out;
}

const stemCache = new Map<string, string>();

/**
 * Raíz ligera del español, aplicada a los dos lados (consulta y nota) solo
 * para reconocer la misma palabra con otra forma: «revisa»/«revisión»,
 * «vacunar»/«vacuna», «resúmenes»/«resuma», «comprarle»/«compre»,
 * «cumpleaños»/«cumple», «despierta»/«despertar». No es un stemmer de
 * biblioteca ni recorta por prefijo: exige raíz de 4+ letras al casar, para
 * que «sol» no case con «solo», «mar» con «marzo» ni «pan» con «pantalón»,
 * y una coincidencia de raíz vale la mitad que la literal.
 */
export function memoryStem(word: string): string {
  const cached = stemCache.get(word);
  if (cached !== undefined) return cached;
  let w = word;
  if (w.length >= 4 && /^\p{L}+$/u.test(w)) {
    // Enclíticos: comprarle -> comprar, levantarse -> levantar. La base debe
    // ser un infinitivo/gerundio de verdad: «duerme» no es «duer» + «me».
    w = w.replace(
      /^(.+(?:ando|iendo|ar|er|ir))(me|te|se|le|les|nos|lo|la|los|las)$/,
      (whole, base: string) => (base.length >= 5 ? base : whole),
    );
    if (w.startsWith('cumpleanos')) w = 'cumple';
    // Diptongos de conjugación: despierta -> desperta, duerme -> dorme.
    if (w.length >= 6) w = w.replace(/ie/g, 'e').replace(/ue/g, 'o');
    const cut = (n: number, min = 3) => {
      if (w.length - n >= min) w = w.slice(0, -n);
    };
    // Plural primero («resúmenes» -> resumen, «reuniones» -> reunión) y
    // después un solo sufijo: repetir el recorte se come la raíz
    // («revisa» -> revis, no revi; «semana» -> seman, no sem).
    if (w.endsWith('es')) cut(2);
    else if (w.endsWith('s')) cut(1);
    if (w.endsWith('amiento')) cut(7, 4);
    else if (w.endsWith('amento')) cut(6, 4);
    else if (w.endsWith('acion')) cut(5, 4);
    else if (w.endsWith('mente')) cut(5, 5);
    else if (w.endsWith('ando') || w.endsWith('iendo')) cut(w.endsWith('iendo') ? 5 : 4);
    else if (/(ado|ada|ido|ida)$/.test(w)) cut(3);
    else if (/(illo|illa)$/.test(w)) cut(4);
    else if (/(ito|ita)$/.test(w)) cut(3);
    else if (w.endsWith('ista')) cut(4);
    else if (w.endsWith('idad')) cut(4);
    else if (w.endsWith('ion')) cut(3, 4);
    else if (/(ar|er|ir)$/.test(w)) cut(2);
    else if (/(an|en)$/.test(w)) cut(2);
    else if (w.endsWith('al')) cut(2, 4);
    else if (/[aeo]$/.test(w)) cut(1);
  }
  if (stemCache.size >= 10_000) stemCache.clear();
  stemCache.set(word, w);
  return w;
}

// Vocabulario cotidiano para cuando no hay un modelo semántico disponible.
// Dos mecanismos, y la diferencia importa:
// - Familias de sinónimos (simétricas): «coche» y «auto» se buscan el uno al
//   otro. Si una palabra aparece en dos familias manda la última, así que las
//   familias genéricas van después de las específicas que la mencionan.
// - Expansiones dirigidas (de la consulta a la nota): la palabra de la
//   pregunta es más genérica que la de la nota («vehículo» -> bicicleta,
//   «medicamentos» -> alérgico, «streaming» -> suscripción). Al revés no:
//   buscar «bicicleta» no debe traer el coche, ni «alérgico» todo fármaco.
// Un sinónimo vale 1/2 de una coincidencia literal y una expansión dirigida 3/4 (antes todo 1/4:
// la paráfrasis era el fallo medido y con 1/4 perdía contra cualquier
// palabra genérica repetida en otra nota). No expandimos nombres propios,
// cantidades ni categorías enteras («salud», «ropa», «familia»): eso
// convierte una pregunta sin respuesta en un acierto falso.
const related = new Map<string, string[]>();
for (const family of [
  'aviso alerta recordatorio reminder notificacion',
  'agenda calendario calendar',
  'reunion meeting acta',
  'cita appointment',
  'vuelo flight avion aeropuerto terminal embarque',
  'billete ticket boleto pasaje',
  'coche auto automovil car',
  'bicicleta bici bike',
  'trabajo empleo curro job',
  'teletrabaja teletrabajo remoto',
  'horario schedule',
  'domicilio residencia address',
  'alquiler arriendo renta mensualidad',
  'correo email mail',
  'telefono movil celular phone',
  'ordenador computadora computador portatil laptop',
  'televisor television tv',
  'caduca expira vence',
  'caducidad expiracion vencimiento',
  'banco bancaria bancario bank',
  'musica musical music banda',
  'aprender estudiar',
  'mascota pet perro perra gato gata',
  'casa hogar vivienda piso apartamento',
  'comida come comer cena cenar restaurante cocina',
  'gusta encanta favorito favorita preferido preferida',
  'vacuna vacunar vacunacion inmunizacion',
  'resumen resuma resumir sintesis',
  'correr corre trotar trote footing running',
  'despierta despertar levantarse levanta madruga madrugar',
  'dormir duerme sueno descansar descanso acuesta acostarse',
  'cafe cafeteria',
  'dentista dental dientes muelas',
  'japones japonesa sushi',
  'suscripcion subscripcion streaming plataforma',
  'wifi internet conexion router red',
  'zapatos zapato calzado zapatillas',
  'cumpleanos aniversario',
  'viaje viajes vacaciones',
  'jefe jefa encargado encargada',
  'medico medica doctor doctora',
  'alergico alergica alergia intolerante intolerancia',
  'desparasitacion antiparasitaria antiparasitario',
  'medicina medicamento farmaco pastilla',
  'impuesto impuestos hacienda tributo fiscal',
  'renta declaracion gestoria',
  'noche nocturno',
  'amigo amiga amistad',
  'madre mama',
  'padre papa',
  'hermana hermano',
  'comprar compra compre compras',
  'consultar pregunta preguntar duda',
]) {
  const words = family.split(' ').flatMap((word) => [word, ...variants(word)]);
  for (const word of words) related.set(word, words);
}

// De la palabra genérica de la pregunta a las concretas de la nota.
const expansions = new Map<string, string[]>(
  Object.entries({
    vehiculo: ['coche', 'auto', 'bicicleta', 'moto', 'furgoneta'],
    rueda: ['bicicleta', 'moto'],
    ruedas: ['bicicleta', 'moto'],
    raqueta: ['padel', 'tenis'],
    medicamento: ['alergico', 'alergia', 'medicina', 'pastilla'],
    medicamentos: ['alergico', 'alergia', 'medicina', 'pastilla'],
    farmaco: ['alergico', 'alergia', 'medicina'],
    alimento: ['comida', 'come', 'comer', 'alergico'],
    alimentos: ['comida', 'come', 'comer', 'alergico'],
    evita: ['come', 'comer', 'bebe', 'alcohol'],
    evitar: ['come', 'comer', 'bebe', 'alcohol'],
    domicilio: ['barrio', 'direccion', 'residencia'],
    direccion: ['barrio', 'calle', 'domicilio'],
    vivienda: ['alquiler', 'casa', 'hogar', 'piso'],
    piso: ['casa', 'vivienda', 'hogar'],
    internet: ['wifi', 'conexion', 'router'],
    conecta: ['wifi', 'internet', 'conexion'],
    conectar: ['wifi', 'internet', 'conexion'],
    streaming: ['suscripcion', 'plataforma'],
    plataforma: ['suscripcion', 'streaming'],
    plataformas: ['suscripcion', 'streaming'],
    impuesto: ['renta', 'declaracion', 'hacienda', 'gestoria'],
    impuestos: ['renta', 'declaracion', 'hacienda', 'gestoria'],
    bucal: ['dentista', 'dental', 'dientes', 'limpieza'],
    trotar: ['corre', 'correr'],
    levanta: ['despierta', 'despertar'],
    levantarse: ['despierta', 'despertar', 'desayuna', 'desayuno'],
    madruga: ['despierta', 'despertar'],
    idioma: ['italiano', 'ingles', 'frances', 'aleman', 'portugues', 'lengua'],
    lengua: ['italiano', 'ingles', 'frances', 'aleman', 'portugues', 'idioma'],
    entidad: ['banco', 'aseguradora', 'compania'],
    canal: ['telegram', 'correo', 'email', 'whatsapp'],
    medio: ['telegram', 'correo', 'email', 'whatsapp'],
    grupo: ['banda', 'musica', 'conjunto'],
    junta: ['reunion'],
    juntas: ['reunion'],
    musica: ['cancion', 'canciones', 'banda'],
    cancion: ['musica'],
    documento: ['pasaporte', 'dni', 'carnet', 'licencia'],
    viaje: ['pasaporte', 'vuelo', 'tren'],
    fin: ['domingo', 'sabado'],
    fines: ['domingo', 'sabado'],
    semana: ['domingo', 'sabado'],
    noche: ['cena', 'cenar', 'tarde'],
    cenar: ['restaurante', 'cena'],
    sushi: ['japones', 'restaurante'],
    pizza: ['italiano', 'restaurante'],
    pasta: ['italiano', 'restaurante'],
    cafeina: ['cafe'],
    mascota: ['perro', 'perra', 'gato', 'gata'],
    teletrabaja: ['remoto', 'trabaja'],
    teletrabajo: ['remoto', 'trabaja'],
    encanta: ['gusta', 'favorito'],
    gusta: ['favorito', 'preferido'],
    consultar: ['preguntar', 'pregunta'],
    consultarle: ['preguntar', 'pregunta'],
    comprarle: ['comprar', 'compra', 'compre'],
    lacteo: ['lactosa', 'leche', 'intolerante'],
    lacteos: ['lactosa', 'leche', 'intolerante'],
    reside: ['vive', 'vivienda', 'piso', 'domicilio'],
    residir: ['vive', 'vivienda', 'piso', 'domicilio'],
    mar: ['puerto', 'playa'],
    cuarto: ['trastero', 'habitacion', 'dormitorio'],
    trastos: ['trastero'],
    cobra: ['hipoteca', 'alquiler', 'recibo'],
    cobrar: ['hipoteca', 'alquiler', 'recibo'],
    banco: ['cuenta', 'hipoteca', 'tarjeta'],
    bebida: ['alcohol', 'bebe', 'cerveza', 'vino', 'refresco'],
    ingresan: ['cuenta', 'nomina', 'salario'],
    ingresar: ['cuenta', 'nomina', 'salario'],
    sueldo: ['nomina', 'salario', 'cuenta'],
    jornada: ['trabaja', 'trabajo', 'horario', 'turno'],
    practica: ['entrena', 'deporte'],
    practicar: ['entrena', 'deporte'],
    muro: ['escalada', 'rocodromo', 'pared'],
    gato: ['mascota'],
    perro: ['mascota'],
    dormir: ['acuesta', 'acostarse', 'duerme'],
    identidad: ['dni', 'pasaporte', 'carnet'],
    digital: ['tableta', 'ordenador', 'movil', 'pantalla'],
    graduar: ['oculista', 'gafas', 'vista', 'optica'],
    graduan: ['oculista', 'gafas', 'vista', 'optica'],
    instrumento: ['piano', 'guitarra', 'violin', 'flauta', 'bateria', 'trompeta', 'saxofon'],
  }),
);

export interface TermEvidence {
  /** Puntuación: literal 1, variante/raíz/sinónimo 1/2, etiqueta exacta `tagWeight`. */
  score: number;
  /** Términos distintos de la consulta que casaron (de cualquier forma). */
  matched: number;
}

/**
 * Compilar una vez por búsqueda, incluso con un documento largo como consulta.
 * El coste por nota depende de sus palabras, no del tamaño de la pregunta.
 * Un término repetido, en plural o también en una etiqueta cuenta una sola vez.
 *
 * Además de la puntuación devuelve cuántos términos casaron: es la evidencia
 * que usa la abstención (una sola palabra compartida de una pregunta con
 * varios temas no basta para afirmar que la nota responde).
 */
export function compileTermMatcher(tokens: readonly string[], tagWeight = 1) {
  const exact = new Set(tokens);
  const aliases = new Map<string, string[]>();
  const stems = new Map<string, string[]>();
  // Palabra de la nota -> términos de la consulta que la reclaman, con su
  // factor. Una misma palabra puede responder a dos términos de la pregunta
  // («plataformas de streaming» -> suscripción, «vehículo de dos ruedas» ->
  // bicicleta): cuentan los dos, o la abstención la descartaría por casar
  // «solo» un término cuando en realidad casa la pregunta entera.
  const nearby = new Map<string, Map<string, number>>();
  const nearbyStems = new Map<string, Map<string, number>>();
  const push = (map: Map<string, string[]>, key: string, token: string) => {
    const list = map.get(key);
    if (list) {
      if (!list.includes(token)) list.push(token);
    } else map.set(key, [token]);
  };
  const addNearby = (word: string, token: string, factor: number) => {
    for (const [map, key] of [
      [nearby, word],
      [nearbyStems, memoryStem(word)],
    ] as const) {
      if (map === nearbyStems && key.length < 4) continue;
      let claimants = map.get(key);
      if (!claimants) {
        claimants = new Map();
        map.set(key, claimants);
      }
      if (factor > (claimants.get(token) ?? 0)) claimants.set(token, factor);
    }
  };
  for (const token of exact) {
    for (const alias of variants(token)) push(aliases, alias, token);
    const stem = memoryStem(token);
    if (stem.length >= 4 && stem !== token) push(stems, stem, token);
    // Sinónimo simétrico 1/2; expansión dirigida 3/4: es la intención
    // concreta de esta pregunta, no una equivalencia genérica del idioma.
    for (const other of related.get(token) ?? []) addNearby(other, token, 1 / 2);
    for (const other of expansions.get(token) ?? []) addNearby(other, token, 3 / 4);
    // La forma flexionada de la pregunta también expande por su raíz.
    if (stem.length >= 4) {
      for (const other of expansions.get(stem) ?? []) addNearby(other, token, 3 / 4);
    }
  }
  return (words: readonly string[], tags: readonly string[]): TermEvidence => {
    if (!exact.size) return { score: 0, matched: 0 };
    const hits = new Map<string, number>();
    const credit = (token: string, factor: number, weight: number, isTag: boolean) => {
      // La etiqueta exacta manda (tagWeight); una etiqueta que solo casa por
      // sinónimo o raíz es metadata débil y no debe empatar con la palabra
      // escrita en la nota («alimentos» -> etiqueta comida vs «no come»).
      const value = factor === 1 ? weight : isTag ? factor / 2 : factor;
      if (value > (hits.get(token) ?? 0)) hits.set(token, value);
    };
    const add = (word: string, weight: number, isTag: boolean) => {
      if (exact.has(word)) credit(word, 1, weight, isTag);
      for (const token of aliases.get(word) ?? []) credit(token, 1 / 2, weight, isTag);
      const stem = memoryStem(word);
      if (stem.length >= 4) {
        for (const token of stems.get(stem) ?? []) credit(token, 1 / 2, weight, isTag);
      }
      for (const [token, factor] of nearby.get(word) ?? []) credit(token, factor, weight, isTag);
      if (stem.length >= 4) {
        // Raíz de un sinónimo: dos saltos («teletrabaja» -> trabaja ->
        // trabajo, «medicamentos» -> medicamento -> médico). Vale la mitad
        // del sinónimo para no empatar con la palabra buscada de verdad.
        for (const [token, factor] of nearbyStems.get(stem) ?? []) {
          credit(token, factor / 2, weight, isTag);
        }
      }
    };
    for (const word of words) add(word, 1, false);
    for (const tag of tags) add(tag, tagWeight, true);
    let score = 0;
    for (const value of hits.values()) score += value;
    return { score, matched: hits.size };
  };
}

export function compileTerms(tokens: readonly string[], tagWeight = 1) {
  const match = compileTermMatcher(tokens, tagWeight);
  return (words: readonly string[], tags: readonly string[]): number => match(words, tags).score;
}
