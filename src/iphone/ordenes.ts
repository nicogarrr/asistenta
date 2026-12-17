/**
 * Órdenes de Asistenta al iPhone por correo (Nico, 7 nov: «Quiero hacerlo yo… con Asistenta»).
 *
 * El PC no puede lanzar un atajo en el iPhone. Lo que sí puede es mandar un correo, y desde
 * iOS 17 una automatización de Atajos «Al recibir un correo de…» se ejecuta sola. Así:
 *
 * 1. Asistenta manda un correo con el asunto `ASIS-<clave> <acción> #<id>` y, en el cuerpo,
 *    una línea JSON con la orden (`{"id":7,"accion":"whatsapp","para":"Mamá","texto":"…"}`).
 * 2. En el iPhone, la automatización (remitente = el correo de Asistenta, asunto contiene
 *    `ASIS-<clave>`) ejecuta el atajo «Orden de Asistenta», que lee el JSON y hace la acción
 *    con las acciones normales de Atajos.
 * 3. El atajo contesta en `POST /api/atajo/resultado` (`{id, ok, detalle}`) y Asistenta lo
 *    dice en Telegram. Si en 5 minutos no ha contestado, Asistenta también lo dice.
 *
 * Respaldo por polling: si el correo tarda o no llega, una automatización periódica del
 * iPhone puede recoger las órdenes pendientes en `GET /api/atajo/ordenes` (mismo token del
 * panel). Recoger marca la orden como recogida y NO se vuelve a entregar por polling
 * (entrega como mucho una vez por esa vía: un WhatsApp duplicado es peor que uno que
 * haya que reintentar). La clave de idempotencia entre las dos vías es el `id`: el atajo
 * apunta los ids ya ejecutados en un fichero y, si un id se repite (llegó por correo y
 * por polling), no lo ejecuta otra vez, solo confirma el resultado.
 *
 * La clave es aleatoria y vive en el estado: sin ella, otro correo no dispara el atajo.
 * Mandar un mensaje o llamar a alguien sale del PC y no se puede deshacer: la Gate
 * pregunta cada vez (src/permissions.ts, `iphone_orden`), sin permiso reutilizable.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { setAsideCorrupt, writeFileReplacing } from '../fs-tmp.js';
import { sliceSafe } from '../text.js';

export const ORDEN_ACCIONES = [
  'abrir_app',
  'abrir_url',
  'whatsapp',
  'imessage',
  'llamada',
  'recordatorio',
  'evento',
  'musica',
  'alarma',
  'temporizador',
  'nota',
  'linterna',
  'foco',
  'brillo',
  'portapapeles',
  'ping',
] as const;
export type OrdenAccion = (typeof ORDEN_ACCIONES)[number];

export interface OrdenParams {
  app?: string;
  url?: string;
  para?: string;
  texto?: string;
  titulo?: string;
  cuando?: string;
  fin?: string;
  busqueda?: string;
  /** temporizador: minutos (admite decimales con coma o punto, p. ej. «1,5»). */
  minutos?: string;
  /** linterna/foco: encender | apagar | alternar (foco: encender | apagar). */
  modo?: string;
  /** brillo: porcentaje 0–100. */
  nivel?: string;
}

export interface Orden extends OrdenParams {
  id: number;
  accion: OrdenAccion;
}

/** Lo que cada acción necesita, en el orden en que el atajo lo lee. */
const REQUIERE: Record<OrdenAccion, ReadonlyArray<keyof OrdenParams>> = {
  abrir_app: ['app'],
  abrir_url: ['url'],
  whatsapp: ['para', 'texto'],
  imessage: ['para', 'texto'],
  llamada: ['para'],
  recordatorio: ['texto'],
  evento: ['titulo', 'cuando'],
  musica: ['busqueda'],
  alarma: ['cuando'],
  temporizador: ['minutos'],
  nota: ['texto'],
  linterna: ['modo'],
  foco: ['modo'],
  brillo: ['nivel'],
  portapapeles: ['texto'],
  ping: [],
};

/** Campos que viajan por acción: lo demás se descarta antes de salir del PC. */
const CAMPOS_POR_ACCION: Record<OrdenAccion, ReadonlyArray<keyof OrdenParams>> = {
  abrir_app: ['app'],
  abrir_url: ['url'],
  whatsapp: ['para', 'texto'],
  imessage: ['para', 'texto'],
  llamada: ['para'],
  recordatorio: ['texto', 'cuando'],
  evento: ['titulo', 'cuando', 'fin'],
  musica: ['busqueda'],
  alarma: ['cuando', 'titulo'],
  temporizador: ['minutos'],
  nota: ['texto', 'titulo'],
  linterna: ['modo'],
  foco: ['modo'],
  brillo: ['nivel'],
  portapapeles: ['texto'],
  ping: [],
};

const CAMPOS: ReadonlyArray<keyof OrdenParams> = [
  'app',
  'url',
  'para',
  'texto',
  'titulo',
  'cuando',
  'fin',
  'busqueda',
  'minutos',
  'modo',
  'nivel',
];

/** Modos válidos por acción con `modo`; el resto de acciones no lleva modo. */
const MODOS: Partial<Record<OrdenAccion, readonly string[]>> = {
  linterna: ['encender', 'apagar', 'alternar'],
  foco: ['encender', 'apagar'],
};

/** Tope por campo: un atajo y un asunto de correo no son sitio para un documento. */
export const ORDEN_MAX_CAMPO = 1000;

export function esAccion(x: unknown): x is OrdenAccion {
  return typeof x === 'string' && (ORDEN_ACCIONES as readonly string[]).includes(x);
}

/** Valida y limpia los parámetros; `error` en castellano si falta algo. */
export function validarOrden(
  accion: OrdenAccion,
  raw: Record<string, unknown>,
): { params: OrdenParams } | { error: string } {
  const params: OrdenParams = {};
  for (const campo of CAMPOS_POR_ACCION[accion]) {
    const v = raw[campo];
    // minutos/nivel pueden venir como número del modelo: se pasan a texto.
    const texto =
      typeof v === 'string'
        ? v
        : typeof v === 'number' && Number.isFinite(v) && (campo === 'minutos' || campo === 'nivel')
          ? String(v)
          : null;
    if (texto === null) continue;
    // Una orden es una línea JSON: fuera saltos raros y caracteres de control.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: se quitan a propósito
    const limpio = texto.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
    if (limpio) params[campo] = sliceSafe(limpio, ORDEN_MAX_CAMPO);
  }
  const faltan = REQUIERE[accion].filter((c) => !params[c]);
  if (faltan.length) return { error: `Para «${accion}» falta: ${faltan.join(', ')}.` };
  if (accion === 'abrir_url' && params.url) {
    let u: URL;
    try {
      u = new URL(params.url);
    } catch {
      return { error: 'Para «abrir_url» la url no es una dirección válida.' };
    }
    // Solo web: nada de esquemas que disparen otras cosas (tel:, shortcuts:, file:…).
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return { error: 'Para «abrir_url» solo abro direcciones http:// o https://.' };
    }
    params.url = u.toString();
  }
  if (accion === 'temporizador' && params.minutos) {
    const n = Number(params.minutos.replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0 || n > 24 * 60) {
      return { error: 'Para «temporizador» minutos debe ser mayor que 0 y como mucho 1440.' };
    }
    params.minutos = String(n);
  }
  if (accion === 'brillo' && params.nivel) {
    const n = Number(params.nivel.replace('%', '').trim());
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      return { error: 'Para «brillo» nivel debe ser un porcentaje entre 0 y 100.' };
    }
    params.nivel = String(Math.round(n));
  }
  const modos = MODOS[accion];
  if (modos && params.modo && !modos.includes(params.modo.toLowerCase())) {
    return { error: `Para «${accion}» modo debe ser: ${modos.join(', ')}.` };
  }
  if (modos && params.modo) params.modo = params.modo.toLowerCase();
  return { params };
}

export function asuntoOrden(clave: string, orden: Orden): string {
  return `ASIS-${clave} ${orden.accion} #${orden.id}`;
}

/** El cuerpo: una sola línea JSON, que el atajo convierte en diccionario. */
export function cuerpoOrden(orden: Orden): string {
  const out: Record<string, unknown> = { id: orden.id, accion: orden.accion };
  for (const campo of CAMPOS) if (orden[campo]) out[campo] = orden[campo];
  return JSON.stringify(out);
}

/** Frase corta de la orden para Telegram y para la aprobación. */
export function resumenOrden(o: OrdenParams & { accion: OrdenAccion }): string {
  const t = (s?: string) => (s && s.length > 60 ? `${sliceSafe(s, 59)}…` : (s ?? ''));
  switch (o.accion) {
    case 'abrir_app':
      return `abrir ${o.app}`;
    case 'abrir_url':
      return `abrir la dirección ${t(o.url)}`;
    case 'whatsapp':
      return `WhatsApp a ${o.para}: «${t(o.texto)}»`;
    case 'imessage':
      return `iMessage a ${o.para}: «${t(o.texto)}»`;
    case 'llamada':
      return `llamar a ${o.para}`;
    case 'recordatorio':
      return `recordatorio «${t(o.texto)}»${o.cuando ? ` (${o.cuando})` : ''}`;
    case 'evento':
      return `evento «${t(o.titulo)}» el ${o.cuando}`;
    case 'musica':
      return `poner «${t(o.busqueda)}»`;
    case 'alarma':
      return `alarma a las ${o.cuando}${o.titulo ? ` («${t(o.titulo)}»)` : ''}`;
    case 'temporizador':
      return `temporizador de ${o.minutos} min`;
    case 'nota':
      return `nota${o.titulo ? ` «${t(o.titulo)}»` : ''}: «${t(o.texto)}»`;
    case 'linterna':
      return o.modo === 'alternar' ? 'alternar la linterna' : `${o.modo} la linterna`;
    case 'foco':
      return `${o.modo} el foco`;
    case 'brillo':
      return `brillo al ${o.nivel} %`;
    case 'portapapeles':
      return `copiar al portapapeles: «${t(o.texto)}»`;
    case 'ping':
      return 'comprobar que el atajo contesta (ping)';
  }
}

interface Pendiente {
  id: number;
  accion: OrdenAccion;
  resumen: string;
  at: number;
  /** La orden entera, para entregarla por polling si el correo falla. */
  orden?: Orden;
  /** Cuándo la recogió el polling: recogida = no se vuelve a entregar por ahí. */
  recogidaEn?: number;
}

interface EstadoOrdenes {
  clave: string;
  siguiente: number;
  pendientes: Pendiente[];
}

/** Pendientes que se guardan como mucho (las viejas se olvidan). */
const MAX_PENDIENTES = 50;

function nuevaClave(): string {
  // 8 caracteres en minúscula y cifras: se teclea una vez en la automatización.
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...randomBytes(8)].map((b) => abc[b % abc.length]).join('');
}

/** `<estado>/iphone-ordenes.json`: la clave, el siguiente id y las órdenes sin respuesta. */
export class OrdenesStore {
  readonly #path: string;
  readonly #now: () => number;
  #estado: EstadoOrdenes | null = null;

  constructor(path: string, now: () => number = Date.now) {
    this.#path = path;
    this.#now = now;
  }

  #leer(): EstadoOrdenes {
    if (this.#estado) return this.#estado;
    let estado: EstadoOrdenes | null = null;
    if (existsSync(this.#path)) {
      try {
        const raw = JSON.parse(readFileSync(this.#path, 'utf8')) as Partial<EstadoOrdenes>;
        if (typeof raw.clave === 'string' && /^[a-z0-9]{6,32}$/.test(raw.clave)) {
          estado = {
            clave: raw.clave,
            siguiente:
              Number.isInteger(raw.siguiente) && Number(raw.siguiente) > 0
                ? Number(raw.siguiente)
                : 1,
            pendientes: Array.isArray(raw.pendientes)
              ? raw.pendientes.filter((p) => Number.isInteger(p?.id))
              : [],
          };
        }
      } catch {
        setAsideCorrupt(this.#path);
      }
    }
    this.#estado = estado ?? { clave: nuevaClave(), siguiente: 1, pendientes: [] };
    if (!estado) this.#guardar();
    return this.#estado;
  }

  #guardar(): void {
    if (this.#estado)
      writeFileReplacing(this.#path, `${JSON.stringify(this.#estado, null, 2)}\n`, { mode: 0o600 });
  }

  clave(): string {
    return this.#leer().clave;
  }

  /** Reserva un id y apunta la orden como pendiente. */
  crear(accion: OrdenAccion, params: OrdenParams): Orden {
    const e = this.#leer();
    const orden: Orden = { id: e.siguiente, accion, ...params };
    e.siguiente += 1;
    e.pendientes.push({
      id: orden.id,
      accion,
      resumen: resumenOrden(orden),
      at: this.#now(),
      orden,
    });
    if (e.pendientes.length > MAX_PENDIENTES)
      e.pendientes.splice(0, e.pendientes.length - MAX_PENDIENTES);
    this.#guardar();
    return orden;
  }

  /** Quita una orden de pendientes (se mandó mal o ya contestó). */
  cerrar(id: number): Pendiente | null {
    const e = this.#leer();
    const i = e.pendientes.findIndex((p) => p.id === id);
    if (i === -1) return null;
    const [p] = e.pendientes.splice(i, 1);
    this.#guardar();
    return p ?? null;
  }

  pendiente(id: number): Pendiente | null {
    return this.#leer().pendientes.find((p) => p.id === id) ?? null;
  }

  pendientes(): readonly Pendiente[] {
    return this.#leer().pendientes;
  }

  /**
   * Polling de respaldo (`GET /api/atajo/ordenes`): entrega las órdenes
   * pendientes que aún no se han recogido y las marca recogidas en el mismo
   * paso, para no entregarlas dos veces por esta vía. Siguen pendientes hasta
   * que el atajo confirma en /api/atajo/resultado: si el iPhone se cae tras
   * recoger y antes de ejecutar, el aviso de «sin respuesta» lo cuenta y la
   * orden se puede volver a pedir (entrega como mucho una vez, a propósito).
   * Las pendientes viejas sin la orden entera guardada no se pueden entregar.
   */
  recogerPendientes(): Orden[] {
    const e = this.#leer();
    const ahora = this.#now();
    const out: Orden[] = [];
    for (const p of e.pendientes) {
      if (p.recogidaEn !== undefined || !p.orden) continue;
      // Caducidad: una orden vieja no se ejecuta horas después por sorpresa
      // (un WhatsApp o una llamada fuera de contexto). Pasado el plazo solo
      // queda el aviso de sin respuesta; hay que volver a pedirla.
      if (ahora - p.at > ORDEN_POLLING_MAX_MS) continue;
      p.recogidaEn = ahora;
      out.push(p.orden);
    }
    if (out.length) this.#guardar();
    return out;
  }
}

/**
 * `POST /api/atajo/resultado`: el atajo dice cómo fue. Devuelve lo que se dice en
 * Telegram (o null si no hay nada que decir) y lo que contesta al atajo.
 */
export function registrarResultado(
  store: OrdenesStore,
  body: Record<string, unknown>,
): { telegram: string | null; respuesta: string; status: number } {
  const id = typeof body.id === 'number' ? body.id : Number.parseInt(String(body.id ?? ''), 10);
  if (!Number.isInteger(id) || id <= 0) {
    return { telegram: null, respuesta: 'Falta el número de la orden.', status: 400 };
  }
  const p = store.cerrar(id);
  if (!p) return { telegram: null, respuesta: 'Esa orden ya estaba apuntada.', status: 200 };
  const ok = body.ok === true || body.ok === 'true' || body.ok === 'sí' || body.ok === 'si';
  const detalle =
    typeof body.detalle === 'string' && body.detalle.trim()
      ? ` (${sliceSafe(body.detalle.trim(), 200)})`
      : '';
  return {
    telegram: ok
      ? `✅ Hecho en el iPhone: ${p.resumen}${detalle}`
      : `⚠️ El iPhone no ha podido: ${p.resumen}${detalle}`,
    respuesta: 'Apuntado.',
    status: 200,
  };
}

/** Aviso cuando el iPhone no contesta a tiempo. */
export const ORDEN_SIN_RESPUESTA_MS = 5 * 60_000;

/** Plazo para entregar una orden por polling; después caduca sin ejecutarse. */
export const ORDEN_POLLING_MAX_MS = 30 * 60_000;

export function avisoSinRespuesta(p: { id: number; resumen: string }): string {
  return `📱 El iPhone no ha confirmado la orden #${p.id} (${p.resumen}). Mira que tenga Mail con este correo, datos o wifi, y la automatización «Al recibir un correo» activada. Escribe /atajos para ver cómo se monta.`;
}

/** Las recetas de /atajos para las órdenes (docs/atajos-iphone.md, sección «Órdenes»). */
export function recetasOrdenes(o: {
  remitente: string;
  clave: string;
  urlResultado: string;
  /** URL de polling `GET /api/atajo/ordenes`; si falta, se deduce de urlResultado. */
  urlOrdenes?: string;
}): string {
  const urlOrdenes =
    o.urlOrdenes ?? o.urlResultado.replace(/\/api\/atajo\/resultado\/?$/, '/api/atajo/ordenes');
  return [
    '📨 Órdenes desde Asistenta (que yo haga cosas en tu iPhone: abrir una app o una dirección, mandar un WhatsApp o un iMessage, llamar, un recordatorio, un evento, música, una alarma, un temporizador, una nota, la linterna, el foco, el brillo o copiar al portapapeles). Antes de cada una te pido permiso aquí, salvo el ping de comprobación.',
    '',
    '1) Atajo «Orden de Asistenta»:',
    '• Obtener diccionario de: Entrada del atajo (el cuerpo del correo es una línea JSON)',
    '• Anti-duplicados (la orden puede llegar por correo y por polling): Obtener archivo «asistenta-ordenes.txt» de iCloud Drive (si no existe, créalo vacío); Si el archivo contiene el valor «id», salta al paso de confirmar sin ejecutar nada. Si no lo contiene, Añadir a archivo el valor «id» y sigue.',
    '• Obtener valor de «accion» en el diccionario, y luego Si accion es…',
    '  - abrir_app → Abrir app (valor «app»)',
    '  - abrir_url → Abrir URL (valor «url»)',
    '  - whatsapp → Enviar mensaje de WhatsApp a «para» con «texto»',
    '  - imessage → Enviar mensaje a «para» con «texto»',
    '  - llamada → Llamar a «para» (contacto o número; iOS puede pedirte confirmar la llamada)',
    '  - recordatorio → Añadir recordatorio «texto» (fecha «cuando» si viene)',
    '  - evento → Añadir evento «titulo» el «cuando»',
    '  - musica → Buscar en Apple Music «busqueda» y Reproducir',
    '  - alarma → Crear alarma a la hora «cuando» (etiqueta «titulo» si viene)',
    '  - temporizador → Iniciar temporizador de «minutos» minutos',
    '  - nota → Crear nota con «texto» (título «titulo» si viene)',
    '  - linterna → Ajustar linterna según «modo» (encender/apagar/alternar)',
    '  - foco → Establecer foco según «modo» (encender/apagar). El modo de foco concreto (p. ej. No molestar) se elige al montar el atajo: Atajos no deja pasarlo como texto.',
    '  - brillo → Ajustar brillo al «nivel» %',
    '  - portapapeles → Copiar «texto» al portapapeles',
    '  - ping → nada: solo sirve para comprobar que todo el montaje contesta',
    `• Al final: Obtener contenido de URL ${o.urlResultado} (POST, el mismo encabezado Authorization; JSON id = valor «id», ok = true)`,
    '',
    '2) Automatización por correo: Automatización → Nueva → Correo electrónico:',
    `• Remitente: ${o.remitente}`,
    `• Asunto contiene: ASIS-${o.clave}`,
    '• «Ejecutar inmediatamente» y acción: Ejecutar atajo «Orden de Asistenta».',
    '',
    '3) Respaldo por polling (si el correo tarda o falla): Automatización → Nueva → Hora del día, cada hora (o al abrir una app que uses mucho), «Ejecutar inmediatamente»:',
    `• Obtener contenido de URL ${urlOrdenes} (GET, el mismo encabezado Authorization)`,
    '• Obtener diccionario de Contenido de la URL → Obtener valor de «ordenes» → Repetir con cada: Ejecutar atajo «Orden de Asistenta» con el elemento repetido como entrada',
    'Cada orden se entrega por polling una sola vez; si ya llegó por correo, el anti-duplicados del paso 1 evita repetirla.',
    '',
    'Necesita ese correo en la app Mail del iPhone. Si no confirma en 5 minutos, te lo digo aquí. Para comprobar el montaje entero sin hacer nada en el teléfono, pídeme «haz un ping a mi iPhone».',
  ].join('\n');
}
