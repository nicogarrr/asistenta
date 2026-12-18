/**
 * Registro de los canales externos nuevos (Slack/Discord/Matrix/WebChat).
 *
 * Cada uno tras su flag apagado y solo con API oficial o protocolo
 * estándar (la regla de cimiento de canales/manifiesto.ts). Sin flag no
 * se crea adaptador ni se toca ninguna cuenta; con flag y sin cuenta, el
 * motivo queda declarado para el log del daemon en vez de fallar en
 * silencio o arrancar a medias.
 *
 * Los adaptadores entran por la puerta del manifiesto
 * (`registrarAdaptadorConManifiesto`): manifiesto válido y activo en
 * RegistroPlugins antes de que el ChannelRegistry enrute nada a ellos.
 * Son adaptadores propios (MIT, en este repo): su sha256 declara la
 * identidad id@versión+entrypoint; un plugin de terceros seguiría
 * teniendo que presentar el hash real de su paquete.
 */
import { createHash } from 'node:crypto';
import { registrarAdaptadorConManifiesto } from '../canales/convergencia.js';
import type { CanalOficial, ManifiestoPlugin } from '../canales/manifiesto.js';
import { RegistroPlugins } from '../canales/registro.js';
import { setupDiscordChannel } from './discord.js';
import { setupMatrixChannel } from './matrix.js';
import type { ChannelRegistry } from './registry.js';
import { setupSlackChannel } from './slack.js';
import type { ChannelAdapter } from './types.js';
import { setupWebChatChannel } from './webchat.js';

const DOCUMENTACION: Record<string, string> = {
  slack: 'https://api.slack.com/apis/socket-mode',
  discord: 'https://discord.com/developers/docs/topics/gateway',
  matrix: 'https://spec.matrix.org/latest/client-server-api/',
  webchat: 'https://github.com/nicogarrr/asistenta/blob/main/docs/mensajeria.md',
};

const TRANSPORTE: Record<string, ManifiestoPlugin['canal']> = {
  slack: {
    id: 'slack',
    transporte: 'api-oficial',
    documentacion: DOCUMENTACION.slack as string,
    multicuenta: true,
    peers: ['dm', 'grupo', 'canal', 'hilo'],
  },
  discord: {
    id: 'discord',
    transporte: 'api-oficial',
    documentacion: DOCUMENTACION.discord as string,
    multicuenta: true,
    peers: ['dm', 'grupo', 'canal'],
  },
  matrix: {
    id: 'matrix',
    transporte: 'protocolo-estandar',
    documentacion: DOCUMENTACION.matrix as string,
    multicuenta: true,
    peers: ['dm', 'grupo'],
  },
  webchat: {
    id: 'webchat',
    transporte: 'local',
    // Canal local del panel: su documentación es la de mensajería del repo.
    documentacion: DOCUMENTACION.webchat as string,
    multicuenta: false,
    peers: ['dm'],
  },
};

/** Manifiesto declarado de un adaptador propio de canal externo. */
export function manifiestoCanalExterno(canal: CanalOficial): ManifiestoPlugin {
  const id = `${canal}-oficial`;
  const entrypoint = `src/channels/${canal}.ts`;
  return {
    id,
    nombre: `${canal} (adaptador propio)`,
    version: '1.0.0',
    apiVersion: 1,
    tipo: 'canal',
    descripcion: `Canal ${canal} por su API oficial o protocolo estándar, tras flag.`,
    licencia: 'MIT',
    sha256: createHash('sha256').update(`${id}@1.0.0:${entrypoint}`, 'utf8').digest('hex'),
    entrypoint,
    capacidades: ['canal.recibir', 'canal.enviar', 'red.saliente'],
    canal: TRANSPORTE[canal],
    requiereSandbox: false,
  };
}

export interface EstadoCanalExterno {
  canal: string;
  registrado: boolean;
  /** Motivo declarado si el flag estaba encendido y no se registró. */
  reason?: string;
}

/**
 * Registra en el ChannelRegistry los canales externos con flag encendido
 * y cuenta completa. Devuelve el estado de los cuatro para el log/doctor:
 * apagado, registrado, o encendido sin cuenta con su motivo.
 */
export async function registrarCanalesExternos(
  registry: ChannelRegistry,
  env: NodeJS.ProcessEnv = process.env,
  plugins: RegistroPlugins = new RegistroPlugins(),
): Promise<EstadoCanalExterno[]> {
  const setups: Array<{
    canal: CanalOficial;
    flag: string;
    setup: () => { channel: ChannelAdapter } | { channel: null; reason: string };
  }> = [
    { canal: 'slack', flag: 'PA_SLACK_CANAL', setup: () => setupSlackChannel(env) },
    { canal: 'discord', flag: 'PA_DISCORD_CANAL', setup: () => setupDiscordChannel(env) },
    { canal: 'matrix', flag: 'PA_MATRIX_CANAL', setup: () => setupMatrixChannel(env) },
    { canal: 'webchat', flag: 'PA_WEBCHAT_CANAL', setup: () => setupWebChatChannel(env) },
  ];
  const estados: EstadoCanalExterno[] = [];
  for (const { canal, flag, setup } of setups) {
    if (env[flag] !== '1') {
      estados.push({ canal, registrado: false });
      continue;
    }
    const resultado = setup();
    if (!resultado.channel) {
      estados.push({ canal, registrado: false, reason: resultado.reason });
      continue;
    }
    try {
      await registrarAdaptadorConManifiesto(
        registry,
        plugins,
        resultado.channel,
        manifiestoCanalExterno(canal),
      );
      estados.push({ canal, registrado: true });
    } catch (error) {
      estados.push({
        canal,
        registrado: false,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return estados;
}
