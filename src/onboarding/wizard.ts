/**
 * Wizard de onboarding estilo `openclaw onboard`: cinco pasos en orden
 * (modelo → gateway → canales → daemon → health) que recogen decisiones,
 * nunca secretos.
 *
 * La clave del modelo y los tokens no se piden aquí: cada paso dice el
 * comando de la caja fuerte (`pa vault set-stdin …`) y solo se anota si ya
 * está guardado. `aplicarRespuesta` copia únicamente los campos conocidos
 * de cada paso, así que aunque quien llama pase un objeto con una clave
 * dentro, la clave no entra en el estado ni sale en el resumen.
 *
 * Es una máquina de estados pura: la terminal (o el panel) pinta
 * `pasoActual`, recoge la respuesta y llama a `aplicarRespuesta`. Al
 * terminar, `resumenWizard` da el plan accionable y `envSugerido` las
 * líneas no secretas para el `.env`.
 */
import { assessToken, esHostLocal } from './security-audit.js';
import type { Canal, ConfigSnapshot } from './types.js';
import { CANALES, snapshotSeguro } from './types.js';

export type PasoWizard = 'modelo' | 'gateway' | 'canales' | 'daemon' | 'health';

export const PASOS_WIZARD: readonly PasoWizard[] = [
  'modelo',
  'gateway',
  'canales',
  'daemon',
  'health',
];

export interface RespuestasWizard {
  modelo?: {
    proveedor: string;
    /** Vacío = el modelo del preset. */
    nombre?: string;
    /** ¿La clave ya está en la caja fuerte? Nunca la clave. */
    claveEnVault: boolean;
  };
  gateway?: {
    host: string;
    puerto: number;
    /** ¿Ya hay token fuerte guardado? Nunca el token. */
    tokenGuardado: boolean;
  };
  canales?: {
    activos: Canal[];
    /** Cuántas personas en la allowlist (solo tú, al principio). */
    allowlist: number;
  };
  daemon?: {
    arranqueAutomatico: boolean;
    sandboxDocker: boolean;
  };
  health?: {
    /** ¿Correr doctor + auditoría al terminar? */
    comprobarAlTerminar: boolean;
  };
}

export interface EstadoWizard {
  respuestas: RespuestasWizard;
  /** Errores del último intento, en castellano. Vacío si fue bien. */
  errores: string[];
}

export function estadoInicial(): EstadoWizard {
  return { respuestas: {}, errores: [] };
}

/** Siguiente paso sin responder, o `null` si el wizard terminó. */
export function pasoActual(estado: EstadoWizard): PasoWizard | null {
  return PASOS_WIZARD.find((p) => estado.respuestas[p] === undefined) ?? null;
}

export function wizardTerminado(estado: EstadoWizard): boolean {
  return pasoActual(estado) === null;
}

/** Progreso 0–1 para pintar una barra. */
export function progresoWizard(estado: EstadoWizard): number {
  const hechos = PASOS_WIZARD.filter((p) => estado.respuestas[p] !== undefined).length;
  return hechos / PASOS_WIZARD.length;
}

export interface DescripcionPaso {
  paso: PasoWizard;
  titulo: string;
  /** Qué se decide aquí y qué se recomienda, en llano. */
  ayuda: string;
  /** Comando de la caja fuerte si este paso necesita un secreto. */
  comandoVault?: string;
}

const DESCRIPCIONES: Record<PasoWizard, DescripcionPaso> = {
  modelo: {
    paso: 'modelo',
    titulo: '1/5 · Modelo',
    ayuda:
      'Elige proveedor y modelo. La clave no se escribe aquí: guárdala en la caja ' +
      'fuerte y marca que ya está. Sin clave en la caja fuerte no se puede seguir.',
    comandoVault: 'pa vault set-stdin provider:apiKey',
  },
  gateway: {
    paso: 'gateway',
    titulo: '2/5 · Gateway (panel local)',
    ayuda:
      'Dónde escucha el panel. Recomendado: 127.0.0.1 y puerto 8787, solo este PC. ' +
      'Si lo abres a la red, hace falta un token fuerte guardado antes de seguir.',
    comandoVault: 'pa vault set-stdin panel:token',
  },
  canales: {
    paso: 'canales',
    titulo: '3/5 · Canales',
    ayuda:
      'Por dónde te habla el asistente (telegram, whatsapp, signal, correo, panel). ' +
      'Con canales externos, la allowlist no puede quedar vacía: empieza solo contigo.',
  },
  daemon: {
    paso: 'daemon',
    titulo: '4/5 · Daemon',
    ayuda:
      'Si arranca solo al encender el PC y si la shell corre aislada en Docker ' +
      '(recomendado: sí a las dos; la Gate de aprobaciones sigue puesta igual).',
  },
  health: {
    paso: 'health',
    titulo: '5/5 · Comprobación final (health)',
    ayuda:
      'Al terminar se corre el doctor y la auditoría de seguridad sobre lo elegido, ' +
      'para salir del wizard sabiendo qué falta en vez de descubrirlo luego.',
  },
};

export function descripcionPaso(paso: PasoWizard): DescripcionPaso {
  return DESCRIPCIONES[paso];
}

const texto = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const booleano = (v: unknown): boolean => v === true;

/**
 * Aplica la respuesta del paso actual. Solo copia campos conocidos (un
 * secreto colado en el objeto se queda fuera) y valida antes de avanzar:
 * si hay errores, el paso no se da por respondido y se devuelven en
 * castellano para corregirlos en el momento.
 */
export function aplicarRespuesta(
  estado: EstadoWizard,
  respuesta: Record<string, unknown>,
): EstadoWizard {
  const paso = pasoActual(estado);
  if (!paso) return { respuestas: estado.respuestas, errores: ['El wizard ya terminó.'] };
  const errores: string[] = [];
  const respuestas: RespuestasWizard = { ...estado.respuestas };

  if (paso === 'modelo') {
    const proveedor = texto(respuesta.proveedor);
    if (!proveedor) errores.push('Elige un proveedor de modelo (p. ej. opencode).');
    if (!booleano(respuesta.claveEnVault)) {
      errores.push(
        'Guarda primero la clave en la caja fuerte con `pa vault set-stdin provider:apiKey` ' +
          'y marca que ya está; aquí nunca se escribe la clave.',
      );
    }
    if (errores.length === 0) {
      respuestas.modelo = {
        proveedor,
        nombre: texto(respuesta.nombre) || undefined,
        claveEnVault: true,
      };
    }
  } else if (paso === 'gateway') {
    const host = texto(respuesta.host) || '127.0.0.1';
    const puerto = Number(respuesta.puerto ?? 8787);
    if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65535) {
      errores.push('El puerto debe ser un número entre 1 y 65535 (recomendado: 8787).');
    }
    if (!esHostLocal(host) && !booleano(respuesta.tokenGuardado)) {
      errores.push(
        `«${host}» escucha fuera de este PC: guarda antes un token fuerte ` +
          '(`pa vault set-stdin panel:token`) o vuelve a 127.0.0.1.',
      );
    }
    if (errores.length === 0) {
      respuestas.gateway = { host, puerto, tokenGuardado: booleano(respuesta.tokenGuardado) };
    }
  } else if (paso === 'canales') {
    const pedidos = Array.isArray(respuesta.activos) ? respuesta.activos : [];
    const activos = CANALES.filter((c) => pedidos.includes(c));
    const desconocidos = pedidos.filter((c) => !CANALES.includes(c as Canal));
    if (desconocidos.length > 0) {
      errores.push(
        `Canal no conocido: ${desconocidos.join(', ')}. Válidos: ${CANALES.join(', ')}.`,
      );
    }
    const allowlist = Number(respuesta.allowlist ?? 0);
    if (!Number.isInteger(allowlist) || allowlist < 0) {
      errores.push('La allowlist es cuántas personas pueden hablarle: un número desde 0.');
    }
    if (activos.some((c) => c !== 'panel') && allowlist === 0) {
      errores.push(
        'Con canales externos la allowlist no puede quedar vacía: empieza solo contigo (1).',
      );
    }
    if (errores.length === 0) respuestas.canales = { activos, allowlist };
  } else if (paso === 'daemon') {
    respuestas.daemon = {
      arranqueAutomatico: booleano(respuesta.arranqueAutomatico),
      sandboxDocker: booleano(respuesta.sandboxDocker),
    };
  } else {
    respuestas.health = { comprobarAlTerminar: respuesta.comprobarAlTerminar !== false };
  }

  return errores.length > 0
    ? { respuestas: estado.respuestas, errores }
    : { respuestas, errores: [] };
}

/** Vuelve al paso anterior para corregir, sin perder los demás. */
export function pasoAtras(estado: EstadoWizard): EstadoWizard {
  const actual = pasoActual(estado);
  const indice = actual === null ? PASOS_WIZARD.length - 1 : PASOS_WIZARD.indexOf(actual) - 1;
  if (indice < 0) return estado;
  const respuestas = { ...estado.respuestas };
  delete respuestas[PASOS_WIZARD[indice] as PasoWizard];
  return { respuestas, errores: [] };
}

/**
 * Foto de configuración que saldría del wizard, para pasarla al doctor y a
 * la auditoría en el paso health. El token se representa solo como
 * «guardado y fuerte» o «ausente»: el wizard nunca lo ha visto.
 */
export function snapshotDesdeWizard(estado: EstadoWizard): ConfigSnapshot {
  const r = estado.respuestas;
  const base = snapshotSeguro();
  return {
    ...base,
    modelo: {
      proveedor: r.modelo?.proveedor,
      nombre: r.modelo?.nombre,
      claveEnVault: r.modelo?.claveEnVault ?? false,
    },
    gateway: {
      host: r.gateway?.host ?? base.gateway.host,
      puerto: r.gateway?.puerto ?? base.gateway.puerto,
      token: r.gateway?.tokenGuardado
        ? { presente: true, debil: false, motivo: '' }
        : assessToken(undefined),
    },
    canales: {
      activos: r.canales?.activos ?? [],
      allowlist: r.canales?.allowlist ?? 0,
      duenoIdentificado: (r.canales?.allowlist ?? 0) > 0,
    },
    daemon: {
      corriendo: false,
      arranqueAutomatico: r.daemon?.arranqueAutomatico ?? false,
    },
    ejecucion: {
      sandbox: r.daemon?.sandboxDocker ? 'docker' : 'off',
      execConGate: true,
    },
  };
}

/** Líneas no secretas para el `.env`. Jamás una clave ni un token. */
export function envSugerido(estado: EstadoWizard): string[] {
  const r = estado.respuestas;
  const lineas: string[] = [];
  if (r.modelo) {
    lineas.push(`PA_PROVIDER_PRESET=${r.modelo.proveedor}`);
    if (r.modelo.nombre) lineas.push(`PA_MODEL=${r.modelo.nombre}`);
  }
  if (r.gateway) lineas.push(`PA_WEB_PORT=${r.gateway.puerto}`);
  if (r.canales?.activos.includes('whatsapp')) lineas.push('PA_WHATSAPP_CANAL=1');
  if (r.canales?.activos.includes('signal')) lineas.push('PA_SIGNAL_CANAL=1');
  if (r.canales?.activos.includes('correo')) lineas.push('PA_CORREO_CANAL=1');
  if (r.daemon) lineas.push(`PA_SHELL_SANDBOX=${r.daemon.sandboxDocker ? 'docker' : 'off'}`);
  return lineas;
}

/** Plan final accionable, en castellano y sin secretos. */
export function resumenWizard(estado: EstadoWizard): string {
  const paso = pasoActual(estado);
  if (paso) {
    const d = descripcionPaso(paso);
    return `Onboarding en curso: falta el paso «${d.titulo}». ${d.ayuda}\n`;
  }
  const r = estado.respuestas;
  const lineas = [
    'Onboarding terminado. Esto es lo elegido (sin secretos: viven en la caja fuerte):',
    `  Modelo: ${r.modelo?.proveedor}${r.modelo?.nombre ? ` / ${r.modelo.nombre}` : ''} · clave en la caja fuerte: sí`,
    `  Gateway: ${r.gateway?.host}:${r.gateway?.puerto}${esHostLocal(r.gateway?.host ?? '') ? ' (solo este PC)' : ' (fuera de este PC, con token guardado)'}`,
    `  Canales: ${r.canales?.activos.length ? r.canales.activos.join(', ') : 'ninguno todavía'} · allowlist: ${r.canales?.allowlist ?? 0} persona(s)`,
    `  Daemon: arranque automático ${r.daemon?.arranqueAutomatico ? 'sí' : 'no'} · sandbox de la shell ${r.daemon?.sandboxDocker ? 'docker' : 'off'}`,
    `  Health: ${r.health?.comprobarAlTerminar ? 'doctor + auditoría al terminar' : 'sin comprobación final (no recomendado)'}`,
    '',
    'Siguiente paso: escribe estas líneas en tu .env y arranca con `pa iniciar`:',
    ...envSugerido(estado).map((l) => `  ${l}`),
  ];
  return `${lineas.join('\n')}\n`;
}
