/**
 * Cableado del transporte de nodos en el daemon: Gate real + arranque tras
 * flag. Es la costura que docs/openclaw-nodos-pairing.md dejaba pendiente.
 *
 * - Apagado salvo `PA_NODOS_WS=1` exacto: sin flag no se abre socket ni se
 *   crea pairing/registro (devuelve el motivo, declarado, para el log).
 * - La Gate de cada invocación sensible es la pregunta al dueño de siempre
 *   (botones en su DM), sin alcance reutilizable: ningún «Siempre» cubre
 *   «haz una foto con el móvil» para la próxima vez. Cada invocación
 *   pregunta por esa acción exacta, con los params resumidos y sin
 *   secretos. Sin dueño configurado no hay aprobador y lo sensible se
 *   deniega (fail-closed en el registro); lo no sensible sigue.
 * - El registro de dispositivos se abre del mismo fichero que la CLI
 *   (`DISPOSITIVOS_FILE`) si `PA_DISPOSITIVOS=1`; sin él, la puerta del
 *   secreto queda cerrada y solo vale el token de grant del pairing.
 */
import { join } from 'node:path';
import { DISPOSITIVOS_FILE, openDeviceRegistry } from '../dispositivos/registro.js';
import { log } from '../log.js';
import { PairingNodos } from '../nodos/pairing.js';
import type { AprobadorGateNodo, SolicitudGateNodo } from '../nodos/registro.js';
import { RegistroNodos } from '../nodos/registro.js';
import { configNodosWs, nodosWsEnabled, TransporteNodosWs } from '../nodos/transporte-ws.js';

/**
 * Pregunta al dueño y devuelve su sí/no. En el daemon es
 * `telegram.offerApproval(...)` sobre el DM del dueño, sin botones de
 * alcance; aquí solo se exige el veredicto.
 */
export type PreguntaDueno = (pregunta: string) => Promise<boolean>;

const CLAVE_SECRETA = /(token|secreto|secret|password|clave|pin|codigo)/i;

/** Params para la pregunta: acotados y sin valores que parezcan secretos. */
export function resumenParamsNodo(params: Record<string, unknown>): string {
  const partes: string[] = [];
  for (const [clave, valor] of Object.entries(params)) {
    if (CLAVE_SECRETA.test(clave)) {
      partes.push(`${clave}: (oculto)`);
    } else if (typeof valor === 'string') {
      partes.push(`${clave}: «${valor.length > 80 ? `${valor.slice(0, 80)}…` : valor}»`);
    } else if (typeof valor === 'number' || typeof valor === 'boolean') {
      partes.push(`${clave}: ${valor}`);
    } else {
      partes.push(`${clave}: (${Array.isArray(valor) ? 'lista' : 'objeto'})`);
    }
    if (partes.join(', ').length > 240) break;
  }
  return partes.length ? partes.join(', ') : 'sin parámetros';
}

export function preguntaGateNodo(solicitud: SolicitudGateNodo): string {
  return (
    `¿Permito ${solicitud.comando} en «${solicitud.nombreNodo}»?\n` +
    `${solicitud.descripcion}. Parámetros: ${resumenParamsNodo(solicitud.params)}.`
  );
}

/**
 * Aprobador de la Gate de nodos sobre la pregunta al dueño del daemon.
 * Sin pregunta (sin dueño) devuelve undefined: el registro deniega lo
 * sensible, que es lo correcto, en vez de aprobar por silencio.
 */
export function aprobadorGateNodosDaemon(
  preguntar: PreguntaDueno | undefined,
): AprobadorGateNodo | undefined {
  if (!preguntar) return undefined;
  return async (solicitud) => {
    try {
      return await preguntar(preguntaGateNodo(solicitud));
    } catch (err) {
      log.warn('nodos: la Gate no pudo preguntar; denegado', { err: String(err) });
      return false;
    }
  };
}

export interface NodosDaemon {
  pairing: PairingNodos;
  registro: RegistroNodos;
  transporte: TransporteNodosWs;
  detener: () => Promise<void>;
}

export type ArranqueNodos =
  | { nodos: NodosDaemon; reason?: undefined }
  | { nodos: null; reason: string };

/**
 * Arranca el transporte si el flag está encendido. Un fallo de arranque
 * (puerto ocupado, host no permitido) no tumba el daemon: se devuelve el
 * motivo para el log, como el resto de canales tras flag.
 */
export async function arrancarNodosDaemon(opciones: {
  stateDir: string;
  env?: NodeJS.ProcessEnv;
  preguntar?: PreguntaDueno;
}): Promise<ArranqueNodos> {
  const env = opciones.env ?? process.env;
  if (!nodosWsEnabled(env)) {
    return { nodos: null, reason: 'PA_NODOS_WS no está a 1: transporte de nodos apagado' };
  }
  const { config, reason } = configNodosWs(env);
  if (!config) return { nodos: null, reason: reason ?? 'configuración de nodos no válida' };
  const pairing = new PairingNodos();
  const registro = new RegistroNodos({
    pairing,
    aprobadorGate: aprobadorGateNodosDaemon(opciones.preguntar),
  });
  const dispositivos = openDeviceRegistry(join(opciones.stateDir, DISPOSITIVOS_FILE), env);
  const transporte = new TransporteNodosWs({
    pairing,
    registro,
    dispositivos,
    host: config.host,
    port: config.port,
    log: (mensaje) => log.info(mensaje),
  });
  try {
    await transporte.arrancar();
  } catch (err) {
    return {
      nodos: null,
      reason: `no se pudo escuchar en ws://${config.host}:${config.port}: ${String(err)}`,
    };
  }
  if (!dispositivos) {
    log.warn(
      'nodos: PA_DISPOSITIVOS apagado; los nodos solo entran con token de grant, ' +
        'no con el secreto del dispositivo',
    );
  }
  if (!opciones.preguntar) {
    log.warn('nodos: sin dueño para la Gate; los comandos sensibles se denegarán');
  }
  return {
    nodos: {
      pairing,
      registro,
      transporte,
      detener: () => transporte.detener(),
    },
  };
}
