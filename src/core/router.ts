/**
 * Request-level router (levels 1-4): local, deterministic, zero-cost.
 *
 * The level drives the iteration budget, reasoning effort and model selection.
 * Voice instructions are transport metadata, not part of the task.
 *
 * Design rules (team, 11-oct-2026, inside the zero-cost rule): no LLM for the
 * classification itself (deciding the level must not spend model quota),
 * deterministic, every classification logged, and the user can force a level
 * with a prefix ("n1: ..." .. "n4: ..." or "nivel 1: ...").
 */
import { claimsExternalAction } from './hecho.js';

export type RequestLevel = 1 | 2 | 3 | 4;

export interface RequestClassification {
  level: RequestLevel;
  /** Why this level was chosen; logged verbatim for auditability. */
  reasons: string[];
  /** True when the user forced the level with a prefix. */
  override: boolean;
}

/** Multi-step build/change verbs and phrases (Spanish + English), level 4. */
const LEVEL4 = [
  /\bimplement(?:a(?:r)?)?\b/i,
  /\brefactor/i,
  /\bmigra\b/i,
  /\bmigrar\b/i,
  /\bdespliega\b/i,
  /\bdesplegar\b/i,
  /\bdeploy\b/i,
  /\bcrea(?:r)? una (?:app|web|herramienta|skill)\b/i,
  /\bconstru/i,
  /\b(?:arquitectura|architecture)\b/i,
  /\bdise[ñn]a(?:r)? (?:el|la|un|una) (?:sistema|m[oó]dulo)/i,
  /\bbuild\b/i,
  /\bfull[\s-]?stack/i,
  /\bde punta a punta\b/i,
  /\bend[\s-]?to[\s-]?end\b/i,
];
/** Research/compare work, level 3-4 depending on breadth. */
const LEVEL3 = [
  /\b(?:investig(?:a(?:r)?|ues)|research|investigate)\b/i,
  /\b(?:analiz(?:a|ar)|analices|analy[sz]e)\b/i,
  /\b(?:compar(?:a|ar|es|e)|contrast)\b/i,
  /\b(?:planifica(?:r)?|organiza(?:r)?|organi[sz]e)\b/i,
  /^(?:please\s+)?plan\s+(?:my|our|a|an|the)\b/i,
  /\baudita\b/i,
  /\brevisa\b/i,
  /\bdiagnostica\b/i,
  /\barregla\b/i,
  /\bfix\b/i,
  /\bcorrige\b/i,
  /\bintegra\b/i,
  /\bactualiza\b/i,
  /\ba[ñn]ade\b/i,
  /\bprograma\b/i,
  /\bconfigura\b/i,
];
/** Single simple actions, level 2. */
const LEVEL2 = [
  /\b(?:busca(?:r)?|find|search)\b/i,
  /\benv[ií]a\b/i,
  /\bmanda\b/i,
  /\b(?:lee|leer|read)\b/i,
  /\b(?:resume|resumir|res[uú]meme|summari[sz]e)\b/i,
  /\b(?:traduce|traducir|trad[uú]ceme|translate)\b/i,
  /\b(?:recu[eé]rdame|av[ií]same|despi[eé]rtame|remind me)\b/i,
  /\brecordatorio\b/i,
  /\brecuerda\b/i,
  /\babre\b/i,
  /\bdescarga\b/i,
  /\blista\b/i,
  /\bborra\b/i,
  /\belimina\b/i,
  /\bcancela\b/i,
  /\bapaga\b/i,
  /\benciende\b/i,
];
/** Direct-answer questions and chatter, level 1. */
const LEVEL1 = [
  /^[¡!¿]?\s*(?:hola|buenas|buenos d[ií]as|hey|gracias|ok|vale|s[ií]|no|hello|hi|thanks)(?![\p{L}\p{N}_])/iu,
  /^(?:what|when|where|who|how|which)\b/i,
  // «¿» de apertura opcional: en español casi toda pregunta escrita bien lo lleva, y
  // sin él «¿qué hora es?» nunca era nivel 1.
  // Fin de palabra a mano: con \b, «qué» no casaba (la «é» no cuenta como letra para \b).
  /^\s*¿?\s*(qu[eé]|cu[aá]l|cu[aá]ndo|d[oó]nde|qui[eé]n|cu[aá]nto|c[oó]mo)(?![\p{L}\p{N}_]).*\??\s*$/iu,
];

/** Motivo de un texto sin ninguna señal: nivel 3 por prudencia, no por contenido. */
const SIN_SENALES = 'sin senales de mayor nivel: estandar';

const OVERRIDE = /^\s*(?:n([1-4])|nivel\s+([1-4]))\s*[:.-]\s*/i;

/**
 * Classify one user request. Pure: same text in, same level out, no I/O.
 *
 * Precedence: explicit user override > multi-step build signals (4) >
 * research/change signals (3) > single action (2) > short direct question (1).
 * Long, multi-sentence requests with several action verbs climb one level:
 * breadth is the real cost driver, not any single keyword.
 */
export function classifyRequest(text: string): RequestClassification {
  const reasons: string[] = [];
  const body = text.replace(VOZ_MARCA, ' ').trim().normalize('NFC');
  const override = OVERRIDE.exec(body);
  if (override) {
    const level = Number(override[1] ?? override[2]) as RequestLevel;
    return { level, reasons: [`prefijo explicito del usuario (nivel ${level})`], override: true };
  }
  // Consultar una definición no implica construir aquello que se nombra.
  if (/^¿?qu[eé] significa (?:la palabra |el t[eé]rmino )?[\p{L}-]+[?.!]?$/iu.test(body)) {
    return { level: 1, reasons: ['definición breve'], override: false };
  }
  const hit4 = LEVEL4.find((re) => re.test(body));
  if (hit4) {
    reasons.push(`senal de construccion multi-paso: ${hit4.source}`);
    return { level: 4, reasons, override: false };
  }
  const hits3 = LEVEL3.filter((re) => re.test(body)).map((re) => re.source);
  const hits2 = LEVEL2.filter((re) => re.test(body)).map((re) => re.source);
  const sentences = body.split(/[.!?\n]+/).filter((s) => s.trim().length > 0).length;
  const actions = hits3.length + hits2.length;
  if (hits3.length) {
    reasons.push(`tarea de investigacion/cambio: ${hits3[0]}`);
    if (actions >= 2 || sentences >= 3) {
      reasons.push('varias acciones o frases: sube a 4 por amplitud');
      return { level: 4, reasons, override: false };
    }
    return { level: 3, reasons, override: false };
  }
  if (hits2.length) {
    reasons.push(`accion simple: ${hits2[0]}`);
    if (
      actions >= 2 &&
      (sentences >= 2 || /[,;]|\b(?:y|luego|despu[eé]s|and|then)\b/i.test(body))
    ) {
      reasons.push('varias acciones encadenadas: sube a 3');
      return { level: 3, reasons, override: false };
    }
    return { level: 2, reasons, override: false };
  }
  if (body.length <= 120 && LEVEL1.some((re) => re.test(body))) {
    reasons.push('pregunta directa o charla corta');
    return { level: 1, reasons, override: false };
  }
  reasons.push(SIN_SENALES);
  return { level: 3, reasons, override: false };
}

/**
 * Iteration budget per level, scaled from the configured base. Levels only
 * shrink the ceiling, never grow it past base: a misclassified small task
 * costs a retry, a misclassified big one must never lose headroom it had.
 */
export function iterationBudgetFor(level: RequestLevel, base: number): number {
  if (!Number.isInteger(base) || base < 0) {
    throw new RangeError(`base budget must be a non-negative integer, got ${base}`);
  }
  switch (level) {
    case 1:
      return Math.min(base, 10);
    case 2:
      return Math.min(base, 25);
    default:
      return base;
  }
}

/**
 * Marca con que /voz envuelve lo que oyó (webui/voz-turno.ts vozPanelPrompt). Se busca
 * en todo el texto: el turno puede llevar algo delante (fecha, contexto) y la marca
 * no deja de ser de /voz por eso.
 */
const VOZ_MARCA = /\[Por voz desde \/voz[^\]]*\]\s*/;

/** Texto a clasificar o precargar, sin confundir la instrucción del canal con la tarea. */
export function stripVoiceMarker(prompt: string): string {
  return VOZ_MARCA.test(prompt) ? prompt.replace(VOZ_MARCA, ' ').trim() : prompt;
}

export interface FastRoute {
  /** true = este turno puede ir al modelo rápido (PA_MODELO_RAPIDO). */
  fast: boolean;
  /** Por qué, para el log. */
  reason: string;
}

/**
 * Acciones con consecuencia o datos sensibles: NUNCA bajan al modelo rápido ni
 * al barato del freno de presupuesto, aunque la frase sea corta («borra eso»,
 * «paga el recibo»). Un modelo menor se equivoca más justo donde equivocarse
 * cuesta dinero, un borrado, un mensaje a un tercero o un hecho durable mal
 * guardado; el ahorro de un turno no paga eso. Preguntar por dinero no es
 * moverlo: los patrones piden verbo de acción, no el tema.
 */
const SENSITIVE: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\b(?:paga|compra|reserva|transfiere|ingresa|abona|vende|contrata|suscribe|domicilia|pagar|reservar|transferir|abonar|contratar|suscribir|pay|buy|purchase|transfer|subscribe|book (?:me |us )?(?:a |an |the )?(?:flight|train|hotel|ticket|room))\b/i,
    'dinero o compromiso',
  ],
  [
    // El movimiento de dinero también se pide como sustantivo («haz una
    // transferencia», «realiza el pago», «quiero un bizum»): sin esta clase
    // solo casaba el verbo y la orden quedaba degradable. Se exige verbo de
    // acción o intención pegado al sustantivo; preguntar por un pago no mueve
    // dinero («¿cuándo llega la transferencia?» no casa).
    /\b(?:(?:haz|realiza|efectua|ordena|autoriza|programa)(?:me)?|hacer|realizar|efectuar|make|place)\s+(?:una?|la|el|los|las|a|an|the)?\s*(?:transferencia|pago|ingreso|bizum|cargo|domiciliacion|transfer|payment|deposit)\b|\b(?:quiero|necesito|i want|i need)\s+(?:hacer\s+|realizar\s+|make\s+)?(?:una?|la|el|a|an|the)?\s*(?:transferencia|pago|ingreso|bizum|transfer|payment)\b/i,
    'dinero o compromiso',
  ],
  [
    /\b(?:(?:puedes|podrias|quiero que intentes|necesito que intentes) comprar|comprar(?:me|nos|lo|la|los|las)|suscribete)\b/i,
    'dinero o compromiso',
  ],
  [
    /\b(?:borrar?|eliminar?|formatear?|desinstalar?|vacia la papelera|delete|erase|uninstall)\b/i,
    'borrado',
  ],
  [
    /\b(?:(?:re)?enviar?|mandar?|responder?|llamar?|escribe|escribir|di)(?:les?|(?:me|nos|se)?l[oa]s?)\b|\b(?:(?:re)?enviar?|mandar?|send|forward|reply to|call)\b/i,
    'mensaje a un tercero',
  ],
  [
    /\b(env[ií]a|enviar|manda|mandar|escribe|escribir|llama|llamar|responde|responder|reenv[ií]a)\b[^.?!]{0,60}\b(a|al|para)\b/i,
    'mensaje a un tercero',
  ],
  [
    // Pasar/compartir algo a un tercero es el mismo mensaje con otro verbo
    // («pásale el presupuesto a Carla», «comparte el informe con Marta»,
    // «share the report with Marta»): faltaba la clase entera. «Pasa» a secas
    // no basta (pasa la página, pasa el documento a PDF): exige pronombre de
    // tercero, destinatario o canal. Compartir sí implica salida al exterior.
    /\b(?:pasa(?:le|les|sel[oa]s?)|comparte(?:le|les|sel[oa]s?|l[oa]s?)?|share\s+(?:the|my|this|that|it|a|an|your\s+screen|screen))\b|\b(?:pasa|pasar|comparte|compartir)\b[^.?!]{0,60}\b(?:a|al|para)\s+(?!(?:pdf|word|excel|powerpoint|limpio|formato)\b)|\b(?:comparte|compartir|share)\b[^.?!]{0,60}\b(?:con|with|to)\b|\b(?:pasa|pasar|comparte|compartir|share)\b[^.?!]{0,60}\b(?:por|via|v[ií]a|through|on)\s+(?:whatsapp|telegram|correo|email|slack|signal|imessage)\b/i,
    'mensaje a un tercero',
  ],
  [
    /\b(contrasena|clave del banco|tarjeta|cvv|pin\b|credencial|token de acceso|password|credit card)/i,
    'credenciales',
  ],
  [
    /\b(?:(?:recuerda|guarda|apunta|anota)(?:me)?|no olvides|remember|save)\b[^.?!]{0,40}\b(que|mi|me|soy|tengo|vivo|prefiero|that|my|i)\b/i,
    'memoria durable',
  ],
  [
    /\b(instala|instalar|ejecuta|ejecutar|powershell|remove-item|sudo\b|chmod\b)/i,
    'ejecución o instalación',
  ],
  [/(\/etc\/|system32|\.env\b|\.ssh\b|id_rsa|vault\b)/i, 'ruta o fichero sensible'],
  [
    /\b(cancelar?|anular?|cancel)\b[^.?!]{0,40}\b(reserva|vuelo|tren|hotel|suscripcion|cita|pedido|cuenta|flight|reservation|order|appointment|subscription|booking)s?\b/i,
    'cancelación con compromiso',
  ],
  [messageOrderPattern(), 'mensaje a un tercero'],
];

/** Los verbos ambiguos cuentan como orden al inicio de una petición o de un paso encadenado. */
function messageOrderPattern(): RegExp {
  const start =
    /(?:^|[.?!¿¡;:,\n]|\b(?:por favor|porfa|puedes|podrias|quiero que|necesito que|luego|despues|y|please|then|and|can you|could you|would you|will you)\b)[ \t]*(?:les?\s+)?/;
  const actions = [
    // «Avísale» no es «avísame». Las horas no son destinatarios.
    /(?:avisa|notifica|comunica|contesta|responde)r?(?:les?|sel[oa]s?)\b/,
    /(?:avisa[rs]?|avises|notifica[rs]?|notifiques|comunica[rs]?|comuniques|contesta[rs]?|contestes|responde[rs]?|respondas)\s+(?:a|al)\s+(?!(?:las (?:\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)|la una|primera hora|tiempo|llegar|salir)\b)\S/,
    // «Ponle [a alguien] un WhatsApp», «pon un mensaje a alguien» o «WhatsApp a…».
    /(?:pon|poner)les?\s+(?:a\s[^.?!\n]{1,40}\s)?(?:un|el|otro)\s+(?:mensaje|whatsapp|telegram|sms|imessage|correo)\b/,
    /(?:(?:pon|poner)\s+)?(?:(?:un|el|otro)\s+)?(?:mensaje|whatsapp|telegram|sms|imessage|correo)\s+(?:a|al|para)\s+\S/,
    /(?:responde[rs]?|respondas|contesta[rs]?|contestes|publica[rs]?|publiques)\s+(?:en|por|via)\s+(?:(?:el|un|mi)\s+)?(?:grupo|canal|chat|whatsapp|telegram|signal|slack|sms|imessage|correo)\b/,
    // Text/message/email también son sustantivos («read my last text message»).
    /(?:text|message|e-?mail|dm)\s+(?!(?:size|history|settings?|is|was|has|format(?:ting)?|messaging|notifications?|in|for|and|or)\b)\S/,
    /(?:reply|post|tell|notify)\s+(?!me\b)[^.?!\n]{0,80}\b(?:channel|chat|whatsapp|telegram|signal|slack|sms|imessage|e-?mail|discord|twitter|(?:on|to) x)\b/,
  ];
  // Solo se combinan literales de aquí, una vez al importar el módulo.
  return new RegExp(`${start.source}(?:${actions.map((re) => re.source).join('|')})`, 'i');
}

/** Motivo sensible si el turno no debe bajar de modelo; null si puede. Puro. */
export function sensitiveRouteReason(prompt: string): string | null {
  // Las tildes se desplazan con los pronombres («págaselo», «elimínalo»).
  // Solo se retiran sufijos de imperativos conocidos, nunca de nombres libres.
  const body = prompt
    .replace(VOZ_MARCA, ' ')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(
      /\b(paga|compra|reserva|transfiere|ingresa|abona|vende|contrata|suscribe|domicilia|borra|elimina|formatea|desinstala|instala|ejecuta|cancela|anula)(?:me|te|les?|nos|se)?(?:l[oa]s?)?\b/gi,
      '$1',
    );
  for (const [re, why] of SENSITIVE) {
    if (re.test(body)) return `tarea sensible (${why}): no baja de modelo`;
  }
  return null;
}

/**
 * Complejidad que la clasificación por verbos no ve: texto largo pegado, código
 * o varias frases encadenadas. Aunque el verbo sea «resume» (nivel 2), resumir
 * 3.000 caracteres no es tarea de modelo rápido.
 */
export function complexRouteReason(prompt: string): string | null {
  const body = stripVoiceMarker(prompt).trim();
  if (body.includes('```')) return 'lleva código: va al principal';
  if (body.length > 600) return 'texto largo: va al principal';
  const sentences = body.split(/[.!?\n]+/).filter((s) => s.trim().length > 0).length;
  if (sentences >= 4) return 'varias frases encadenadas: va al principal';
  return null;
}

/**
 * Peticiones cortas y fáciles que classifyRequest deja en nivel 3 «sin señales»
 * (no llevan verbo de su lista): «ponme al día», «dime un chiste», «explícame
 * qué es X en dos frases». Solo el arranque imperativo/pregunta cuenta; una
 * afirmación («mi madre dice que…») no es una petición fácil y sigue arriba.
 */
const EASY_REQUEST =
  /^\s*¿?\s*(ponme|cu[eé]ntame|dime|expl[ií]came|explica|corrige|res[uú]meme|trad[uú]ceme|recu[eé]rdame|av[ií]same|despi[eé]rtame|pon|quita|sube|baja|pausa|reanuda|sigue|enciende|apaga)\b/i;

/**
 * ¿La respuesta del modelo rápido basta, o este turno se repite con el
 * principal? Escalado por calidad, no solo por error del proveedor: respuesta
 * vacía o una negativa sin haber usado herramientas en una tarea de acción.
 * Solo sin llamadas de herramienta: si ya actuó, repetir podría duplicar el
 * efecto, así que su respuesta (aunque floja) se entrega y queda en el log.
 */
export function fastReplyEscalation(input: {
  error: string | null;
  text: string;
  toolCalls: number;
  /** El turno pedía una acción (nivel 2), no solo charla. */
  actionTask: boolean;
}): string | null {
  if (input.error) return 'el modelo rápido falló';
  if (input.toolCalls > 0) return null;
  const text = input.text.trim();
  if (!text) return 'respuesta vacía del modelo rápido';
  if (input.actionTask && claimsExternalAction(text)) {
    return 'acción anunciada sin herramientas';
  }
  if (
    input.actionTask &&
    text.length <= 160 &&
    /\b(no puedo|no s[eé] c[oó]mo|no tengo acceso|no me es posible|soy una ia|como modelo de lenguaje|i (?:cannot|can['’]t|don['’]t have access|am unable to))\b/i.test(
      text,
    )
  ) {
    return 'negativa sin herramientas en tarea de acción';
  }
  return null;
}

/**
 * Ruta por dificultad (idea de los modelos especializados de Meta, 6-nov-2026;
 * ampliada 13-dic-2026): lo fácil va a un modelo rápido; lo que pide trabajo de
 * verdad, al principal. Pura y sin coste, como classifyRequest, y conservadora:
 * ante la duda (o un nivel forzado 2-4) se queda en el principal.
 *
 * - Sensible o complejo (sensitiveRouteReason/complexRouteReason): principal,
 *   siempre. Antes un «borra eso» por /voz sí bajaba; ya no.
 * - Charla o pregunta directa (nivel 1, también «n1: …»): rápido.
 * - Acción simple corta (nivel 2, ≤400 caracteres): rápido. Antes solo /voz;
 *   un «busca el precio…» escrito pagaba el modelo caro sin necesidad.
 * - Petición fácil sin señales («ponme al día», «dime un chiste»): rápido.
 * - Turno de /voz sin señales: rápido (frase hablada normal).
 * - Todo lo demás (nivel 3-4 con señales): principal.
 *
 * El nivel forzado por el usuario («n1: …») manda incluso sobre la guarda
 * sensible: es su decisión explícita, no una bajada automática.
 */
export function fastRouteFor(prompt: string, opts: { hasImages?: boolean } = {}): FastRoute {
  if (opts.hasImages) {
    return { fast: false, reason: 'turno con imágenes: va al principal' };
  }
  const voz = VOZ_MARCA.test(prompt);
  const body = voz ? prompt.replace(VOZ_MARCA, ' ').trim() : prompt;
  const c = classifyRequest(body);
  if (c.override) {
    return c.level === 1
      ? { fast: true, reason: 'nivel 1 forzado por el usuario' }
      : { fast: false, reason: `nivel ${c.level} forzado por el usuario` };
  }
  const sensitive = sensitiveRouteReason(body);
  if (sensitive) return { fast: false, reason: sensitive };
  const complex = complexRouteReason(body);
  if (complex) return { fast: false, reason: complex };
  if (c.level === 1) return { fast: true, reason: 'charla o pregunta directa' };
  if (c.level === 2 && body.length <= 400) {
    return { fast: true, reason: voz ? 'turno de voz' : 'acción simple corta' };
  }
  if (c.reasons[0] === SIN_SENALES && body.length <= 280 && EASY_REQUEST.test(body)) {
    return { fast: true, reason: 'petición fácil corta' };
  }
  if (voz && c.reasons[0] === SIN_SENALES) {
    return { fast: true, reason: 'turno de voz' };
  }
  return { fast: false, reason: `nivel ${c.level}: va al principal` };
}
