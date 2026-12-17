/**
 * Marco de conectores OAuth de solo lectura (Gmail, Calendar, Drive) y mensajería.
 *
 * Todo este marco vive tras `PA_CONECTORES_OAUTH=1`, apagado por defecto y con valor
 * exacto (es un interruptor de seguridad: «sí»/«true» NO lo encienden, como
 * PA_CORREO_CANAL). Con el flag apagado ninguna función de aquí toca la red ni la
 * bóveda más allá de decir que está apagado: ni se activa ninguna cuenta ni se pide
 * ninguna credencial. Encenderlo tampoco conecta nada por sí solo: hace falta además
 * el consentimiento OAuth del dueño, solo para los conectores elegidos
 * (un permiso de lectura por conector, nunca escritura).
 *
 * Qué NO hace este marco:
 * - No sustituye los caminos ya vivos (Google Calendar/Drive de src/google, correo
 *   IMAP/SMTP, /conexiones): los ordena bajo un mismo estado y añade el que faltaba,
 *   Gmail por API con `gmail.readonly` (antes: scope definido y muerto, y la única
 *   vía era una contraseña de aplicación, que no es de solo lectura).
 * - No escribe nada en ningún proveedor: la puerta `exigirSoloLectura` rechaza
 *   métodos y scopes de escritura aunque el token concedido los trajera.
 * - Mensajería: no es OAuth y no se finge un conector: los canales y su
 *   estado viven en la tabla única `src/channels/capabilities.ts`
 *   (Telegram real; correo/WhatsApp/Signal tras su flag exacto, apagados).
 *   Este marco solo lo dice; la ficha de mensajería de conexiones/reales
 *   lee metadatos de esos mismos canales, sin lista propia.
 *
 * Dueño único (ronda 3): todo conector vive en `src/conexiones/` —fichas
 * (ficha.ts, dueño de los ids), catálogo real (reales.ts) y este marco
 * OAuth—; el antiguo `src/conectores/` ya no existe. Los dos flags se
 * quedan separados a propósito: PA_CONECTORES_OAUTH abre el consentimiento
 * Google readonly y PA_CONECTORES_REALES la lectura Drive/mensajería por
 * ficha; fundirlos encendería una cosa al encender la otra.
 *
 * Los tokens nunca salen de aquí ni aparecen en estados, errores o textos: el estado
 * solo dice conectado/falta qué, sin valores.
 */
import {
  faltaPermiso,
  GOOGLE_KEYS,
  GOOGLE_SCOPES,
  GoogleAuth,
  type GoogleDeps,
  type GooglePermiso,
  tienePermiso,
} from '../google/oauth.js';
import { buscarDrive, buscarEventos, leerDrive } from '../google/workspace.js';
import type { Conector } from './ficha.js';

/** Interruptor del marco. Solo el valor exacto «1» lo enciende. */
export const FLAG_CONECTORES = 'PA_CONECTORES_OAUTH';

export function conectoresEncendidos(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[FLAG_CONECTORES] === '1';
}

/** Ids del marco: los de ficha.ts menos GitHub (no es OAuth de Google). */
export type ConectorId = Exclude<Conector, 'github'>;

export interface DescriptorConector {
  id: ConectorId;
  nombre: string;
  /** Qué puede leer, en una frase para el dueño. */
  lee: string;
  /** Scopes OAuth exactos que se pedirían (solo lectura). Vacío = no es OAuth. */
  scopes: readonly string[];
  /** API que el dueño debe habilitar en su proyecto de Google Cloud, si aplica. */
  apiGoogle?: string;
  /** Lo que el dueño tiene que autorizar/hacer él, paso a paso. Sin credenciales en chat. */
  autorizacion: readonly string[];
}

const AUTORIZACION_GOOGLE_COMUN = [
  'En Google Cloud (console.cloud.google.com), en tu proyecto «Asistenta»: habilita la API indicada abajo.',
  'Pantalla de consentimiento OAuth en producción («Publicar app»); si queda «en prueba», Google corta el permiso cada 7 días.',
  'Cliente OAuth tipo «App de escritorio» ya creado (docs/google.md): el JSON se pasa una vez en el PC con «pa google importar <ruta>», nunca por el chat.',
  'En el PC, con PA_CONECTORES_OAUTH=1 en el .env, acepta en el navegador SOLO los permisos de lectura elegidos.',
  'Para revocar: «pa google desconectar» o myaccount.google.com/permissions; y apaga PA_CONECTORES_OAUTH.',
] as const;

export const CATALOGO_OAUTH: readonly DescriptorConector[] = [
  {
    id: 'gmail',
    nombre: 'Gmail (solo lectura, por API)',
    lee: 'remitente, asunto, fecha y extracto de tus correos; nunca el cuerpo completo ni adjuntos, y no puede enviar, borrar ni etiquetar',
    scopes: GOOGLE_SCOPES.gmailRead,
    apiGoogle: 'Gmail API',
    autorizacion: AUTORIZACION_GOOGLE_COMUN,
  },
  {
    id: 'calendario',
    nombre: 'Google Calendar (solo lectura)',
    lee: 'títulos y horas de tus eventos; este marco no crea, mueve ni borra eventos (eso sigue en el camino actual, con aprobación por cambio)',
    scopes: GOOGLE_SCOPES.calendar,
    apiGoogle: 'Google Calendar API',
    autorizacion: AUTORIZACION_GOOGLE_COMUN,
  },
  {
    id: 'drive',
    nombre: 'Google Drive (solo lectura)',
    lee: 'buscar archivos y leer documentos/hojas/presentaciones/texto; no sube, comparte ni borra',
    scopes: GOOGLE_SCOPES.drive,
    apiGoogle: 'Google Drive API',
    autorizacion: AUTORIZACION_GOOGLE_COMUN,
  },
  {
    id: 'mensajeria',
    nombre: 'Mensajería (canales del gateway; no es OAuth)',
    lee: 'los canales y su estado están en la tabla única de mensajería (Telegram real; correo, WhatsApp y Signal tras su flag exacto, apagados por defecto y sin cuenta enlazada)',
    scopes: [],
    autorizacion: [
      'Telegram canal principal: nada nuevo que autorizar (bot y chat del dueño ya configurados). Ficha de metadatos: bot dedicado de BotFather (0 €) + PA_CONECTORES_REALES=1 + pa conexiones conectar mensajeria.',
      'Correo-canal (opcional): PA_CORREO_CANAL=1 más PA_CORREO_CANAL_REMITENTES con tus remitentes y DKIM pass; pasos en docs/correo-canal.md. Nunca aprobaciones por correo.',
      'WhatsApp/Signal: adaptador tras PA_WHATSAPP_CANAL/PA_SIGNAL_CANAL=1 exacto más la cuenta/puente de Nicolás (docs/mensajeria.md); sin eso no se toca ninguna cuenta.',
    ],
  },
];

export function descriptor(id: ConectorId): DescriptorConector {
  const d = CATALOGO_OAUTH.find((c) => c.id === id);
  if (!d) throw new Error(`Conector desconocido: ${id}`);
  return d;
}

/**
 * Scopes del consentimiento de UN conector: solo los suyos, readonly.
 * Pedir Gmail no arrastra Calendar/Drive/contactos ni escritura de calendario
 * (el «marcar todas las casillas» de antes).
 */
export function scopesConsentimiento(id: ConectorId): string[] {
  return [...descriptor(id).scopes];
}

/** Un scope es de solo lectura si termina en `.readonly` (o es el de eventos de lectura). */
export function esScopeSoloLectura(scope: string): boolean {
  return scope.endsWith('.readonly');
}

const METODOS_LECTURA = new Set(['GET', 'HEAD']);

/**
 * Puerta de solo lectura del marco: aunque el token concedido trajera scopes de
 * escritura (p. ej. calendar.events del camino actual), por aquí solo salen GET/HEAD
 * y solo se aceptan scopes readonly del catálogo.
 */
export function exigirSoloLectura(o: { metodo: string; scopes?: readonly string[] }): void {
  if (!METODOS_LECTURA.has(o.metodo.toUpperCase())) {
    throw new Error(`Conectores OAuth: método ${o.metodo} prohibido, este marco es solo lectura.`);
  }
  for (const s of o.scopes ?? []) {
    if (!esScopeSoloLectura(s)) {
      throw new Error('Conectores OAuth: scope de escritura prohibido en este marco.');
    }
  }
}

export class ConectoresApagadosError extends Error {
  constructor() {
    super(
      `Los conectores OAuth están apagados. Para encenderlos: ${FLAG_CONECTORES}=1 en el .env y reiniciar. Nada se ha conectado ni se ha pedido ninguna credencial.`,
    );
    this.name = 'ConectoresApagadosError';
  }
}

/** Lanza si el flag está apagado. Primera línea de toda operación del marco. */
export function exigirEncendidos(env: NodeJS.ProcessEnv = process.env): void {
  if (!conectoresEncendidos(env)) throw new ConectoresApagadosError();
}

export type EstadoConector =
  | 'apagado'
  | 'sin_cliente'
  | 'sin_consentimiento'
  | 'falta_scope'
  | 'conectado'
  | 'no_oauth';

export interface Estado {
  id: ConectorId;
  estado: EstadoConector;
  /** Siguiente paso exacto para el dueño, sin valores ni secretos. */
  siguientePaso: string;
}

const PERMISO_DE: Record<Exclude<ConectorId, 'mensajeria'>, GooglePermiso> = {
  gmail: 'gmail',
  calendario: 'calendar',
  drive: 'drive',
};

export interface MarcoDeps extends GoogleDeps {
  env?: NodeJS.ProcessEnv;
}

/**
 * Estado de cada conector sin tocar la red y sin mostrar valores: solo mira el flag
 * y qué claves existen en la bóveda (cliente/refresh/scopes concedidos).
 */
export async function estadoConectores(deps: MarcoDeps): Promise<Estado[]> {
  const env = deps.env ?? process.env;
  if (!conectoresEncendidos(env)) {
    return CATALOGO_OAUTH.map((c) => ({
      id: c.id,
      estado: 'apagado' as const,
      siguientePaso: `Pon ${FLAG_CONECTORES}=1 en el .env y reinicia; después autoriza solo este conector (docs/conectores-oauth.md).`,
    }));
  }
  const auth = new GoogleAuth(deps);
  const [clientId, clientSecret, conectado, concedidos] = await Promise.all([
    deps.vault.get(GOOGLE_KEYS.clientId),
    deps.vault.get(GOOGLE_KEYS.clientSecret),
    auth.connected(),
    auth.scopes(),
  ]);
  return CATALOGO_OAUTH.map((c): Estado => {
    if (c.id === 'mensajeria') {
      return {
        id: c.id,
        estado: 'no_oauth',
        siguientePaso:
          'Telegram ya funciona; correo/WhatsApp/Signal solo con su flag exacto y su cuenta (docs/mensajeria.md).',
      };
    }
    if (!clientId || !clientSecret) {
      return {
        id: c.id,
        estado: 'sin_cliente',
        siguientePaso:
          'Crea tu cliente OAuth «App de escritorio» y pásalo en el PC: pa google importar <ruta del JSON> (docs/google.md). Nunca por el chat.',
      };
    }
    if (!conectado) {
      return {
        id: c.id,
        estado: 'sin_consentimiento',
        siguientePaso: `Habilita «${c.apiGoogle}» en tu proyecto de Google Cloud. En el PC: pa conexiones oauth conectar ${c.id} (docs/conectores-oauth.md).`,
      };
    }
    if (!tienePermiso(concedidos, PERMISO_DE[c.id])) {
      return {
        id: c.id,
        estado: 'falta_scope',
        siguientePaso: faltaPermiso(PERMISO_DE[c.id], true),
      };
    }
    return {
      id: c.id,
      estado: 'conectado',
      siguientePaso: 'Nada: conectado en solo lectura. Revocar: pa google desconectar.',
    };
  });
}

/** Texto de estado + qué autorizar, para `pa conexiones oauth` y el informe. Sin secretos. */
export async function textoEstadoConectores(deps: MarcoDeps): Promise<string> {
  const estados = await estadoConectores(deps);
  const lineas = [
    conectoresEncendidos(deps.env ?? process.env)
      ? `Conectores OAuth (${FLAG_CONECTORES}=1, solo lectura):`
      : `Conectores OAuth apagados (${FLAG_CONECTORES} sin poner a 1; nada conectado por este marco):`,
  ];
  for (const e of estados) {
    const d = descriptor(e.id);
    const scopes = d.scopes.length ? ` · scope: ${d.scopes.join(' ')}` : '';
    lineas.push(`• ${d.nombre} — ${e.estado}${scopes}`);
    lineas.push(`  Lee: ${d.lee}.`);
    lineas.push(`  Siguiente paso: ${e.siguientePaso}`);
  }
  return lineas.join('\n');
}

/**
 * Consentimiento del conector comprobado antes de delegar: sin conectar o sin
 * su scope, el paso exacto es el de ese conector («pa conexiones oauth
 * conectar calendario|drive», solo esa casilla), no el «todas las casillas»
 * del camino /google. No toca la red: solo mira la bóveda.
 */
async function exigirConsentimiento(deps: MarcoDeps, id: 'calendario' | 'drive'): Promise<void> {
  const permiso = PERMISO_DE[id];
  const auth = new GoogleAuth(deps);
  if (!(await auth.connected())) {
    throw new Error(
      `Google no está conectado para ${descriptor(id).nombre}. En el PC, con ${FLAG_CONECTORES}=1: pa conexiones oauth conectar ${id}, y acepta solo su casilla. Pasos en docs/conectores-oauth.md.`,
    );
  }
  if (!tienePermiso(await auth.scopes(), permiso)) throw new Error(faltaPermiso(permiso, true));
}

/**
 * Lecturas Calendar/Drive por el marco: flag + scope readonly comprobados antes de
 * delegar en los clientes ya vivos de src/google/workspace.ts (que vuelven a
 * comprobar permiso y host). Con el flag apagado no se toca red ni bóveda.
 */
export async function leerCalendarioOAuth(deps: MarcoDeps, texto?: string): Promise<string> {
  exigirEncendidos(deps.env);
  exigirSoloLectura({ metodo: 'GET', scopes: scopesConsentimiento('calendario') });
  await exigirConsentimiento(deps, 'calendario');
  return buscarEventos(deps, { texto });
}

export async function buscarDriveOAuth(deps: MarcoDeps, texto: string): Promise<string> {
  exigirEncendidos(deps.env);
  exigirSoloLectura({ metodo: 'GET', scopes: scopesConsentimiento('drive') });
  await exigirConsentimiento(deps, 'drive');
  return buscarDrive(deps, texto);
}

export async function leerDriveOAuth(deps: MarcoDeps, id: string): Promise<string> {
  exigirEncendidos(deps.env);
  exigirSoloLectura({ metodo: 'GET', scopes: scopesConsentimiento('drive') });
  await exigirConsentimiento(deps, 'drive');
  return leerDrive(deps, id);
}
