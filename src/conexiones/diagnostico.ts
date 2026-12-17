/**
 * Diagnóstico de conectores en un paso: para cada cuenta, qué hay, qué falta
 * y el ÚNICO paso siguiente exacto para dejarla conectada (o por qué no se
 * puede). Sin red, sin tokens y sin activar nada: leer fichas y flags basta.
 *
 * La idea contra el «¿y ahora qué?» de un catálogo: nunca una lista de
 * opciones, siempre una frase accionable por conector — el comando exacto
 * en el PC, el flag exacto que falta, o «ya está, no hay que hacer nada».
 * Conectar sigue exigiendo el flujo manual con confirmación de Nico; esto
 * solo dice cuál es ese flujo, en orden.
 */
import { CONECTORES, type Conector, type Ficha, type RegistroConexiones } from './ficha.js';
import { conectoresRealesActivos } from './flag.js';
import { conectoresEncendidos } from './oauth-marco.js';

export type Semaforo = 'conectado' | 'listo' | 'falta_flag' | 'falta_cuenta' | 'revisar';

export interface DiagnosticoConector {
  conector: Conector;
  nombre: string;
  semaforo: Semaforo;
  /** Qué hay ahora, en una frase. Nunca un secreto ni contenido de terceros. */
  estado: string;
  /** El único paso siguiente; null si ya está conectado y no hay nada que hacer. */
  paso: string | null;
  /** Qué se podrá leer cuando esté conectado (solo lectura, metadatos). */
  lee: string;
}

interface FichaGuia {
  nombre: string;
  lee: string;
  /** Flags que deben valer 1 para que este conector funcione (Drive pide los dos). */
  flags: readonly string[];
  /** Comando exacto de conexión en el PC (el token se pide sin eco allí). */
  comando: string;
  /** Qué cuenta/credencial hace falta y su coste, antes de ejecutar el comando. */
  necesita: string;
}

const GUIA: Record<Conector, FichaGuia> = {
  github: {
    nombre: 'GitHub',
    lee: 'número, título, estado y fecha de las PR abiertas de los repos elegidos',
    flags: [],
    comando: 'pa conexiones conectar github dueño/repo',
    necesita:
      'un token fine-grained tuyo, solo lectura y solo de los repos que elijas (0 €); se pide sin eco en el PC, nunca por chat',
  },
  gmail: {
    nombre: 'Gmail',
    lee: 'remitente, asunto y fecha (cabeceras, solo bajo petición; nunca el cuerpo)',
    flags: [],
    comando: 'pa conexiones conectar gmail tu@gmail.com',
    necesita:
      'una contraseña de aplicación de tu cuenta de Google (0 €); se pide sin eco en el PC, nunca por chat. Alternativa solo-lectura por API: PA_CONECTORES_OAUTH=1 y «pa conexiones oauth conectar gmail» (gmail.readonly)',
  },
  calendario: {
    nombre: 'Calendario',
    lee: 'título y horas de los próximos eventos',
    flags: ['PA_CONECTORES_OAUTH'],
    comando: 'pa conexiones oauth conectar calendario',
    necesita:
      'tu cuenta de Google y aceptar SOLO la casilla de Calendario (scope calendar.readonly, 0 €)',
  },
  drive: {
    nombre: 'Drive',
    lee: 'nombre, tipo, fecha y tamaño de archivos (sin descargar contenido)',
    flags: ['PA_CONECTORES_OAUTH', 'PA_CONECTORES_REALES'],
    comando: 'pa conexiones oauth conectar drive',
    necesita:
      'tu cuenta de Google y aceptar SOLO la casilla de Drive (scope drive.readonly, 0 €); la lectura además pide PA_CONECTORES_REALES=1',
  },
  mensajeria: {
    nombre: 'Mensajería',
    lee: 'canal, chat y fecha (sin texto de los mensajes)',
    flags: ['PA_CONECTORES_REALES'],
    comando: 'pa conexiones conectar mensajeria',
    necesita:
      'un bot de Telegram dedicado creado con BotFather (0 €, distinto del canal principal); WhatsApp oficial es de empresa y de pago, no se activa por esta ficha',
  },
};

function flagActivo(nombre: string, env: Record<string, string | undefined>): boolean {
  return nombre === 'PA_CONECTORES_REALES' ? conectoresRealesActivos(env) : env[nombre] === '1';
}

/**
 * La ficha local no es el consentimiento vigente. En particular, Gmail por API
 * usa la bóveda de Google, no la ficha IMAP ni la búsqueda unificada. La vista
 * pasiva no abre la bóveda, no reautoriza ni prueba la cuenta en segundo plano.
 */
export function estadoFichaLocal(
  f: Ficha,
  env: Record<string, string | undefined> = process.env,
): Ficha['estado'] | 'apagado' | 'sin_verificar' {
  if (f.estado !== 'conectada') return f.estado;
  if (f.vinculada && !conectoresEncendidos(env)) return 'apagado';
  if ((f.conector === 'drive' || f.conector === 'mensajeria') && !conectoresRealesActivos(env))
    return 'apagado';
  return f.vinculada && f.conector === 'gmail' ? 'sin_verificar' : f.estado;
}

/**
 * Un diagnóstico por conector del catálogo, en el orden del catálogo.
 * La mejor ficha manda: conectada > pendiente > caducada > revocada.
 * `fuenteMensajeria` solo es true si el daemon inyectó la fuente de metadatos;
 * sin ella, mensajería nunca sale verde aunque haya ficha y flag.
 */
export function diagnosticarConexiones(
  registro: RegistroConexiones,
  env: Record<string, string | undefined> = process.env,
  // La fuente de mensajería ya va inyectada (bot dedicado de Telegram en
  // conexiones_leer); opts solo permite declarar lo contrario en pruebas.
  opts: { fuenteMensajeria?: boolean } = { fuenteMensajeria: true },
): DiagnosticoConector[] {
  const fichas = registro.listar();
  return CONECTORES.map((conector) => {
    const guia = GUIA[conector];
    const propias = fichas.filter((f) => f.conector === conector);
    const base = { conector, nombre: guia.nombre, lee: guia.lee };
    const faltan = guia.flags.filter((f) => !flagActivo(f, env));
    const pasoFlags = faltan.map((f) => `${f}=1`).join(' y ');
    // Como buscarUnificado, preferir una ficha IMAP activa si coexiste con OAuth.
    const conectada =
      propias.find((f) => f.estado === 'conectada' && !f.vinculada) ??
      propias.find((f) => f.estado === 'conectada');
    if (conectada) {
      if (conector === 'gmail' && conectada.vinculada) {
        const apagada = estadoFichaLocal(conectada, env) === 'apagado';
        return {
          ...base,
          lee: 'remitente, asunto, fecha y extracto, solo si lo pides por la API de Gmail',
          semaforo: apagada ? 'falta_flag' : 'revisar',
          estado: apagada
            ? 'ficha guardada, pero la lectura por OAuth está apagada.'
            : 'ficha guardada, permiso de Google sin verificar.',
          paso: apagada
            ? 'Para usarla, pon PA_CONECTORES_OAUTH=1 en el .env del PC y reinicia Asistenta.'
            : 'Comprueba el permiso guardado en el PC con «pa conexiones oauth».',
        };
      }
      const donde = conectada.cuenta ? ` (${conectada.cuenta})` : '';
      const recursos =
        conectada.recursos.length > 0 ? `, solo: ${conectada.recursos.join(', ')}` : '';
      if (faltan.length > 0) {
        return {
          ...base,
          semaforo: 'falta_flag' as const,
          estado: `conectada${donde}, pero apagada: ${faltan.join(' y ')} no vale 1 y no se lee nada.`,
          paso: `Pon ${pasoFlags} en el .env del PC y reinicia Asistenta. Nada más: la cuenta ya está conectada.`,
        };
      }
      if (conector === 'mensajeria' && !opts.fuenteMensajeria) {
        return {
          ...base,
          semaforo: 'revisar' as const,
          estado: `conectada${donde}, pero sin fuente inyectada en el daemon: no se lee nada todavía.`,
          paso: 'Nada que hacer tú: falta cablear la fuente de metadatos; no crees un segundo bot todavía.',
        };
      }
      return {
        ...base,
        semaforo: 'conectado' as const,
        estado: `conectada${donde}, solo lectura${recursos}.`,
        paso: null,
      };
    }
    const sinBorrar = propias.find((f) => f.estado === 'revocada' && f.tokenSinBorrar);
    if (sinBorrar) {
      return {
        ...base,
        semaforo: 'revisar' as const,
        estado: 'revocada, pero el borrado del token local no se confirmó: no se lee nada.',
        paso: `Reintenta el borrado en el PC con: pa conexiones desconectar ${sinBorrar.id} --si`,
      };
    }
    const pendiente = propias.find((f) => f.estado === 'pendiente');
    const caducada = propias.find((f) => f.estado === 'caducada');
    const revocada = propias.find((f) => f.estado === 'revocada');
    if (conector === 'gmail' && !pendiente && (caducada ?? revocada)?.vinculada) {
      return {
        ...base,
        semaforo: 'revisar',
        estado: caducada
          ? 'la ficha de Gmail por OAuth ha caducado.'
          : 'ficha local revocada. El permiso de Google se gestiona por separado.',
        paso: caducada
          ? 'Reconéctala en el PC con PA_CONECTORES_OAUTH=1 y «pa conexiones oauth conectar gmail».'
          : 'Para comprobar el permiso guardado: «pa conexiones oauth».',
      };
    }
    const previo = pendiente
      ? {
          estado: 'hay una conexión a medias, pendiente de tu autorización: no se lee nada.',
          verbo: 'Termínala',
        }
      : caducada
        ? {
            estado: 'la credencial caducó o el proveedor la rechazó: no se lee nada.',
            verbo: 'Reconéctala',
          }
        : revocada
          ? { estado: 'revocada por ti: no se lee nada.', verbo: 'Vuelve a conectarla' }
          : null;
    if (faltan.length > 0) {
      return {
        ...base,
        semaforo: 'falta_flag' as const,
        estado: previo
          ? `${previo.estado} Además está apagada: ${faltan.join(' y ')} no vale 1.`
          : `sin conectar y apagada: ${faltan.join(' y ')} no vale 1.`,
        paso:
          conector === 'mensajeria' && !opts.fuenteMensajeria
            ? `Nada que hacer tú todavía (necesitas ${guia.necesita}); cuando la fuente se cablee, hará falta ${pasoFlags}.`
            : `Primero pon ${pasoFlags} en el .env del PC y reinicia; después, en el PC: ${guia.comando} ` +
              `(necesitas ${guia.necesita}).`,
      };
    }
    if (previo) {
      return {
        ...base,
        semaforo: 'revisar' as const,
        estado: previo.estado,
        paso: `${previo.verbo} en el PC con: ${guia.comando} (necesitas ${guia.necesita}).`,
      };
    }
    if (conector === 'mensajeria' && !opts.fuenteMensajeria) {
      return {
        ...base,
        semaforo: 'revisar' as const,
        estado: 'sin conectar y sin fuente inyectada en el daemon: conectar hoy no leería nada.',
        paso: `Nada que hacer tú todavía (necesitas ${guia.necesita}).`,
      };
    }
    return {
      ...base,
      semaforo: 'listo' as const,
      estado: 'sin conectar, pero lista para conectar en un paso.',
      paso: `En el PC: ${guia.comando} (necesitas ${guia.necesita}).`,
    };
  });
}

const ICONO: Record<Semaforo, string> = {
  conectado: '✓',
  listo: '→',
  falta_flag: '⏸',
  falta_cuenta: '→',
  revisar: '⚠',
};

/** Texto del diagnóstico para el panel: una línea por conector y su paso. */
export function textoDiagnostico(diagnosticos: readonly DiagnosticoConector[]): string {
  const lineas = diagnosticos.map((d) => {
    const paso = d.paso ? `\n  Paso: ${d.paso}` : '';
    return `${ICONO[d.semaforo]} ${d.nombre}: ${d.estado}${paso}\n  Leerá: ${d.lee}.`;
  });
  const conectados = diagnosticos.filter((d) => d.semaforo === 'conectado').length;
  return (
    `Diagnóstico de cuentas (${conectados}/${diagnosticos.length} conectadas y activas). ` +
    'Todo es solo lectura y nada se conecta sin tu sí en el PC:\n' +
    lineas.join('\n')
  );
}
