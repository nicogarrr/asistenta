/**
 * Conectores reales tras flag (frente C): catálogo unificado de correo,
 * calendario, Drive y mensajería en solo lectura, estado de conexión,
 * búsqueda unificada de metadatos y propuestas de escritura.
 *
 * Reglas que esta capa hace cumplir (cada una con test):
 * - Todo lo nuevo nace APAGADO: sin `PA_CONECTORES_REALES=1` exacto no se lee
 *   Drive ni mensajería, no se busca en unificado y no se propone escritura.
 *   (GitHub/Gmail/Calendario ya existían antes del flag y no cambian.)
 * - Solo lectura: la búsqueda devuelve metadatos (remitente/asunto, título de
 *   evento, nombre de archivo, chat/fecha); nunca cuerpos ni contenido, y no
 *   busca dentro de ellos.
 * - Escribir no existe: una propuesta pide aprobación única (`onceOnly`) al
 *   broker y, aunque se apruebe, queda `aprobada_sin_ejecutor`. No hay ningún
 *   ejecutor que la lleve a cabo.
 * - Ninguna cuenta se activa desde aquí: conectar sigue siendo el flujo
 *   manual con confirmación (ver docs/conectores-reales.md).
 */
import type { ApprovalBroker } from '../approvals/broker.js';
import { leerCalendario } from './calendario.js';
import { estadoFichaLocal } from './diagnostico.js';
import { leerDrive } from './drive.js';
import {
  type Conector,
  ConexionDenegada,
  type RegistroConexiones,
  type ResolverVinculada,
} from './ficha.js';
import { conectoresRealesActivos, exigirConectoresReales } from './flag.js';
import { type BuscarCorreo, leerCorreo } from './gmail.js';
import { type FuenteMensajeria, leerMensajeria } from './mensajeria.js';

export { conectoresRealesActivos, exigirConectoresReales, FLAG_CONECTORES_REALES } from './flag.js';

export type CategoriaConector = 'correo' | 'calendario' | 'drive' | 'mensajeria' | 'codigo';

export interface EntradaCatalogo {
  conector: Conector;
  categoria: CategoriaConector;
  nombre: string;
  /** Qué metadatos se pueden leer. Nunca cuerpos ni contenido. */
  lee: string;
  /** Cuenta exacta que hace falta y su coste. */
  cuenta: string;
  coste: string;
  /** true si esta entrada solo funciona con el flag encendido. */
  requiereFlag: boolean;
}

export const CATALOGO: readonly EntradaCatalogo[] = [
  {
    conector: 'gmail',
    categoria: 'correo',
    nombre: 'Gmail',
    lee: 'remitente, asunto, fecha y si está leído (cabeceras IMAP, solo bajo petición)',
    cuenta: 'Cuenta de Google propia con contraseña de aplicación',
    coste: '0 €',
    requiereFlag: false,
  },
  {
    conector: 'calendario',
    categoria: 'calendario',
    nombre: 'Google Calendar',
    lee: 'título y horas de los próximos eventos',
    cuenta: 'Cuenta de Google propia, OAuth PKCE con scope calendar.readonly',
    coste: '0 €',
    requiereFlag: false,
  },
  {
    conector: 'drive',
    categoria: 'drive',
    nombre: 'Google Drive',
    lee: 'nombre, tipo, fecha de modificación y tamaño (sin descargar contenido)',
    cuenta: 'Cuenta de Google propia, OAuth PKCE con scope drive.readonly',
    coste: '0 €',
    requiereFlag: true,
  },
  {
    conector: 'mensajeria',
    categoria: 'mensajeria',
    nombre: 'Mensajería',
    lee: 'canal, chat y fecha (sin texto del mensaje)',
    cuenta:
      'Bot de Telegram propio (0 €); WhatsApp no se activa por esta ficha (canal tras PA_WHATSAPP_CANAL, cuenta de empresa de pago)',
    coste: '0 € (Telegram); WhatsApp no activar',
    requiereFlag: true,
  },
  {
    conector: 'github',
    categoria: 'codigo',
    nombre: 'GitHub',
    lee: 'número, título, estado y fecha de las PR abiertas de los repos elegidos',
    cuenta: 'Token fine-grained propio, solo lectura y solo repos elegidos',
    coste: '0 €',
    requiereFlag: false,
  },
];

export interface FichaEstado {
  id: string;
  cuenta: string;
  estado: ReturnType<typeof estadoFichaLocal>;
  /** Lectura habilitada por esta ficha. Gmail OAuth tiene su propia vía por API. */
  puedeLeer: boolean;
}

export interface EstadoConector extends EntradaCatalogo {
  flagActivo: boolean;
  /** Resumen: apagado por flag, sin ficha, o el estado de su mejor ficha. */
  estado: 'sin_ficha' | FichaEstado['estado'];
  fichas: FichaEstado[];
  soloLectura: true;
  escritura: 'solo_propuesta_sin_ejecutor';
}

/** Estado de conexión del catálogo unificado. Sin red y sin tokens. */
export function estadoConexiones(
  registro: RegistroConexiones,
  env: Record<string, string | undefined> = process.env,
): EstadoConector[] {
  const flagActivo = conectoresRealesActivos(env);
  const fichas = registro.listar();
  return CATALOGO.map((entrada) => {
    const propias = fichas.filter((f) => f.conector === entrada.conector);
    const detalle: FichaEstado[] = propias.map((f) => {
      const estado = estadoFichaLocal(f, env);
      return {
        id: f.id,
        cuenta: f.cuenta,
        estado,
        puedeLeer: estado === 'conectada' && f.alcances.includes('leer'),
      };
    });
    const estado: EstadoConector['estado'] =
      entrada.requiereFlag && !flagActivo
        ? 'apagado'
        : (detalle.find((d) => d.estado === 'conectada')?.estado ??
          detalle.find((d) => d.estado === 'sin_verificar')?.estado ??
          detalle.find((d) => d.estado === 'apagado')?.estado ??
          detalle[0]?.estado ??
          'sin_ficha');
    return {
      ...entrada,
      ...(entrada.conector === 'gmail' && estado !== 'conectada' && propias.some((f) => f.vinculada)
        ? {
            cuenta: 'Google OAuth (solo lectura por API)',
            lee: 'remitente, asunto, fecha y extracto, solo bajo petición con correo_oauth',
          }
        : {}),
      flagActivo,
      estado,
      fichas: detalle,
      soloLectura: true as const,
      escritura: 'solo_propuesta_sin_ejecutor' as const,
    };
  });
}

export interface ResultadoBusqueda {
  fuente: CategoriaConector;
  titulo: string;
  fecha: string | null;
  detalle: string;
}

export interface FuenteBusqueda {
  fuente: CategoriaConector;
  estado: 'ok' | 'sin_ficha_conectada' | 'no_activada' | 'error';
  resultados: ResultadoBusqueda[];
}

export interface BusquedaDeps {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  buscarCorreo?: BuscarCorreo;
  fuenteMensajeria?: FuenteMensajeria;
  now?: () => number;
  /** Fichas vinculadas a Google OAuth (calendario/Drive): access token vigente. */
  resolverVinculada?: ResolverVinculada;
}

const CONSULTA_MIN = 2;
const CONSULTA_MAX = 80;
export const BUSQUEDA_MAX_POR_FUENTE = 10;

const plano = (v: string): string => v.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/**
 * Búsqueda unificada de metadatos en correo, calendario, Drive y mensajería.
 * Con el flag apagado deniega antes de tocar ninguna cuenta. Cada fuente que
 * falla se declara en su `estado`; no tumba a las demás ni finge vacío.
 */
export async function buscarUnificado(
  registro: RegistroConexiones,
  consultaCruda: string,
  deps: BusquedaDeps = {},
): Promise<FuenteBusqueda[]> {
  exigirConectoresReales(deps.env);
  const consulta = consultaCruda.replace(/\s+/g, ' ').trim().slice(0, CONSULTA_MAX);
  if (consulta.length < CONSULTA_MIN) {
    throw new ConexionDenegada(`La búsqueda necesita al menos ${CONSULTA_MIN} caracteres.`);
  }
  const aguja = plano(consulta);
  const conectada = (c: Conector) =>
    registro.listar().find((f) => f.conector === c && f.estado === 'conectada');

  const fuentes: Array<{
    fuente: CategoriaConector;
    leer: () => Promise<ResultadoBusqueda[] | null>;
  }> = [
    {
      fuente: 'correo',
      leer: async () => {
        const f =
          registro
            .listar()
            .find((x) => x.conector === 'gmail' && x.estado === 'conectada' && !x.vinculada) ??
          conectada('gmail');
        if (!f) return null;
        if (f.vinculada) {
          throw new ConexionDenegada(
            'Gmail por OAuth no está activada en la búsqueda unificada: se lee con «pa conexiones oauth gmail».',
          );
        }
        // Solo cabeceras: asunto (o remitente si parece una dirección).
        const filtro = consulta.includes('@') ? { de: consulta } : { asunto: consulta };
        const correos = await leerCorreo(registro, f.id, filtro, { buscar: deps.buscarCorreo });
        return correos.slice(0, BUSQUEDA_MAX_POR_FUENTE).map((c) => ({
          fuente: 'correo' as const,
          titulo: c.asunto,
          fecha: c.fecha,
          detalle: c.de,
        }));
      },
    },
    {
      fuente: 'calendario',
      leer: async () => {
        const f = conectada('calendario');
        if (!f) return null;
        const eventos = await leerCalendario(registro, f.id, {
          fetch: deps.fetchFn,
          now: deps.now,
          resolverVinculada: deps.resolverVinculada,
        });
        return eventos
          .filter((e) => plano(e.titulo).includes(aguja))
          .slice(0, BUSQUEDA_MAX_POR_FUENTE)
          .map((e) => ({
            fuente: 'calendario' as const,
            titulo: e.titulo,
            fecha: e.inicio,
            detalle: e.fin ? `hasta ${e.fin}` : '',
          }));
      },
    },
    {
      fuente: 'drive',
      leer: async () => {
        const f = conectada('drive');
        if (!f) return null;
        const archivos = await leerDrive(registro, f.id, consulta, {
          fetch: deps.fetchFn,
          env: deps.env,
          resolverVinculada: deps.resolverVinculada,
        });
        return archivos.slice(0, BUSQUEDA_MAX_POR_FUENTE).map((a) => ({
          fuente: 'drive' as const,
          titulo: a.nombre,
          fecha: a.modificado,
          detalle: a.tipo,
        }));
      },
    },
    {
      fuente: 'mensajeria',
      leer: async () => {
        const f = conectada('mensajeria');
        if (!f) return null;
        const mensajes = await leerMensajeria(registro, f.id, {
          fuente: deps.fuenteMensajeria,
          env: deps.env,
        });
        return mensajes
          .filter((m) => plano(m.chat).includes(aguja))
          .slice(0, BUSQUEDA_MAX_POR_FUENTE)
          .map((m) => ({
            fuente: 'mensajeria' as const,
            titulo: m.chat,
            fecha: m.fecha,
            detalle: m.canal,
          }));
      },
    },
  ];

  const salida: FuenteBusqueda[] = [];
  for (const { fuente, leer } of fuentes) {
    try {
      const resultados = await leer();
      salida.push(
        resultados === null
          ? { fuente, estado: 'sin_ficha_conectada', resultados: [] }
          : { fuente, estado: 'ok', resultados },
      );
    } catch (e) {
      const noActivada = e instanceof ConexionDenegada && /no está activada/.test(e.message);
      salida.push({ fuente, estado: noActivada ? 'no_activada' : 'error', resultados: [] });
    }
  }
  return salida;
}

export type TipoPropuesta = 'enviar_correo' | 'crear_evento' | 'compartir_drive' | 'enviar_mensaje';
export const TIPOS_PROPUESTA: readonly TipoPropuesta[] = [
  'enviar_correo',
  'crear_evento',
  'compartir_drive',
  'enviar_mensaje',
];

export type EstadoPropuesta = 'pendiente' | 'aprobada_sin_ejecutor' | 'denegada';

export interface PropuestaEscritura {
  id: string;
  tipo: TipoPropuesta;
  destino: string;
  resumen: string;
  estado: EstadoPropuesta;
  /** Siempre false: no hay ejecutor, ni siquiera tras aprobar. */
  ejecutada: false;
  creadaEn: number;
}

const DESTINO_MAX = 120;
const RESUMEN_MAX = 300;
const unaLinea = (v: string, max: number): string => v.replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Propuestas de escritura: piden aprobación única al broker (`onceOnly`: ni
 * «por ahora» ni «siempre») y ahí se acaba el camino. Aprobar marca la
 * propuesta como `aprobada_sin_ejecutor`; nada la ejecuta.
 */
export class PropuestasEscritura {
  readonly #broker: ApprovalBroker;
  readonly #env: Record<string, string | undefined> | undefined;
  readonly #now: () => number;
  readonly #propuestas = new Map<string, PropuestaEscritura>();

  constructor(
    broker: ApprovalBroker,
    deps: { env?: Record<string, string | undefined>; now?: () => number } = {},
  ) {
    this.#broker = broker;
    this.#env = deps.env;
    this.#now = deps.now ?? Date.now;
  }

  proponer(o: { tipo: TipoPropuesta; destino: string; resumen: string }): PropuestaEscritura {
    exigirConectoresReales(this.#env);
    if (!TIPOS_PROPUESTA.includes(o.tipo)) {
      throw new ConexionDenegada('Tipo de propuesta desconocido.');
    }
    const destino = unaLinea(o.destino ?? '', DESTINO_MAX);
    const resumen = unaLinea(o.resumen ?? '', RESUMEN_MAX);
    if (!destino || !resumen) {
      throw new ConexionDenegada('La propuesta necesita destino y resumen.');
    }
    let propuesta!: PropuestaEscritura;
    const aprobacion = this.#broker.register({
      tool: `conectores_propuesta_${o.tipo}`,
      reason: 'Propuesta de escritura de un conector real (sin ejecutor)',
      question:
        `Propuesta (no se ejecutará: no hay ejecutor): ${o.tipo} → ${destino}. ${resumen} ` +
        '¿La apruebas una única vez como propuesta?',
      onceOnly: true,
      resolve: (decision) => {
        propuesta.estado = decision === 'once' ? 'aprobada_sin_ejecutor' : 'denegada';
      },
    });
    propuesta = {
      id: aprobacion.id,
      tipo: o.tipo,
      destino,
      resumen,
      estado: 'pendiente',
      ejecutada: false,
      creadaEn: this.#now(),
    };
    this.#propuestas.set(propuesta.id, propuesta);
    return { ...propuesta };
  }

  ver(id: string): PropuestaEscritura | undefined {
    const p = this.#propuestas.get(id);
    return p ? { ...p } : undefined;
  }

  listar(): PropuestaEscritura[] {
    return [...this.#propuestas.values()].map((p) => ({ ...p }));
  }
}
