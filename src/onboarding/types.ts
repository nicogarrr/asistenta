/**
 * Tipos compartidos del onboarding estilo OpenClaw (`pa onboard`),
 * el doctor (`pa doctor`) y la auditoría de seguridad
 * (`pa security audit`).
 *
 * Regla de oro de todo el módulo: ningún tipo guarda un secreto.
 * De un token solo se conserva su veredicto (`TokenAssessment`), de la
 * allowlist solo cuántas entradas tiene y de la clave del modelo solo si
 * ya vive en la caja fuerte. Así el resultado se puede imprimir, guardar
 * en un informe o mandar por chat sin filtrar nada.
 */

/** Canales que el asistente puede atender. */
export type Canal = 'telegram' | 'whatsapp' | 'signal' | 'correo' | 'panel';

export const CANALES: readonly Canal[] = ['telegram', 'whatsapp', 'signal', 'correo', 'panel'];

/** Veredicto sobre un token, sin conservar el token. */
export interface TokenAssessment {
  /** ¿Hay token puesto? */
  presente: boolean;
  /** ¿Es débil (corto, predecible o de diccionario)? Solo si está presente. */
  debil: boolean;
  /** Motivo en castellano, sin citar el valor. Vacío si es fuerte. */
  motivo: string;
}

/**
 * Foto de la configuración que miran doctor y auditoría. Todo llega ya
 * resumido por quien llama (env, vault, estado del daemon): este módulo
 * no lee disco, ni red, ni secretos.
 */
export interface ConfigSnapshot {
  /** Versión de Node en ejecución, p. ej. `v24.0.0`. */
  nodeVersion?: string;
  modelo: {
    /** Proveedor elegido (p. ej. `opencode`); vacío = sin elegir. */
    proveedor?: string;
    /** Modelo elegido; vacío = el del preset. */
    nombre?: string;
    /** ¿La clave ya está en la caja fuerte? Nunca la clave. */
    claveEnVault: boolean;
  };
  gateway: {
    /** Host donde escucha el panel/gateway. Por defecto, solo este PC. */
    host: string;
    /** Puerto del panel/gateway. */
    puerto: number;
    /** Veredicto del token del panel (`PA_WEB_TOKEN`). */
    token: TokenAssessment;
    /** ¿Hay URL pública (p. ej. `PA_PANEL_PUBLIC_URL`)? */
    urlPublica?: boolean;
  };
  canales: {
    /** Canales encendidos. */
    activos: readonly Canal[];
    /**
     * Cuántas personas pueden hablar con el asistente (allowlist, p. ej.
     * `telegram:allowedUserIds` en la caja fuerte). Solo el número.
     */
    allowlist: number;
    /** ¿Hay un dueño identificado para aprobar acciones sensibles? */
    duenoIdentificado: boolean;
  };
  daemon: {
    /** ¿El daemon está corriendo ahora? */
    corriendo: boolean;
    /** ¿Arranca solo al encender el PC? */
    arranqueAutomatico: boolean;
  };
  ejecucion: {
    /** `docker` aísla la shell; `off` la deja en el PC. */
    sandbox: 'docker' | 'off' | string;
    /** ¿La shell pasa por la puerta de aprobaciones (Gate)? */
    execConGate: boolean;
  };
}

/** Snapshot seguro por defecto: todo local, sin canales y sin daemon. */
export function snapshotSeguro(): ConfigSnapshot {
  return {
    modelo: { claveEnVault: false },
    gateway: {
      host: '127.0.0.1',
      puerto: 8787,
      token: { presente: false, debil: false, motivo: '' },
    },
    canales: { activos: [], allowlist: 0, duenoIdentificado: false },
    daemon: { corriendo: false, arranqueAutomatico: false },
    ejecucion: { sandbox: 'off', execConGate: true },
  };
}
