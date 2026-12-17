/**
 * Lo personal, conversando en el chat del dueño (`/personal …`).
 *
 * Hasta aquí la entrevista solo se respondía por CLI (`pa personal
 * responder …`): en Telegram/panel la persona veía aplicada su
 * entrevista pero no podía hacerla ni corregirla hablando. Esta
 * superficie reutiliza `personalCommand` tal cual (misma puerta de
 * feedback, misma revocación que borra, mismas evals) y solo añade la
 * traducción de lenguaje natural a esos subcomandos:
 *
 * - `/personal` (o `/personal entrevista`) enseña la siguiente pregunta
 *   y deja el chat esperando respuesta: el siguiente mensaje en texto
 *   normal ES la respuesta (`respuestaPersonalArgs`, vía
 *   daemon/pregunta-pendiente.ts), «saltar» salta y «saltar todo» cierra.
 * - Terminada la entrevista, «identidad sí» / «estilo no» decide el
 *   consentimiento de esa categoría; un «sí» a secas decide la primera
 *   pendiente. Sin consentimiento nada se aplica, igual que por CLI.
 * - «útil» / «no útil <corrección> aprende esto» registra feedback de
 *   la última acción valorada en chat, con la misma puerta de
 *   aprendizaje (consentimiento + confirmación + regla segura).
 * - Texto libre con la entrevista en curso se entiende como respuesta;
 *   sin entrevista en curso no se guarda nada y se enseña la ayuda.
 *
 * Solo lo monta el chat privado del dueño (cli.ts); aquí no hay red ni
 * datos de terceros y todo sigue en el `personal.json` local.
 */
import { type PersonalDeps, personalCommand } from './comando.js';
import { consentimientosPendientes, siguientePregunta } from './entrevista.js';
import { AlmacenPersonal, CATEGORIAS } from './estado.js';

export interface ResultadoPersonalChat {
  texto: string;
  /** true si el siguiente mensaje en texto normal debe leerse como respuesta. */
  esperaRespuesta: boolean;
}

const norm = (t: string): string =>
  t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

const esSiNo = (t: string): boolean | null => {
  const n = norm(t).replace(/[.!]$/, '');
  if (['si', 'yes', 'vale', 'ok'].includes(n)) return true;
  if (n === 'no') return false;
  return null;
};

/**
 * Convierte la respuesta en texto normal (pregunta pendiente del chat)
 * en los argumentos de `/personal`. «saltar» nunca se guarda como
 * respuesta: salta. El resto es la respuesta a la pregunta en curso, o
 * la decisión de consentimiento si la entrevista ya terminó.
 */
export function respuestaPersonalArgs(texto: string): string | null {
  const t = texto.trim();
  if (!t) return null;
  const n = norm(t).replace(/[.!]$/, '');
  if (n === 'saltar' || n === 'salta' || n === 'paso') return 'saltar';
  if (n === 'saltar todo' || n === 'salta todo' || n === 'saltar toda la entrevista') {
    return 'saltar-todo';
  }
  const consentimiento = new RegExp(`^(${CATEGORIAS.join('|')}) (si|no)$`).exec(n);
  if (consentimiento) return `consentir ${consentimiento[1]} ${consentimiento[2]}`;
  // La entrevista decide si el sí/no es una respuesta o un consentimiento.
  if (esSiNo(t) !== null) return t;
  return `responder ${t}`;
}

const AYUDA_CHAT = [
  'Lo personal, hablando:',
  '/personal — entrevista breve (se responde en texto normal, «saltar» salta)',
  '/personal consentir <categoría> sí|no · revocar <categoría>',
  '/personal útil · no útil <corrección> aprende esto',
  '/personal estado · evals · borrar --confirmar',
].join('\n');

function ejecutar(
  rest: string[],
  stateDir: string,
  deps: PersonalDeps,
): { texto: string; codigo: number } {
  const lineas: string[] = [];
  const codigo = personalCommand(rest, stateDir, {
    ...deps,
    print: (linea) => lineas.push(linea),
  });
  return { texto: lineas.join('\n'), codigo };
}

/** ¿Queda entrevista o consentimiento por decidir hablando? */
function esperaRespuesta(stateDir: string): boolean {
  const estado = new AlmacenPersonal(stateDir).cargar();
  return siguientePregunta(estado) !== null || consentimientosPendientes(estado).length > 0;
}

export function comandoPersonalChat(
  args: string,
  stateDir: string,
  deps: PersonalDeps & { ahora?: string } = {},
): ResultadoPersonalChat {
  const texto = args.trim();
  const palabras = texto.split(/\s+/).filter(Boolean);
  const sub = norm(palabras[0] ?? '');
  const resto = palabras.slice(1).join(' ');

  // Solo se confirma la última corrección del chat y durante diez minutos.
  // Reutilizar su id mantiene un único voto y vuelve a comprobar los permisos.
  if (/^aprende esto[.!]?$/i.test(texto)) {
    const previa = new AlmacenPersonal(stateDir).cargar().feedback.at(-1);
    const edad =
      Date.parse(deps.ahora ?? new Date().toISOString()) -
      Date.parse(previa?.accionId.slice(5) ?? '');
    if (
      previa?.accionId.startsWith('chat-') &&
      previa.veredicto === 'no-util' &&
      previa.motivoPuerta === 'sin-confirmar' &&
      previa.correccion &&
      edad >= 0 &&
      edad <= 600_000
    ) {
      const { texto: salida } = ejecutar(
        ['feedback', previa.accionId, previa.veredicto, previa.correccion, '--confirmada'],
        stateDir,
        deps,
      );
      return { texto: salida, esperaRespuesta: false };
    }
    return {
      texto:
        'No hay una corrección reciente pendiente. Escribe «/personal no útil <corrección> aprende esto».',
      esperaRespuesta: false,
    };
  }

  // Feedback hablando: «útil», «no útil <corrección> [aprende esto]» y
  // también el botón/reacción tal cual vuelve de mensajería («👍 Útil»,
  // «👎», «👎 No útil <corrección>»): pulsar no puede exigir reescribir.
  const emoji = palabras[0] ?? '';
  const trasEmoji =
    norm(palabras[1] ?? '') === 'no' && norm(palabras[2] ?? '') === 'util'
      ? palabras.slice(3).join(' ')
      : norm(palabras[1] ?? '') === 'util'
        ? palabras.slice(2).join(' ')
        : resto;
  const veredicto =
    sub === 'util' || emoji === '👍'
      ? 'util'
      : (sub === 'no' && norm(palabras[1] ?? '') === 'util') || emoji === '👎'
        ? 'no-util'
        : null;
  if (veredicto) {
    let correccion =
      emoji === '👍' || emoji === '👎'
        ? trasEmoji
        : veredicto === 'util'
          ? resto
          : palabras.slice(2).join(' ');
    const confirmacion = /(?:^|\s)aprende esto[.!]?$/i;
    const confirmada =
      confirmacion.test(correccion) &&
      !/\b(?:no|nunca|jamás|jamas)[\s,.:;!]+aprende esto[.!]?$/i.test(correccion);
    if (confirmada) correccion = correccion.replace(confirmacion, '').trim();
    const ultimo = confirmada ? new AlmacenPersonal(stateDir).cargar().feedback.at(-1) : undefined;
    const accionId =
      ultimo?.accionId.startsWith('chat-') &&
      ultimo.motivoPuerta === 'sin-confirmar' &&
      ultimo.veredicto === veredicto &&
      ultimo.correccion === correccion
        ? ultimo.accionId
        : `chat-${deps.ahora ?? new Date().toISOString()}`;
    const { texto: salida } = ejecutar(
      [
        'feedback',
        accionId,
        veredicto,
        ...(correccion ? [correccion] : []),
        ...(confirmada ? ['--confirmada'] : []),
      ],
      stateDir,
      deps,
    );
    const pendiente = !confirmada && veredicto === 'no-util' && salida.includes('aprende esto');
    return {
      texto: pendiente
        ? `${salida}\nTambién puedes escribir «/personal aprende esto» en los próximos 10 minutos.`
        : salida,
      esperaRespuesta: false,
    };
  }

  const conocidos = [
    'entrevista',
    'responder',
    'saltar',
    'saltar-todo',
    'consentir',
    'revocar',
    'feedback',
    'evals',
    'estado',
    'borrar',
  ];
  if (!texto || sub === 'entrevista') {
    const { texto: salida } = ejecutar(['entrevista'], stateDir, deps);
    return { texto: salida, esperaRespuesta: esperaRespuesta(stateDir) };
  }
  if (conocidos.includes(sub)) {
    const { texto: salida, codigo } = ejecutar([sub, ...palabras.slice(1)], stateDir, deps);
    const conversacional = ['responder', 'saltar', 'saltar-todo', 'consentir'].includes(sub);
    return {
      texto: codigo === 2 ? AYUDA_CHAT : salida,
      esperaRespuesta: conversacional && esperaRespuesta(stateDir),
    };
  }

  // «identidad sí» / un «sí» a secas con consentimientos pendientes.
  const estado = new AlmacenPersonal(stateDir).cargar();
  const pendientes = consentimientosPendientes(estado);
  const categoriaDicha = CATEGORIAS.find((c) => c === sub);
  const siNo = esSiNo(categoriaDicha ? resto : texto);
  if (!siguientePregunta(estado) && pendientes.length > 0 && siNo !== null) {
    const categoria = categoriaDicha ?? pendientes[0];
    if (categoria) {
      const { texto: salida } = ejecutar(
        ['consentir', categoria, siNo ? 'si' : 'no'],
        stateDir,
        deps,
      );
      const quedan = consentimientosPendientes(new AlmacenPersonal(stateDir).cargar());
      return {
        texto: quedan.length
          ? `${salida}\n¿Y «${quedan[0]}»? Di «${quedan[0]} sí» o «${quedan[0]} no».`
          : salida,
        esperaRespuesta: quedan.length > 0,
      };
    }
  }

  // Texto libre con la entrevista en curso: es la respuesta. Sin
  // entrevista en curso no se guarda nada a escondidas.
  if (siguientePregunta(estado)) {
    const convertida = siNo === null ? respuestaPersonalArgs(texto) : null;
    const respuesta = convertida ?? `responder ${texto}`;
    const { texto: salida } = ejecutar(respuesta.split(/\s+/), stateDir, deps);
    return { texto: salida, esperaRespuesta: esperaRespuesta(stateDir) };
  }
  return { texto: AYUDA_CHAT, esperaRespuesta: false };
}

/**
 * Handler de `/personal` para el registro de comandos del daemon, con
 * las dependencias del chat inyectadas para no engordar cli.ts (su
 * presupuesto de arquitectura ya va justo): cli solo monta esta línea.
 */
export function crearRunPersonalChat<I>(deps: {
  esDueno: (inbound: I) => boolean;
  decir: (inbound: I, texto: string) => Promise<void>;
  preguntar: (inbound: I) => void;
  stateDir: string;
}): (inbound: I, args: string) => Promise<void> {
  return async (inbound, args) => {
    if (!deps.esDueno(inbound)) {
      await deps.decir(inbound, 'Lo personal solo está disponible en el chat privado del dueño.');
      return;
    }
    const r = comandoPersonalChat(args, deps.stateDir);
    if (r.esperaRespuesta) deps.preguntar(inbound);
    await deps.decir(inbound, r.texto);
  };
}
