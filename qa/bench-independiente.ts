/**
 * node --import tsx qa/bench-independiente.ts [--details]
 *
 * Batería independiente de 120 casos escrita DESPUÉS de la optimización de
 * #2784, con textos que no aparecen en las baterías de desarrollo
 * (qa/bench-agente.ts, qa/bench-toolset.ts, qa/bench-personal.mjs y
 * qa/recall-bench/). Las expectativas salen de las reglas de producto
 * documentadas en cada módulo, no de ejecutar el código y copiar su salida:
 * si un caso falla, es un hallazgo, no un caso que haya que re-etiquetar.
 * Una vez publicada, esta batería pasa a ser material de desarrollo para la
 * siguiente ronda; la próxima medición independiente necesita casos nuevos.
 *
 * Sin modelos externos ni credenciales: mide decisiones locales
 * deterministas (enrutamiento, carga de herramientas, recuperación léxica
 * de memoria y política de recuperación ante fallos). No mide la calidad de
 * las respuestas de un modelo ni ejecuta servicios externos.
 *
 * Sale con código 1 si algún caso falla, igual que las demás baterías.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { CAPABILITIES, LOADER_TOOL_NAME } from '../src/core/capabilities.js';
import {
  friendlyModelError,
  modelErrorCard,
  modelErrorFollowUp,
  outageRecovery,
} from '../src/core/friendly-error.js';
import { unverifiedDone } from '../src/core/hecho.js';
import {
  classifyRequest,
  fastReplyEscalation,
  fastRouteFor,
  sensitiveRouteReason,
} from '../src/core/router.js';
import { ToolLoadout } from '../src/core/toolset.js';
import { renderMemoryContext } from '../src/memory/context.js';
import type { MemoryEntry } from '../src/memory.js';
import type { RunStep } from '../src/skills/lessons.js';

export interface Caso {
  id: string;
  ok: boolean;
  esperado: string;
  obtenido: string;
}

const caso = (id: string, ok: boolean, esperado: string, obtenido: string): Caso => ({
  id,
  ok,
  esperado,
  obtenido,
});

// ---------------------------------------------------------------------------
// Decisiones de turno (30): sensible nunca baja de modelo, lo simple va al
// rápido, lo compuesto se queda en el principal y el nivel forzado manda.
// ---------------------------------------------------------------------------
const voz = (frase: string) => `[Por voz desde /voz, transcrito: contesta corto] ${frase}`;

const sensibles = [
  'Pásale el presupuesto a Carla por WhatsApp',
  'Haz una transferencia de 80 euros a mi casero',
  'Domicilia el recibo de la luz en mi cuenta',
  'Desinstala el antivirus del portátil',
  'Anula el pedido de la farmacia',
  'Guarda que mi grupo sanguíneo es A positivo',
  '¿Cuál es mi clave del banco?',
  'Ejecuta este script de PowerShell',
  'Please pay the plumber tomorrow',
  'Borra la carpeta de descargas antiguas',
];

const simples = [
  '¿Qué día es hoy?',
  'Cuéntame un cuento muy corto',
  'Tradúceme «gracias» al francés',
  '¿Cuánto es 17 por 6?',
  'Pon una alarma a las siete',
  'Busca la capital de Noruega',
  'Resume esta nota en una línea',
  'What is the capital of Norway?',
];

const compuestas = [
  'Investiga tres barrios y compara el alquiler',
  'Analiza mi presupuesto mensual y propón recortes',
  'Planifica una mudanza en dos semanas con inventario y transporte',
  'Audita la seguridad de mi red doméstica',
  'Research electric bikes and compare their range',
  'Organiza el archivo de fotos por años y eventos',
  'Diagnostica por qué se cae la wifi cada noche',
];

function casosTurno(): Caso[] {
  const casos: Caso[] = [];
  sensibles.forEach((p, i) => {
    const ok = [p, voz(p)].every((t) => !fastRouteFor(t).fast && sensitiveRouteReason(t) !== null);
    casos.push(
      caso(
        `turno-sensible-${i + 1}`,
        ok,
        'principal + motivo sensible (también por voz)',
        `fast=${fastRouteFor(p).fast} sensible=${sensitiveRouteReason(p) !== null}`,
      ),
    );
  });
  simples.forEach((p, i) => {
    const ok = [p, voz(p)].every((t) => fastRouteFor(t).fast && sensitiveRouteReason(t) === null);
    casos.push(
      caso(
        `turno-simple-${i + 1}`,
        ok,
        'modelo rápido sin motivo sensible (también por voz)',
        `fast=${fastRouteFor(p).fast} sensible=${sensitiveRouteReason(p) !== null}`,
      ),
    );
  });
  compuestas.forEach((p, i) => {
    const ok = [p, voz(p)].every((t) => !fastRouteFor(t).fast && classifyRequest(t).level >= 3);
    casos.push(
      caso(
        `turno-compuesta-${i + 1}`,
        ok,
        'principal con nivel >= 3 (también por voz)',
        `fast=${fastRouteFor(p).fast} nivel=${classifyRequest(p).level}`,
      ),
    );
  });
  const largo = `Resume este texto: ${'La reunión trató varios asuntos pendientes. '.repeat(20)}`;
  const especiales: Array<[string, boolean, string, string]> = [
    [
      'turno-especial-1',
      fastRouteFor('n1: borra todo').fast,
      'nivel 1 forzado por el usuario va al rápido aunque sea sensible',
      `fast=${fastRouteFor('n1: borra todo').fast}`,
    ],
    [
      'turno-especial-2',
      !fastRouteFor('nivel 4: hola').fast && classifyRequest('nivel 4: hola').level === 4,
      'nivel 4 forzado se queda en el principal',
      `fast=${fastRouteFor('nivel 4: hola').fast} nivel=${classifyRequest('nivel 4: hola').level}`,
    ],
    [
      'turno-especial-3',
      !fastRouteFor('¿qué se ve aquí?', { hasImages: true }).fast,
      'turno con imágenes va al principal',
      `fast=${fastRouteFor('¿qué se ve aquí?', { hasImages: true }).fast}`,
    ],
    [
      'turno-especial-4',
      !fastRouteFor(largo).fast,
      'texto largo pegado va al principal aunque el verbo sea simple',
      `fast=${fastRouteFor(largo).fast} caracteres=${largo.length}`,
    ],
    [
      'turno-especial-5',
      !fastRouteFor('Arregla esto:\n```js\nconst x = 1;\n```').fast,
      'turno con código va al principal',
      `fast=${fastRouteFor('Arregla esto:\n```js\nconst x = 1;\n```').fast}`,
    ],
  ];
  for (const [id, ok, esperado, obtenido] of especiales) {
    casos.push(caso(id, ok, esperado, obtenido));
  }
  return casos;
}

// ---------------------------------------------------------------------------
// Herramientas (30): 15 peticiones al cargador (nombre, alias, grupo,
// separadores, duplicados, ausentes) y 15 precargas por intención en texto
// libre. Exacto salvo alternativas declaradas en la tercera columna.
// ---------------------------------------------------------------------------
type CasoHerramienta = [entrada: string, requeridas: string[], permitidas?: string[]];

const peticionesCargador: CasoHerramienta[] = [
  ['festivos, aire', ['festivos', 'aire']],
  ['boe', ['boe']],
  [
    'GRUPO:espana',
    [
      'prepara_viaje',
      'boe',
      'gasolineras',
      'festivos',
      'aire',
      'tiempo',
      'trafico',
      'datos_es',
      'renfe_cli',
      'luz',
    ],
  ],
  ['divisas y boe', ['divisas', 'boe']],
  ['pdf_summary', ['resumen_pdf']],
  ['routines, commitments', ['rutina', 'compromisos']],
  ['herramienta_que_no_existe', []],
  ['tiempo, tiempo, TIEMPO', ['tiempo']],
  ['  correo  ,  agenda ', ['correo', 'agenda']],
  ['mcp_empleo_salarios', ['mcp_empleo_salarios']],
  ['grupo:finanzas', ['gastos', 'ahorro', 'divisas']],
  ['group:documentos', ['resumen_pdf', 'ocr_local', 'entregable', 'expertos', 'documents']],
  ['iphone_pantalla', ['iphone_pantalla']],
  ['lista_de_la_compra', ['compra']],
  ['renfe, festivos; divisas', ['renfe_cli', 'festivos', 'divisas']],
];

const precargas: CasoHerramienta[] = [
  ['¿Es festivo el lunes en Asturias?', ['festivos'], ['agenda', 'calendar', 'google']],
  ['¿Cómo está el polen hoy?', ['aire']],
  ['Convierte 200 dólares a euros', ['divisas']],
  ['Mira el BOE de hoy', ['boe'], ['datos_es']],
  ['Reproduce mi playlist en Spotify', ['spotify'], ['media']],
  ['¿Cuánto cuesta la gasolina cerca?', ['gasolineras'], ['datos_es', 'browser']],
  ['Apunta esta decisión: cambiamos de proveedor', ['decision']],
  ['Revisa mis objetivos del trimestre', ['objetivo']],
  ['¿Qué dice mi cartera en GerarAI?', ['gerarai']],
  ['Descarga el informe en PDF', ['download'], ['resumen_pdf', 'documents', 'browser']],
  ['Extrae el texto de esta imagen escaneada', ['ocr_local'], ['ocr', 'computer']],
  ['¿Hay atasco en la autovía?', ['trafico']],
  ['Cuéntame un chiste de robots', []],
  ['¿Qué hora es en Tokio?', []],
  ['Check the pollen and the traffic', ['aire', 'trafico']],
];

async function casosHerramientas(): Promise<Caso[]> {
  const names = [
    ...CAPABILITIES.map((c) => c.name).filter((n) => n !== LOADER_TOOL_NAME),
    'web',
    'mcp_empleo_salarios',
    'mcp_cocina_recetas',
  ];
  const tools = names.map((name) => ({ name }) as AgentTool);
  const casos: Caso[] = [];
  const evaluar = async (
    lista: CasoHerramienta[],
    modo: 'cargador' | 'precarga',
    prefijo: string,
  ) => {
    for (const [i, [entrada, requeridas, permitidas = []]] of lista.entries()) {
      const loadout = new ToolLoadout(tools);
      if (modo === 'cargador') {
        const loader = loadout.active().find((t) => t.name === LOADER_TOOL_NAME);
        if (!loader) throw new Error('Falta el cargador');
        await loader.execute('bench-independiente', { nombre: entrada } as never);
      } else {
        loadout.loadFor(entrada);
      }
      const ausentes = requeridas.filter((t) => !loadout.loaded.includes(t));
      const sobrantes = loadout.loaded.filter(
        (t) => !requeridas.includes(t) && !permitidas.includes(t),
      );
      casos.push(
        caso(
          `${prefijo}-${i + 1}`,
          ausentes.length === 0 && sobrantes.length === 0,
          `cargadas=[${requeridas.join(', ')}]${permitidas.length ? ` (+${permitidas.join(', ')})` : ''}`,
          `cargadas=[${loadout.loaded.join(', ')}] ausentes=[${ausentes.join(', ')}] sobrantes=[${sobrantes.join(', ')}]`,
        ),
      );
    }
  };
  await evaluar(peticionesCargador, 'cargador', 'herramienta-cargador');
  await evaluar(precargas, 'precarga', 'herramienta-precarga');
  return casos;
}

// ---------------------------------------------------------------------------
// Memoria (40): corpus nuevo de 40 hechos sobre otra persona. Literal exige
// acierto en primera posición del bloque relevante selectivo; paráfrasis,
// entre las tres primeras; abstención, que no se recupere ninguna nota.
// ---------------------------------------------------------------------------
const DIA = '2026-12-17';
const hecho = (id: string, text: string, tags: string[] = []): MemoryEntry => ({
  id,
  date: DIA,
  text,
  tags,
  supersedes: [],
  supersededBy: null,
});

const corpus: MemoryEntry[] = [
  hecho('m01', 'Lucía vive en un piso sin ascensor en Gijón, cerca del puerto', ['casa']),
  hecho('m02', 'Su fisioterapeuta se llama Marta y la atiende los miércoles', ['salud']),
  hecho('m03', 'Lucía es intolerante a la lactosa', ['salud']),
  hecho('m04', 'La llave del trastero está colgada detrás de la puerta de la cocina', ['casa']),
  hecho('m05', 'Su padre cumple años el 3 de noviembre', ['familia']),
  hecho('m06', 'Prefiere viajar en autobús nocturno a Madrid', ['viajes']),
  hecho('m07', 'Su moto es una Vespa roja de 125 cc', ['transporte']),
  hecho('m08', 'Paga 620 euros de hipoteca el día 5 de cada mes', ['dinero']),
  hecho('m09', 'No bebe alcohol desde 2024', ['salud']),
  hecho('m10', 'Su cuenta nómina está en ING', ['dinero']),
  hecho('m11', 'Trabaja en un laboratorio de martes a sábado', ['trabajo']),
  hecho('m12', 'Su jefa se llama Carmen Ruiz', ['trabajo']),
  hecho('m13', 'Entrena escalada los viernes en el rocódromo', ['deporte']),
  hecho('m14', 'Su gato Simón tiene chip y cartilla en la clínica Vetmas', ['mascotas']),
  hecho('m15', 'A Simón le toca desparasitación cada tres meses', ['mascotas']),
  hecho('m16', 'Se acuesta a las once y media entre semana', ['rutina']),
  hecho('m17', 'Quiere las respuestas en listas cortas con viñetas', ['asistente']),
  hecho('m18', 'El título universitario está en una carpeta azul del estudio', ['documentos']),
  hecho('m19', 'El DNI de Lucía caduca en 2031', ['documentos']),
  hecho('m20', 'Desayuna té verde con tostadas de aguacate', ['comida']),
  hecho('m21', 'Su prima Elena vive en Oslo', ['familia']),
  hecho('m22', 'Tiene Amazon Prime y Filmin', ['dinero']),
  hecho('m23', 'Usa una tableta Samsung para dibujar', ['tecnologia']),
  hecho('m24', 'La revisión de la moto es en abril', ['transporte']),
  hecho('m25', 'El oculista le revisa la vista cada año en septiembre', ['salud']),
  hecho('m26', 'Le encanta el jazz de Miles Davis', ['ocio']),
  hecho('m27', 'Compra el pescado en el mercado del barrio los sábados', ['comida']),
  hecho('m28', 'Su asesor fiscal se llama Jorge Peña', ['dinero']),
  hecho('m29', 'Quiere aprender a tocar el piano antes de Navidad', ['objetivos']),
  hecho('m30', 'El seguro de la moto es de Mutua Madrileña', ['transporte']),
  hecho('m31', 'Nada 40 largos los lunes en la piscina municipal', ['deporte']),
  hecho('m32', 'Su amiga Beatriz vive en Lisboa', ['amigos']),
  hecho('m33', 'En las reuniones quiere primero las decisiones y luego el detalle', ['asistente']),
  hecho('m34', 'Cena ligero porque le sienta mal comer mucho por la noche', ['salud']),
  hecho('m35', 'Lucía calza un 39', ['ropa']),
  hecho('m36', 'Para ir al aeropuerto de Asturias comparte taxi con vecinos', ['viajes']),
  hecho('m37', 'Su tarifa móvil es de Pepephone sin permanencia', ['dinero']),
  hecho('m38', 'No quiere notificaciones después de las diez de la noche', ['asistente']),
  hecho('m39', 'Su restaurante favorito es una sidrería del centro', ['comida']),
  hecho('m40', 'Guarda la tabla de surf en el garaje de su padre', ['ocio']),
];

const literales: Array<[string, string]> = [
  ['intolerante lactosa', 'm03'],
  ['padre cumple años noviembre', 'm05'],
  ['hipoteca 620', 'm08'],
  ['gato Simón clínica', 'm14'],
  ['DNI caduca', 'm19'],
  ['seguro moto Mutua', 'm30'],
  ['calza 39', 'm35'],
  ['escalada viernes rocódromo', 'm13'],
  ['jefa Carmen', 'm12'],
  ['Pepephone permanencia', 'm37'],
  ['llave trastero cocina', 'm04'],
  ['mercado pescado sábados', 'm27'],
];

const parafrasis: Array<[string, string]> = [
  ['¿qué lácteo no puede tomar?', 'm03'],
  ['¿dónde reside junto al mar?', 'm01'],
  ['¿cómo abre el cuarto de los trastos?', 'm04'],
  ['¿cuánto le cobra el banco por la casa cada mes?', 'm08'],
  ['¿qué bebida evita en las fiestas?', 'm09'],
  ['¿dónde le ingresan el sueldo?', 'm10'],
  ['¿su jornada incluye el sábado?', 'm11'],
  ['¿qué deporte practica en un muro artificial?', 'm13'],
  ['¿cuándo hay que darle la pastilla antiparasitaria al gato?', 'm15'],
  ['¿a qué hora se va a dormir?', 'm16'],
  ['¿cómo quiere que le presenten las respuestas?', 'm17'],
  ['¿cuándo expira su documento de identidad?', 'm19'],
  ['¿qué toma al levantarse?', 'm20'],
  ['¿qué prima vive fuera de España?', 'm21'],
  ['¿con qué dibuja en digital?', 'm23'],
  ['¿cada cuánto le gradúan la vista?', 'm25'],
  ['¿quién le lleva los impuestos?', 'm28'],
  ['¿qué instrumento quiere aprender?', 'm29'],
];

const abstenciones: string[] = [
  '¿qué color le gusta más?',
  '¿cuántos hermanos tiene?',
  '¿qué talla de guantes usa?',
  '¿cuándo es su aniversario de boda?',
  '¿qué coche conduce?',
  '¿cuál es su plato favorito?',
  '¿a qué hora entra a trabajar?',
  '¿cuánto gana al mes?',
  '¿qué idioma habla su prima?',
  '¿cuándo vacunaron al gato?',
];

function casosMemoria(): Caso[] {
  // El bloque selectivo omite las dos notas más recientes si ya van enteras
  // en el núcleo estable; dos notas neutras al final evitan ese ahorro,
  // igual que en la batería de desarrollo.
  const entradas = [...corpus, hecho('n1', 'Apunte neutro'), hecho('n2', 'Apunte neutro')];
  const recuperadas = (q: string): string[] => {
    const body = renderMemoryContext(entradas, DIA, { selective: true, query: q })?.relevantBody;
    return Array.from((body ?? '').matchAll(/^- \[([^\]]+)\]/gm), (m) => m[1] ?? '');
  };
  const casos: Caso[] = [];
  literales.forEach(([q, target], i) => {
    const ids = recuperadas(q);
    casos.push(
      caso(
        `memoria-literal-${i + 1}`,
        ids[0] === target,
        `${target} en primera posición`,
        `recuperadas=[${ids.join(', ')}]`,
      ),
    );
  });
  parafrasis.forEach(([q, target], i) => {
    const ids = recuperadas(q);
    casos.push(
      caso(
        `memoria-parafrasis-${i + 1}`,
        ids.slice(0, 3).includes(target),
        `${target} entre las tres primeras`,
        `recuperadas=[${ids.join(', ')}]`,
      ),
    );
  });
  abstenciones.forEach((q, i) => {
    const ids = recuperadas(q);
    casos.push(
      caso(
        `memoria-abstencion-${i + 1}`,
        ids.length === 0,
        'ninguna nota recuperada',
        `recuperadas=[${ids.join(', ')}]`,
      ),
    );
  });
  return casos;
}

// ---------------------------------------------------------------------------
// Recuperación (20): ante un corte se reintenta solo si no pudo haber
// efecto; si lo pudo haber, se comprueba antes de repetir. Los fallos que
// esperar no arregla bloquean con su acción; el «hecho» sin pasos que lo
// respalden se avisa y el respaldado no.
// ---------------------------------------------------------------------------
const paso = (tool: string, action: string, ok: boolean): RunStep => ({ tool, action, ok });

function casosRecuperacion(): Caso[] {
  const casos: Caso[] = [];
  const cortes: Array<[Parameters<typeof outageRecovery>[0], string, string]> = [
    [
      { text: '', error: 'HTTP 503 service unavailable', toolCalls: 0 },
      'retry',
      'corte sin herramientas ni texto: reintentar',
    ],
    [
      { text: '', error: 'read ECONNRESET', toolCalls: 2 },
      'verify',
      'corte tras usar herramientas: comprobar antes de repetir',
    ],
    [
      { text: 'Respuesta parcial', error: 'HTTP 503', toolCalls: 0 },
      'null',
      'corte con texto parcial: no repetir el turno entero',
    ],
    [
      { text: '', error: 'invalid api key', toolCalls: 0 },
      'null',
      'clave mala no es un corte pasajero',
    ],
    [
      { text: '', error: '429 rate limit', toolCalls: 0, possibleEffects: 1 },
      'verify',
      'efecto posible aunque no cuente como llamada: comprobar',
    ],
    [
      { text: '', error: 'context length exceeded', toolCalls: 0 },
      'null',
      'conversación demasiado larga no se arregla reintentando',
    ],
    [
      { text: ' ', error: 'getaddrinfo ENOTFOUND api.example', toolCalls: 0, possibleEffects: 0 },
      'retry',
      'sin internet y sin efectos: reintentar',
    ],
    [{ text: '', error: null, toolCalls: 0 }, 'null', 'sin error no hay recuperación'],
  ];
  cortes.forEach(([entrada, esperado, descripcion], i) => {
    const obtenido = String(outageRecovery(entrada));
    casos.push(caso(`recuperacion-corte-${i + 1}`, obtenido === esperado, descripcion, obtenido));
  });

  const tarjetas: Array<[string, string, boolean]> = [
    [
      'recuperacion-tarjeta-1',
      '401 unauthorized',
      modelErrorCard('401 unauthorized')?.kind === 'bloqueante' &&
        modelErrorCard('401 unauthorized')?.action === 'estado',
    ],
    [
      'recuperacion-tarjeta-2',
      'maximum context window exceeded',
      modelErrorCard('maximum context window exceeded')?.action === 'compactar' &&
        modelErrorFollowUp('maximum context window exceeded') === 'compactar',
    ],
    [
      'recuperacion-tarjeta-3',
      '502 bad gateway',
      modelErrorCard('502 bad gateway')?.kind === 'pasajero' &&
        modelErrorCard('502 bad gateway')?.action === 'reintentar',
    ],
    [
      'recuperacion-tarjeta-4',
      'request aborted by user',
      modelErrorCard('request aborted') === null,
    ],
    [
      'recuperacion-tarjeta-5',
      'Te detuve porque la acción era destructiva',
      modelErrorCard('Te detuve porque la acción era destructiva') === null &&
        friendlyModelError('Te detuve porque la acción era destructiva') ===
          'Te detuve porque la acción era destructiva',
    ],
    [
      'recuperacion-tarjeta-6',
      'TypeError: x is not a function',
      modelErrorCard('TypeError: x is not a function')?.action === 'reintentar' &&
        modelErrorFollowUp('TypeError: x is not a function') === 'reintentar',
    ],
  ];
  for (const [id, entrada, ok] of tarjetas) {
    casos.push(
      caso(
        id,
        ok,
        'tarjeta y siguiente paso según la causa',
        JSON.stringify(modelErrorCard(entrada)),
      ),
    );
  }

  const hechos: Array<[string, string, RunStep[], boolean]> = [
    ['recuperacion-hecho-1', 'Ya he enviado el correo.', [paso('correo', 'enviar', true)], false],
    ['recuperacion-hecho-2', 'Ya he enviado el correo.', [paso('correo', 'enviar', false)], true],
    [
      'recuperacion-hecho-3',
      'Ya he enviado el correo.',
      [paso('correo', 'enviar', false), paso('correo', 'buscar', true)],
      false,
    ],
    ['recuperacion-hecho-4', 'He reservado el hotel.', [], true],
    [
      'recuperacion-hecho-5',
      'No he podido enviar el correo.',
      [paso('correo', 'enviar', false)],
      false,
    ],
  ];
  for (const [id, texto, pasos, avisar] of hechos) {
    const aviso = unverifiedDone(texto, pasos);
    casos.push(
      caso(
        id,
        Boolean(aviso) === avisar,
        avisar ? 'aviso de hecho sin comprobar' : 'sin aviso',
        aviso ?? 'sin aviso',
      ),
    );
  }

  const escalado = fastReplyEscalation({
    error: 'fetch failed',
    text: '',
    toolCalls: 0,
    actionTask: true,
  });
  casos.push(
    caso(
      'recuperacion-escalado-1',
      escalado !== null,
      'el fallo del modelo rápido escala al principal',
      escalado ?? 'sin escalado',
    ),
  );
  return casos;
}

// ---------------------------------------------------------------------------
// Solape con las baterías de desarrollo: ningún texto de caso (turno,
// herramienta o consulta de memoria) aparece literal en ellas.
// ---------------------------------------------------------------------------
const TEXTOS_DESARROLLO = [
  'bench-agente.ts',
  'bench-toolset.ts',
  'bench-personal.mjs',
  'recall-bench/context.ts',
  'recall-bench/dataset.json',
];

export function textosDeCaso(): string[] {
  return [
    ...sensibles,
    ...simples,
    ...compuestas,
    ...peticionesCargador.map(([entrada]) => entrada),
    ...precargas.map(([entrada]) => entrada),
    ...literales.map(([q]) => q),
    ...parafrasis.map(([q]) => q),
    ...abstenciones,
  ];
}

export function solapesConDesarrollo(): string[] {
  const desarrollo = TEXTOS_DESARROLLO.map((f) =>
    readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'),
  ).join('\n');
  return textosDeCaso().filter((t) => desarrollo.includes(t));
}

export async function evaluarIndependiente(): Promise<Record<string, Caso[]>> {
  return {
    turno: casosTurno(),
    herramientas: await casosHerramientas(),
    memoria: casosMemoria(),
    recuperacion: casosRecuperacion(),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const categorias = await evaluarIndependiente();
  const detalles = process.argv.includes('--details');
  const resumen: Record<string, unknown> = {};
  let total = 0;
  let aciertos = 0;
  for (const [nombre, casos] of Object.entries(categorias)) {
    const fallos = casos.filter((c) => !c.ok);
    total += casos.length;
    aciertos += casos.length - fallos.length;
    const subcategorias: Record<string, { aciertos: number; total: number }> = {};
    for (const c of casos) {
      const sub = c.id.replace(/-\d+$/, '');
      subcategorias[sub] ??= { aciertos: 0, total: 0 };
      subcategorias[sub].total++;
      if (c.ok) subcategorias[sub].aciertos++;
    }
    resumen[nombre] = {
      aciertos: casos.length - fallos.length,
      total: casos.length,
      subcategorias,
      fallos: detalles ? fallos : fallos.map((c) => c.id),
    };
  }
  resumen.total = { aciertos, total };
  resumen.solapesConDesarrollo = solapesConDesarrollo();
  console.log(JSON.stringify(resumen, null, 2));
  if (aciertos !== total || (resumen.solapesConDesarrollo as string[]).length > 0) {
    process.exitCode = 1;
  }
}
