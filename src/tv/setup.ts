/**
 * Primera conexión con la tele, sin que el dueño tenga que saber IPs ni
 * protocolos: se buscan las teles de la red, se listan con su marca/modelo,
 * si hay una sola se elige sola, se empareja si hace falta y se guarda como
 * tele activa. También explica en castellano qué activar en cada marca y qué
 * hacer si algo falla.
 *
 * Lo usan `pa tv setup` sin IP / `pa tv conectar` y la tool `tv` cuando no hay
 * ninguna tele configurada (p. ej. al decir «conéctate a la TV»). Todo lo de
 * red es descubrimiento de solo lectura (SSDP) y emparejamiento PROMPT; nada
 * se escribe en el vault hasta que la tele elige/acepta.
 */

import { type DiscoveredTv, discoverWebOsTvs, type TvBrand } from './discover.js';
import {
  TV_ACTIVE_BRAND,
  TV_CLIENT_KEY,
  TV_HOST_KEY,
  TV_MAC_KEY,
  TV_REGISTRY_KEY,
  TV_SECURE_KEY,
} from './known-tvs.js';
import { pairTv, tvRequest } from './lgtv.js';
import {
  findTv,
  type KnownTv,
  parseRegistry,
  registryToJson,
  upsertTv,
  withLegacyTv,
} from './registry.js';
import { rokuDeviceInfo } from './roku.js';
import { SAMSUNG_PAIR_TIMEOUT_MS, samsungDeviceInfo, samsungSend } from './samsung.js';
import { validateTvMac } from './wol.js';

/** El vault mínimo que necesita el setup (inyectable en tests). */
export interface SetupVault {
  vaultGet(key: string): Promise<string | undefined>;
  vaultSet(key: string, value: string): Promise<void>;
  vaultSetMany(entries: Record<string, string>): Promise<void>;
}

export interface LgPairResult {
  clientKey: string;
  secure: boolean;
}

export interface TvSetupDeps {
  discover?: () => Promise<DiscoveredTv[]>;
  vault?: SetupVault;
  /** Teles ya guardadas (si no se pasa, se leen del vault). */
  known?: readonly KnownTv[];
  /** Emparejar una LG (SSAP). Por defecto, pairTv real. */
  pairLg?: (host: string) => Promise<LgPairResult>;
  /** MAC de una LG ya emparejada (para encender por red). Best-effort. */
  readLgMac?: (host: string, clientKey: string, secure: boolean) => Promise<string | null>;
  /** Info de un Roku (no hace falta emparejar). */
  rokuInfo?: (host: string) => Promise<{
    name?: string;
    model?: string;
    serial?: string;
    mac?: string;
  }>;
  /** Emparejar una Samsung: devuelve token (si lo usa) e info del aparato. */
  pairSamsung?: (host: string) => Promise<{
    token?: string;
    info: { name?: string; model?: string; mac?: string; tokenAuth?: boolean };
  }>;
  now?: () => Date;
  allowPlaintext?: boolean;
  /** Progreso para la terminal (`pa tv setup`). La tool no lo usa. */
  out?: (line: string) => void;
}

export type TvSetupStatus = 'connected' | 'multiple' | 'none' | 'needs-input' | 'failed';

export interface TvSetupResult {
  status: TvSetupStatus;
  found: DiscoveredTv[];
  /** Tele conectada/activada (solo con status 'connected'). */
  tv?: KnownTv;
  host?: string;
  brand?: TvBrand;
  /** Mensaje listo para el dueño, en castellano, con los siguientes pasos. */
  message: string;
}

const BRAND_LABEL: Record<TvBrand, string> = {
  lg: 'LG webOS',
  samsung: 'Samsung',
  roku: 'Roku',
  sony: 'Sony Bravia',
};

/** «LG webOS «Salón» (43UP75) en 192.168.1.40», para listas y mensajes. */
export function describeDiscovered(tv: DiscoveredTv): string {
  const name = tv.name?.trim();
  const model = tv.model?.trim();
  return `${BRAND_LABEL[tv.brand]}${name ? ` «${name}»` : ''}${model ? ` (${model})` : ''} en ${tv.ip}`;
}

/** Lo que hay que activar en la tele de cada marca antes/para emparejar. */
export function platformGuide(brand: TvBrand): string {
  if (brand === 'lg') {
    return (
      'En la LG: déjala encendida y en la misma wifi. Al conectar saldrá un aviso para aceptar ' +
      'Asistenta con el mando (es el emparejamiento). El modo desarrollador solo hace falta para ' +
      'funciones extra (captura de pantalla, Glasshouse), no para encender, volumen, canales y apps.'
    );
  }
  if (brand === 'samsung') {
    return (
      'En la Samsung: al conectar saldrá un aviso «Permitir»; acéptalo con el mando. Si no sale, ' +
      'activa Ajustes > General > Gestor de dispositivos externos > Gestor de conexión de dispositivos.'
    );
  }
  if (brand === 'roku') {
    return (
      'En el Roku no hay que emparejar: solo activa Ajustes > Sistema > Ajustes avanzados > ' +
      'Control por apps móviles > Acceso a la red.'
    );
  }
  return (
    'En la Sony Bravia: activa Ajustes > Red > Home network setup > IP control y pon una clave PSK. ' +
    'Luego ejecuta `pa tv setup-sony <ip>` con esa clave.'
  );
}

/** Pista honesta sobre el modo desarrollador de webOS (solo para funciones avanzadas). */
export const LG_DEVELOPER_MODE_HINT =
  'Para captura de pantalla o Glasshouse en una LG hace falta el modo desarrollador: instala la app ' +
  '«Developer Mode» de LG, inicia sesión y deja la tele con ese modo activo.';

/** Ayuda concreta según el fallo de emparejamiento, en castellano. */
export function pairingErrorHint(detail: string, brand: TvBrand): string {
  const d = detail.toLowerCase();
  if (/no respondio|no respondió|timeout|timed out|agot|no ha respondido/.test(d)) {
    return brand === 'lg'
      ? 'No llegó la confirmación. Vuelve a intentarlo y pulsa «Aceptar/Permitir» en la tele con el mando. ' +
          LG_DEVELOPER_MODE_HINT
      : 'La tele no contestó a tiempo. Comprueba que está encendida y en la misma wifi, y repite.';
  }
  if (/rechaz|denied|401|403|insufficient|not permitted/.test(d)) {
    return (
      'La tele ha rechazado el emparejamiento. En la LG, borra Asistenta de la lista de dispositivos ' +
      'conectados y vuelve a emparejar; en la Samsung, pulsa «Permitir» cuando salga el aviso.'
    );
  }
  if (
    /econnrefused|enotfound|ehostunreach|enetunreach|no se pudo conectar|unreachable|failed to connect/.test(
      d,
    )
  ) {
    return (
      'No llego a la tele. Comprueba que está encendida, en la misma wifi que el PC (no la de invitados) ' +
      'y que el firewall de Windows no bloquea Node.js en redes privadas ' +
      '(puertos 3000/3001 en LG, 8001/8002 en Samsung, 8060 en Roku).'
    );
  }
  return (
    'Comprueba que la tele está encendida y en la misma wifi que el PC; si sigue, dame su IP a mano ' +
    'o revisa el firewall de Windows en redes privadas.'
  );
}

/** Mensaje cuando no se ve ninguna tele encendida. */
export function noTvFoundMessage(): string {
  return [
    'No veo ninguna tele LG (ni Samsung, Roku o Sony) encendida en esta red.',
    '- Comprueba que la tele está encendida y en la misma wifi que el PC (no la red de invitados).',
    '- En Windows, permite Node.js en redes privadas (Firewall) y que la wifi sea de tipo «Privada».',
    '- Si la tele está en otra red o el router corta el descubrimiento, dame su IP: pa tv setup <ip> (LG), pa tv setup-samsung <ip> o pa tv setup-roku <ip>.',
    '- En una LG, el primer emparejamiento saca un aviso en pantalla: acéptalo con el mando.',
  ].join('\n');
}

/** Comando exacto para emparejar/guardar una tele descubierta. */
export function setupCommandFor(tv: DiscoveredTv): string {
  if (tv.brand === 'roku') return `pa tv setup-roku ${tv.ip}`;
  if (tv.brand === 'samsung') return `pa tv setup-samsung ${tv.ip}`;
  if (tv.brand === 'sony') return `pa tv setup-sony ${tv.ip}`;
  return `pa tv setup ${tv.ip}`;
}

function labelOf(tv: KnownTv): string {
  const name = tv.name?.trim();
  return `${BRAND_LABEL[tv.brand ?? 'lg']}${name ? ` «${name}»` : ''} (${tv.host})`;
}

function connectedMessage(tv: KnownTv): string {
  const parts = [`Ya está conectada la tele ${labelOf(tv)}.`];
  if (tv.brand === 'lg') {
    parts.push(
      'Prueba a decir «enciende la tele», «abre Netflix», «baja el volumen» o «¿qué está viendo?».',
    );
    if (!tv.mac) {
      parts.push(
        'Para encenderla cuando esté apagada del todo, activa en la tele «Encender con Wi-Fi» y guarda ' +
          'su MAC con `pa tv mac auto` (con la tele encendida).',
      );
    }
  } else {
    parts.push(
      'Puedes pedirle órdenes en palabras («baja el volumen», «abre Netflix», «apaga la tele») o decir «conéctate a la TV» cuando cambies de red.',
    );
  }
  return parts.join(' ');
}

function multipleMessage(found: readonly DiscoveredTv[], fresh: readonly DiscoveredTv[]): string {
  const lines = ['He encontrado varias teles encendidas en esta red:'];
  for (const tv of found) lines.push(`  · ${describeDiscovered(tv)}`);
  if (fresh.length > 0) {
    lines.push('Elige una (se empareja sola) con:');
    for (const tv of fresh) lines.push(`  ${setupCommandFor(tv)}`);
  } else {
    lines.push('Ya están emparejadas todas; elige la activa con: pa tv usar <ip|nombre>');
  }
  return lines.join('\n');
}

function sonyNeedsPskMessage(tv: DiscoveredTv): string {
  return (
    `He encontrado ${describeDiscovered(tv)}, una Sony Bravia. Para controlarla necesito su clave PSK: ` +
    'actívala en la tele en Ajustes > Red > Home network setup > IP control, copia la clave y ejecuta ' +
    `\`pa tv setup-sony ${tv.ip}\`.\nDespués podrás usar «pa tv sony estado|volumen|apaga».`
  );
}

function pairingFailedMessage(tv: DiscoveredTv, err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return [
    `No he podido conectar con ${describeDiscovered(tv)}.`,
    pairingErrorHint(detail, tv.brand),
    `Detalle: ${detail}`,
  ].join('\n');
}

async function defaultVault(): Promise<SetupVault> {
  const { vaultGet, vaultSet, vaultSetMany } = await import('../vault.js');
  return { vaultGet, vaultSet, vaultSetMany };
}

/** Registro efectivo (tv:tvs + la tele de las claves sueltas), sin escribir nada. */
async function effectiveKnown(v: SetupVault): Promise<KnownTv[]> {
  return withLegacyTv(parseRegistry(await v.vaultGet(TV_REGISTRY_KEY)), {
    host: await v.vaultGet(TV_HOST_KEY),
    clientKey: await v.vaultGet(TV_CLIENT_KEY),
    secure: await v.vaultGet(TV_SECURE_KEY),
    mac: await v.vaultGet(TV_MAC_KEY),
    brand: await v.vaultGet(TV_ACTIVE_BRAND),
  });
}

/** MAC de la tele LG desde connectionmanager/getinfo (cable primero, luego wifi). */
export function macFromLgInfo(info: unknown): string | null {
  const rec = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const root = rec(info);
  for (const key of ['wiredInfo', 'wifiInfo']) {
    const raw = rec(root[key]).macAddress;
    if (typeof raw !== 'string') continue;
    try {
      return validateTvMac(raw).mac;
    } catch {
      // MAC ausente, basura o imposible: probar la siguiente interfaz.
    }
  }
  return null;
}

async function defaultReadLgMac(
  host: string,
  clientKey: string,
  secure: boolean,
): Promise<string | null> {
  try {
    const info = await tvRequest(
      host,
      clientKey,
      'com.webos.service.connectionmanager/getinfo',
      {},
      { allowPlaintext: !secure },
    );
    return macFromLgInfo(info);
  } catch {
    return null;
  }
}

async function connectLg(pick: DiscoveredTv, deps: TvSetupDeps, now: () => Date): Promise<KnownTv> {
  const pair =
    deps.pairLg ??
    ((host: string) => pairTv(host, { allowPlaintext: deps.allowPlaintext ?? false }));
  const { clientKey, secure } = await pair(pick.ip);
  const mac = await (deps.readLgMac ?? defaultReadLgMac)(pick.ip, clientKey, secure);
  return {
    host: pick.ip,
    brand: 'lg',
    clientKey,
    secure: secure ? '1' : '0',
    ...(pick.name ? { name: pick.name } : {}),
    ...(pick.model ? { model: pick.model } : {}),
    ...(pick.uuid ? { uuid: pick.uuid } : {}),
    ...(mac ? { mac } : {}),
    pairedAt: now().toISOString(),
  };
}

async function connectRoku(
  pick: DiscoveredTv,
  deps: TvSetupDeps,
  now: () => Date,
): Promise<KnownTv> {
  const info = await (deps.rokuInfo ?? ((host: string) => rokuDeviceInfo(host)))(pick.ip);
  return {
    host: pick.ip,
    brand: 'roku',
    clientKey: '',
    secure: '1',
    ...((info.name ?? pick.name) ? { name: (info.name ?? pick.name) as string } : {}),
    ...((info.model ?? pick.model) ? { model: (info.model ?? pick.model) as string } : {}),
    ...(info.serial ? { uuid: `roku-${info.serial.toLowerCase()}` } : {}),
    ...(info.mac ? { mac: info.mac } : {}),
    pairedAt: now().toISOString(),
  };
}

async function defaultPairSamsung(
  host: string,
): Promise<{
  token?: string;
  info: { name?: string; model?: string; mac?: string; tokenAuth?: boolean };
}> {
  const info = await samsungDeviceInfo(host);
  const token = await samsungSend({ host, secure: info.tokenAuth }, [], {
    connectTimeoutMs: SAMSUNG_PAIR_TIMEOUT_MS,
  });
  return { token, info };
}

async function connectSamsung(
  pick: DiscoveredTv,
  deps: TvSetupDeps,
  now: () => Date,
): Promise<KnownTv> {
  const { token, info } = await (deps.pairSamsung ?? defaultPairSamsung)(pick.ip);
  return {
    host: pick.ip,
    brand: 'samsung',
    clientKey: token ?? '',
    secure: info.tokenAuth ? '1' : '0',
    ...((info.name ?? pick.name) ? { name: (info.name ?? pick.name) as string } : {}),
    ...((info.model ?? pick.model) ? { model: (info.model ?? pick.model) as string } : {}),
    ...(info.mac ? { mac: info.mac } : {}),
    pairedAt: now().toISOString(),
  };
}

async function persistConnected(v: SetupVault, tv: KnownTv): Promise<void> {
  const known = await effectiveKnown(v);
  const entries: Record<string, string> = {
    [TV_HOST_KEY]: tv.host,
    [TV_ACTIVE_BRAND]: tv.brand ?? 'lg',
    ...(tv.brand === 'lg' ? { [TV_CLIENT_KEY]: tv.clientKey, [TV_SECURE_KEY]: tv.secure } : {}),
    ...(tv.mac ? { [TV_MAC_KEY]: tv.mac } : {}),
  };
  await v.vaultSetMany(entries);
  await v.vaultSet(TV_REGISTRY_KEY, registryToJson(upsertTv(known, tv)));
}

/** Activa una tele ya guardada sin volver a emparejar. */
async function activateKnown(v: SetupVault, tv: KnownTv): Promise<void> {
  await v.vaultSetMany({
    [TV_HOST_KEY]: tv.host,
    [TV_ACTIVE_BRAND]: tv.brand ?? 'lg',
    ...(tv.brand === 'lg' ? { [TV_CLIENT_KEY]: tv.clientKey, [TV_SECURE_KEY]: tv.secure } : {}),
    ...(tv.mac ? { [TV_MAC_KEY]: tv.mac } : {}),
  });
}

/**
 * Descubre, elige (si hay una sola) y conecta la tele. Escribe en el vault solo
 * cuando hay una tele clara y, si hace falta, el emparejamiento sale bien.
 */
export async function runTvConnectionSetup(deps: TvSetupDeps = {}): Promise<TvSetupResult> {
  const out = deps.out ?? (() => {});
  const now = deps.now ?? (() => new Date());
  const vault = deps.vault ?? (await defaultVault());
  const discover = deps.discover ?? (() => discoverWebOsTvs());

  out('Buscando teles en la red (unos 3 segundos)...\n');
  let found: DiscoveredTv[] = [];
  try {
    found = await discover();
  } catch {
    found = [];
  }
  if (found.length === 0) {
    return { status: 'none', found, message: noTvFoundMessage() };
  }

  let known: KnownTv[];
  try {
    known = deps.known ? [...deps.known] : await effectiveKnown(vault);
  } catch (err) {
    // Sin almacén de claves no se puede guardar la tele: mejor no emparejar a
    // ciegas y decir qué falta (p. ej. `pa vault init`).
    return {
      status: 'none',
      found,
      message:
        `He visto alguna tele, pero no puedo leer la configuración local de Asistenta: ` +
        `${err instanceof Error ? err.message : String(err)} ` +
        'Configúrala primero (instalar.bat, «Configurar Asistenta» o `pa vault init`) y repite `pa tv setup`.',
    };
  }
  const fresh = found.filter((tv) => !findTv(known, tv.ip));

  // Auto-selección: una sola tele nueva (o una sola en total) va sola.
  let pick: DiscoveredTv | undefined;
  if (fresh.length === 1) pick = fresh[0];
  else if (fresh.length === 0 && found.length === 1) pick = found[0];
  if (!pick) {
    return { status: 'multiple', found, message: multipleMessage(found, fresh) };
  }

  // Ya estaba emparejada (otra red, IP nueva...): solo se activa, cero pairing.
  const knownPick = findTv(known, pick.ip);
  if (knownPick) {
    await activateKnown(vault, knownPick);
    return {
      status: 'connected',
      found,
      tv: knownPick,
      host: knownPick.host,
      ...(knownPick.brand ? { brand: knownPick.brand } : {}),
      message: connectedMessage(knownPick),
    };
  }

  out(`He encontrado ${describeDiscovered(pick)}.\n`);
  if (pick.brand !== 'roku') out(`${platformGuide(pick.brand)}\n`);

  if (pick.brand === 'sony') {
    return {
      status: 'needs-input',
      found,
      host: pick.ip,
      brand: 'sony',
      message: sonyNeedsPskMessage(pick),
    };
  }

  try {
    let tv: KnownTv;
    if (pick.brand === 'lg') tv = await connectLg(pick, deps, now);
    else if (pick.brand === 'samsung') tv = await connectSamsung(pick, deps, now);
    else tv = await connectRoku(pick, deps, now);

    await persistConnected(vault, tv);
    out(`${connectedMessage(tv)}\n`);
    return {
      status: 'connected',
      found,
      tv,
      host: tv.host,
      ...(tv.brand ? { brand: tv.brand } : {}),
      message: connectedMessage(tv),
    };
  } catch (err) {
    return {
      status: 'failed',
      found,
      host: pick.ip,
      brand: pick.brand,
      message: pairingFailedMessage(pick, err),
    };
  }
}
