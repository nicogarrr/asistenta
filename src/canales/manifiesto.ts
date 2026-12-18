/**
 * Manifiesto de plugin estilo OpenClaw, pero con cimiento seguro.
 *
 * Un plugin no se carga por existir en disco: primero declara quién es, qué
 * canal (si lo hay) aporta, qué capacidades pide y con qué licencia y hash
 * viene. La validación es estricta y falla cerrada: claves desconocidas,
 * capacidades inventadas, entrypoints que escapan del paquete o transportes
 * no oficiales se rechazan antes de registrar nada.
 *
 * «No canales no oficiales como cimiento»: un canal solo entra si usa la API
 * oficial documentada del proveedor o un protocolo estándar abierto
 * (IMAP/SMTP, Matrix). Puentes que se hacen pasar por la cuenta personal del
 * usuario (WhatsApp personal, iMessage por relay, scraping de sesión…) no
 * son una base admisible, aunque un adaptador concreto pudiera funcionar.
 */

export const API_VERSION_PLUGINS = 1;

/** Capacidades que un plugin puede declarar. Lista cerrada a propósito. */
export const CAPACIDADES_PLUGIN = [
  'canal.recibir',
  'canal.enviar',
  'canal.botones',
  'canal.editar',
  'canal.media',
  'canal.aprobaciones',
  'herramientas',
  'red.saliente',
  'ficheros.leer',
  'ficheros.escribir',
  'procesos.ejecutar',
  'secretos.leer',
  'memoria.leer',
  'memoria.escribir',
] as const;
export type CapacidadPlugin = (typeof CAPACIDADES_PLUGIN)[number];

/** Capacidades que nunca se conceden sin pasar por el Gate (ver politica.ts). */
export const CAPACIDADES_CON_GATE: ReadonlySet<CapacidadPlugin> = new Set([
  'canal.enviar',
  'ficheros.escribir',
  'procesos.ejecutar',
  'secretos.leer',
  'memoria.escribir',
]);

/**
 * Canales admisibles como cimiento: API oficial del proveedor o protocolo
 * estándar. La clave es el id de canal; el valor, el transporte exigido.
 * WhatsApp solo como Cloud API de Meta (cuenta Business), nunca como cuenta
 * personal; Signal no tiene API oficial de bot, así que no entra aquí.
 */
export const CANALES_OFICIALES = {
  telegram: 'api-oficial',
  'whatsapp-cloud': 'api-oficial',
  slack: 'api-oficial',
  discord: 'api-oficial',
  correo: 'protocolo-estandar',
  matrix: 'protocolo-estandar',
  webchat: 'local',
} as const;
export type CanalOficial = keyof typeof CANALES_OFICIALES;
export type TransporteCanal = (typeof CANALES_OFICIALES)[CanalOficial];

/** Licencias aceptadas para plugins y skills de terceros (SPDX). */
export const LICENCIAS_PERMITIDAS = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MPL-2.0',
  'LGPL-3.0-only',
  'GPL-3.0-only',
  'AGPL-3.0-only',
  'Unlicense',
  'CC0-1.0',
] as const;
export type LicenciaPermitida = (typeof LICENCIAS_PERMITIDAS)[number];

export type TipoPlugin = 'canal' | 'herramienta' | 'mixto';
export type TipoPeer = 'dm' | 'grupo' | 'canal' | 'hilo';

export interface CanalDeclarado {
  id: CanalOficial;
  transporte: TransporteCanal;
  /** Documentación oficial del proveedor/protocolo (https). */
  documentacion: string;
  /** Varias cuentas del mismo canal a la vez (bindings por cuenta). */
  multicuenta: boolean;
  peers: TipoPeer[];
}

export interface ManifiestoPlugin {
  id: string;
  nombre: string;
  version: string;
  apiVersion: typeof API_VERSION_PLUGINS;
  tipo: TipoPlugin;
  descripcion: string;
  licencia: LicenciaPermitida;
  /** SHA-256 hex del paquete/entrypoint tal como se instaló. */
  sha256: string;
  /** Ruta relativa dentro del paquete; nunca escapa de él. */
  entrypoint: string;
  capacidades: CapacidadPlugin[];
  canal?: CanalDeclarado;
  /** El plugin ejecuta código de terceros: exige sandbox para activarse. */
  requiereSandbox: boolean;
}

export type ResultadoValidacion<T> = { ok: true; valor: T } | { ok: false; errores: string[] };

const CLAVES_MANIFIESTO = new Set([
  'id',
  'nombre',
  'version',
  'apiVersion',
  'tipo',
  'descripcion',
  'licencia',
  'sha256',
  'entrypoint',
  'capacidades',
  'canal',
  'requiereSandbox',
]);
const CLAVES_CANAL = new Set(['id', 'transporte', 'documentacion', 'multicuenta', 'peers']);
const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const PEERS: readonly string[] = ['dm', 'grupo', 'canal', 'hilo'];

function esObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function texto(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
}

/** Entrypoint seguro: relativo, sin `..`, sin absolutos ni URLs. */
export function entrypointSeguro(ruta: unknown): ruta is string {
  if (typeof ruta !== 'string' || ruta.length === 0 || ruta.length > 200) return false;
  if (ruta.startsWith('/') || ruta.startsWith('\\') || /^[a-z][a-z0-9+.-]*:/i.test(ruta)) {
    return false;
  }
  const partes = ruta.split(/[\\/]/);
  return partes.every((p) => p !== '' && p !== '.' && p !== '..');
}

function validarCanal(crudo: unknown, errores: string[]): CanalDeclarado | undefined {
  if (!esObjeto(crudo)) {
    errores.push('canal debe ser un objeto');
    return undefined;
  }
  for (const clave of Object.keys(crudo)) {
    if (!CLAVES_CANAL.has(clave)) errores.push(`canal.${clave} no es una clave conocida`);
  }
  const id = crudo.id;
  if (typeof id !== 'string' || !(id in CANALES_OFICIALES)) {
    errores.push(
      `canal.id «${String(id)}» no es un canal oficial admitido ` +
        `(${Object.keys(CANALES_OFICIALES).join(', ')}); ` +
        'los puentes no oficiales no son cimiento',
    );
    return undefined;
  }
  const canalId = id as CanalOficial;
  const transporteEsperado = CANALES_OFICIALES[canalId];
  if (crudo.transporte !== transporteEsperado) {
    errores.push(
      `canal.transporte debe ser «${transporteEsperado}» para ${canalId}, no «${String(crudo.transporte)}»`,
    );
  }
  let documentacion = '';
  if (typeof crudo.documentacion === 'string') {
    try {
      const url = new URL(crudo.documentacion);
      if (url.protocol !== 'https:') errores.push('canal.documentacion debe ser https');
      else documentacion = crudo.documentacion;
    } catch {
      errores.push('canal.documentacion no es una URL válida');
    }
  } else {
    errores.push('canal.documentacion es obligatoria');
  }
  if (typeof crudo.multicuenta !== 'boolean') {
    errores.push('canal.multicuenta debe ser booleano');
  }
  const peers: TipoPeer[] = [];
  if (!Array.isArray(crudo.peers) || crudo.peers.length === 0) {
    errores.push('canal.peers debe listar al menos un tipo de peer');
  } else {
    for (const peer of crudo.peers) {
      if (typeof peer !== 'string' || !PEERS.includes(peer)) {
        errores.push(`canal.peers contiene «${String(peer)}», no válido`);
      } else if (!peers.includes(peer as TipoPeer)) {
        peers.push(peer as TipoPeer);
      }
    }
  }
  if (errores.length > 0) return undefined;
  return {
    id: canalId,
    transporte: transporteEsperado,
    documentacion,
    multicuenta: crudo.multicuenta as boolean,
    peers,
  };
}

/**
 * Valida un manifiesto crudo (JSON de disco o de un registro). Devuelve todos
 * los errores de una vez para que quien instala vea el cuadro completo.
 */
export function validarManifiesto(crudo: unknown): ResultadoValidacion<ManifiestoPlugin> {
  const errores: string[] = [];
  if (!esObjeto(crudo)) return { ok: false, errores: ['el manifiesto debe ser un objeto'] };
  for (const clave of Object.keys(crudo)) {
    if (!CLAVES_MANIFIESTO.has(clave)) errores.push(`«${clave}» no es una clave conocida`);
  }
  if (typeof crudo.id !== 'string' || !ID_RE.test(crudo.id) || crudo.id.length > 64) {
    errores.push('id debe ser un slug en minúsculas (a-z, 0-9, guiones)');
  }
  if (!texto(crudo.nombre, 1, 80)) errores.push('nombre es obligatorio (1-80 caracteres)');
  if (typeof crudo.version !== 'string' || !SEMVER_RE.test(crudo.version)) {
    errores.push('version debe ser semver (x.y.z)');
  }
  if (crudo.apiVersion !== API_VERSION_PLUGINS) {
    errores.push(`apiVersion debe ser ${API_VERSION_PLUGINS}`);
  }
  if (crudo.tipo !== 'canal' && crudo.tipo !== 'herramienta' && crudo.tipo !== 'mixto') {
    errores.push('tipo debe ser canal, herramienta o mixto');
  }
  if (!texto(crudo.descripcion, 1, 300)) {
    errores.push('descripcion es obligatoria (1-300 caracteres)');
  }
  if (
    typeof crudo.licencia !== 'string' ||
    !(LICENCIAS_PERMITIDAS as readonly string[]).includes(crudo.licencia)
  ) {
    errores.push(
      `licencia «${String(crudo.licencia ?? '')}» ausente o no permitida ` +
        `(${LICENCIAS_PERMITIDAS.join(', ')})`,
    );
  }
  if (typeof crudo.sha256 !== 'string' || !SHA256_RE.test(crudo.sha256)) {
    errores.push('sha256 es obligatorio: 64 hex en minúsculas del paquete instalado');
  }
  if (!entrypointSeguro(crudo.entrypoint)) {
    errores.push('entrypoint debe ser una ruta relativa dentro del paquete, sin «..»');
  }
  const capacidades: CapacidadPlugin[] = [];
  if (!Array.isArray(crudo.capacidades) || crudo.capacidades.length === 0) {
    errores.push('capacidades debe listar al menos una capacidad');
  } else {
    for (const cap of crudo.capacidades) {
      if (typeof cap !== 'string' || !(CAPACIDADES_PLUGIN as readonly string[]).includes(cap)) {
        errores.push(`capacidad «${String(cap)}» no conocida`);
      } else if (!capacidades.includes(cap as CapacidadPlugin)) {
        capacidades.push(cap as CapacidadPlugin);
      }
    }
  }
  if (typeof crudo.requiereSandbox !== 'boolean') {
    errores.push('requiereSandbox debe ser booleano');
  }
  // Coherencia tipo/canal/capacidades: lo declarado es lo que se concede.
  const esCanal = crudo.tipo === 'canal' || crudo.tipo === 'mixto';
  let canal: CanalDeclarado | undefined;
  if (esCanal && crudo.canal === undefined) {
    errores.push(`un plugin de tipo ${String(crudo.tipo)} debe declarar su canal`);
  }
  if (!esCanal && crudo.canal !== undefined) {
    errores.push('un plugin de herramienta no declara canal; usa tipo mixto');
  }
  if (crudo.canal !== undefined) canal = validarCanal(crudo.canal, errores);
  const tieneCapCanal = capacidades.some((c) => c.startsWith('canal.'));
  if (esCanal && !capacidades.includes('canal.recibir') && !capacidades.includes('canal.enviar')) {
    errores.push('un plugin de canal debe declarar canal.recibir o canal.enviar');
  }
  if (!esCanal && tieneCapCanal) {
    errores.push('capacidades canal.* exigen tipo canal o mixto');
  }
  if (capacidades.includes('herramientas') && crudo.tipo === 'canal') {
    errores.push('la capacidad herramientas exige tipo herramienta o mixto');
  }
  if (capacidades.includes('procesos.ejecutar') && crudo.requiereSandbox !== true) {
    errores.push('procesos.ejecutar exige requiereSandbox: true');
  }
  if (errores.length > 0) return { ok: false, errores };
  const manifiesto: ManifiestoPlugin = {
    id: crudo.id as string,
    nombre: (crudo.nombre as string).trim(),
    version: crudo.version as string,
    apiVersion: API_VERSION_PLUGINS,
    tipo: crudo.tipo as TipoPlugin,
    descripcion: (crudo.descripcion as string).trim(),
    licencia: crudo.licencia as LicenciaPermitida,
    sha256: crudo.sha256 as string,
    entrypoint: crudo.entrypoint as string,
    capacidades,
    requiereSandbox: crudo.requiereSandbox as boolean,
    ...(canal ? { canal } : {}),
  };
  return { ok: true, valor: manifiesto };
}
