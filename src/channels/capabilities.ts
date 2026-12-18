/**
 * Tabla de capacidades de mensajería: qué puede hacer cada canal y en qué
 * estado está. Es la fuente única que consultan el gateway (enrutar/trocear),
 * las aprobaciones (qué canal puede pedir un sí) y la documentación
 * (docs/mensajeria.md se contrasta contra esta tabla en los tests).
 *
 * Estado honesto por canal:
 * - telegram: real, encendido con el daemon.
 * - correo: real pero apagado salvo PA_CORREO_CANAL=1 (ver email.ts).
 * - whatsapp / signal: adaptador completo tras flag apagado; encenderlos
 *   exige cuenta/puente de Nicolás (ver docs/mensajeria.md). Sin flag no se
 *   registra adaptador y no se toca ninguna cuenta.
 * - slack / discord / matrix / webchat: adaptadores sobre la API oficial
 *   (Socket Mode, Gateway, protocolo Matrix) y panel local, tras flag
 *   apagado (channels/externos.ts). Slack/Discord/Matrix exigen cuenta de
 *   bot del dueño; webchat no exige cuenta pero su entrada es el panel.
 *
 * Los flags de canal son de seguridad (como PA_CORREO_CANAL): solo el valor
 * exacto «1» enciende; «sí»/«true» no, para que un .env ambiguo no abra un
 * canal nuevo sin querer.
 */

export type ApprovalMode = 'botones' | 'codigo' | 'nunca';
export type ChannelState = 'real' | 'flag-apagado' | 'flag-encendido';

export interface ChannelCapabilities {
  /** Nombre del adaptador (Inbound.channel / Outbound.channel). */
  channel: string;
  /** Nombre para humanos. */
  label: string;
  state: ChannelState;
  /** Variable que lo enciende, si va tras flag. */
  flag?: string;
  /** Botones inline pulsables. */
  buttons: boolean;
  /** Puede editar un mensaje ya enviado (base del streaming con borrador). */
  editable: boolean;
  /** Nota de voz saliente como voz (no como fichero). */
  voiceNote: boolean;
  images: boolean;
  documents: boolean;
  /** Tope de caracteres por mensaje saliente; el gateway trocea a esto. */
  maxTextChars: number;
  /**
   * Cómo puede resolver una aprobación: botones (Telegram), código textual
   * de un solo uso desde un remitente autorizado (WhatsApp/Signal) o nunca
   * (correo: un «sí» por correo se falsifica demasiado fácil).
   */
  approvals: ApprovalMode;
  /** Qué falta para encenderlo, en una frase. Vacío si ya está real. */
  needsAccount: string;
}

const BASE: ReadonlyArray<Omit<ChannelCapabilities, 'state'>> = [
  {
    channel: 'telegram',
    label: 'Telegram',
    buttons: true,
    editable: true,
    voiceNote: true,
    images: true,
    documents: true,
    maxTextChars: 4_096,
    approvals: 'botones',
    needsAccount: '',
  },
  {
    channel: 'correo',
    label: 'Correo',
    flag: 'PA_CORREO_CANAL',
    buttons: false,
    editable: false,
    voiceNote: false,
    images: false,
    documents: false,
    maxTextChars: 8_000,
    approvals: 'nunca',
    needsAccount: 'cuentas de correo ya configuradas y PA_CORREO_CANAL_REMITENTES',
  },
  {
    channel: 'whatsapp',
    label: 'WhatsApp',
    flag: 'PA_WHATSAPP_CANAL',
    // Botones interactivos de la Cloud API: máximo 3 (whatsapp.ts lo
    // hace cumplir). Sirven para decisiones cortas (útil/no útil); las
    // aprobaciones siguen por código, no por botón.
    buttons: true,
    editable: false,
    voiceNote: false,
    images: true,
    documents: true,
    maxTextChars: 4_096,
    approvals: 'codigo',
    needsAccount:
      'número de WhatsApp Business (Cloud API de Meta), token y webhook público verificado',
  },
  {
    channel: 'signal',
    label: 'Signal',
    flag: 'PA_SIGNAL_CANAL',
    buttons: false,
    editable: false,
    voiceNote: false,
    images: true,
    documents: true,
    maxTextChars: 4_000,
    approvals: 'codigo',
    needsAccount: 'número de Signal enlazado en un puente signal-cli local',
  },
  {
    channel: 'slack',
    label: 'Slack',
    flag: 'PA_SLACK_CANAL',
    buttons: false,
    editable: false,
    voiceNote: false,
    images: false,
    documents: false,
    maxTextChars: 4_000,
    approvals: 'codigo',
    needsAccount: 'app de Slack del dueño con Socket Mode (tokens xapp-/xoxb-) y su user id',
  },
  {
    channel: 'discord',
    label: 'Discord',
    flag: 'PA_DISCORD_CANAL',
    buttons: false,
    editable: false,
    voiceNote: false,
    images: false,
    documents: false,
    maxTextChars: 2_000,
    approvals: 'codigo',
    needsAccount: 'bot de Discord del dueño con intent Message Content y su user id',
  },
  {
    channel: 'matrix',
    label: 'Matrix',
    flag: 'PA_MATRIX_CANAL',
    buttons: false,
    editable: false,
    voiceNote: false,
    images: false,
    documents: false,
    maxTextChars: 8_000,
    approvals: 'codigo',
    needsAccount: 'cuenta Matrix del bot (homeserver + token) y el MXID del dueño',
  },
  {
    channel: 'webchat',
    label: 'WebChat',
    flag: 'PA_WEBCHAT_CANAL',
    buttons: false,
    editable: false,
    voiceNote: false,
    images: false,
    documents: false,
    maxTextChars: 8_000,
    approvals: 'codigo',
    needsAccount: 'panel local; sin cuenta externa',
  },
];

/** Solo «1» exacto enciende un canal tras flag (interruptor de seguridad). */
export function channelFlagOn(flag: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return env[flag] === '1';
}

/** La tabla completa con el estado según el entorno. */
export function channelCapabilities(env: NodeJS.ProcessEnv = process.env): ChannelCapabilities[] {
  return BASE.map((c) => ({
    ...c,
    state: !c.flag ? 'real' : channelFlagOn(c.flag, env) ? 'flag-encendido' : 'flag-apagado',
  }));
}

/** Ids de canal conocidos: la única lista (la ficha de mensajería la usa). */
export function channelIds(): string[] {
  return BASE.map((c) => c.channel);
}

export function esCanalConocido(channel: string): boolean {
  return BASE.some((c) => c.channel === channel);
}

export function capabilitiesFor(
  channel: string,
  env: NodeJS.ProcessEnv = process.env,
): ChannelCapabilities | undefined {
  return channelCapabilities(env).find((c) => c.channel === channel);
}

/**
 * Canales que pueden pedir una aprobación estando listos. El correo nunca
 * entra aunque esté listo: quien solo tenga correo listo no puede aprobar,
 * y eso se dice en voz alta en vez de fingir que la petición salió.
 */
export function approvalCapableChannels(
  readyChannels: Iterable<string>,
  env: NodeJS.ProcessEnv = process.env,
): ChannelCapabilities[] {
  const ready = new Set(readyChannels);
  return channelCapabilities(env).filter((c) => ready.has(c.channel) && c.approvals !== 'nunca');
}

/** Línea corta para doctor/panel: «Telegram real · Correo apagado (PA_CORREO_CANAL) · …». */
export function capabilitiesSummary(env: NodeJS.ProcessEnv = process.env): string {
  return channelCapabilities(env)
    .map((c) =>
      c.state === 'real'
        ? `${c.label} real`
        : c.state === 'flag-encendido'
          ? `${c.label} encendido (${c.flag})`
          : `${c.label} apagado (${c.flag})`,
    )
    .join(' · ');
}
