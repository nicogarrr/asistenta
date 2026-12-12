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
import { CONECTORES, type Conector, type RegistroConexiones } from './ficha.js';
import { conectoresRealesActivos } from './flag.js';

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
  /** Flag que debe valer 1 para que este conector funcione; null si no pide. */
  flag: string | null;
  /** Comando exacto de conexión en el PC (el token se pide sin eco allí). */
  comando: string;
  /** Qué cuenta/credencial hace falta y su coste, antes de ejecutar el comando. */
  necesita: string;
}

const GUIA: Record<Conector, FichaGuia> = {
  github: {
    nombre: 'GitHub',
    lee: 'número, título, estado y fecha de las PR abiertas de los repos elegidos',
    flag: null,
    comando: 'pa conexiones conectar github dueño/repo',
    necesita:
      'un token fine-grained tuyo, solo lectura y solo de los repos que elijas (0 €); se pide sin eco en el PC, nunca por chat',
  },
  gmail: {
    nombre: 'Gmail',
    lee: 'remitente, asunto y fecha (cabeceras, solo bajo petición; nunca el cuerpo)',
    flag: null,
    comando: 'pa conexiones conectar gmail tu@gmail.com',
    necesita:
      'una contraseña de aplicación de tu cuenta de Google (0 €); se pide sin eco en el PC, nunca por chat',
  },
  calendario: {
    nombre: 'Calendario',
    lee: 'título y horas de los próximos eventos',
    flag: 'PA_CONECTORES_OAUTH',
    comando: 'pa conexiones oauth conectar calendario',
    necesita:
      'tu cuenta de Google y aceptar SOLO la casilla de Calendario (scope calendar.readonly, 0 €)',
  },
  drive: {
    nombre: 'Drive',
    lee: 'nombre, tipo, fecha y tamaño de archivos (sin descargar contenido)',
    flag: 'PA_CONECTORES_OAUTH',
    comando: 'pa conexiones oauth conectar drive',
    necesita:
      'tu cuenta de Google y aceptar SOLO la casilla de Drive (scope drive.readonly, 0 €); la lectura además pide PA_CONECTORES_REALES=1',
  },
  mensajeria: {
    nombre: 'Mensajería',
    lee: 'canal, chat y fecha (sin texto de los mensajes)',
    flag: 'PA_CONECTORES_REALES',
    comando: 'pa conexiones oauth conectar mensajeria',
    necesita:
      'un bot de Telegram propio creado con BotFather (0 €); WhatsApp oficial es de empresa y de pago, no se activa',
  },
};

function flagActivo(nombre: string, env: Record<string, string | undefined>): boolean {
  return nombre === 'PA_CONECTORES_REALES' ? conectoresRealesActivos(env) : env[nombre] === '1';
}

/**
 * Un diagnóstico por conector del catálogo, en el orden del catálogo.
 * La mejor ficha manda: conectada > pendiente > caducada > revocada.
 */
export function diagnosticarConexiones(
  registro: RegistroConexiones,
  env: Record<string, string | undefined> = process.env,
): DiagnosticoConector[] {
  const fichas = registro.listar();
  return CONECTORES.map((conector) => {
    const guia = GUIA[conector];
    const propias = fichas.filter((f) => f.conector === conector);
    const base = { conector, nombre: guia.nombre, lee: guia.lee };
    const conectada = propias.find((f) => f.estado === 'conectada');
    if (conectada) {
      const donde = conectada.cuenta ? ` (${conectada.cuenta})` : '';
      const recursos =
        conectada.recursos.length > 0 ? `, solo: ${conectada.recursos.join(', ')}` : '';
      if (guia.flag && !flagActivo(guia.flag, env)) {
        return {
          ...base,
          semaforo: 'falta_flag' as const,
          estado: `conectada${donde}, pero apagada: ${guia.flag} no vale 1 y no se lee nada.`,
          paso: `Pon ${guia.flag}=1 en el .env del PC y reinicia Asistenta. Nada más: la cuenta ya está conectada.`,
        };
      }
      return {
        ...base,
        semaforo: 'conectado' as const,
        estado: `conectada${donde}, solo lectura${recursos}.`,
        paso: null,
      };
    }
    const pendiente = propias.find((f) => f.estado === 'pendiente');
    if (pendiente) {
      return {
        ...base,
        semaforo: 'revisar' as const,
        estado: 'hay una conexión a medias, pendiente de tu autorización: no se lee nada.',
        paso: `Termínala en el PC con: ${guia.comando} (necesitas ${guia.necesita}).`,
      };
    }
    const caducada = propias.find((f) => f.estado === 'caducada');
    if (caducada) {
      return {
        ...base,
        semaforo: 'revisar' as const,
        estado: 'la credencial caducó o el proveedor la rechazó: no se lee nada.',
        paso: `Reconéctala en el PC con: ${guia.comando} (necesitas ${guia.necesita}).`,
      };
    }
    if (guia.flag && !flagActivo(guia.flag, env)) {
      return {
        ...base,
        semaforo: 'falta_flag' as const,
        estado: `sin conectar y apagada: ${guia.flag} no vale 1.`,
        paso:
          `Primero pon ${guia.flag}=1 en el .env del PC y reinicia; después, en el PC: ${guia.comando} ` +
          `(necesitas ${guia.necesita}).`,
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
