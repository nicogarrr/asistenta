/**
 * Healthchecks y política de autorrecuperación del daemon.
 *
 * El watchdog (src/watchdog.ts) ya vigila el latido y reinicia el proceso.
 * Lo que faltaba es la capa de decisión reutilizable: qué chequeos definen
 * «sano», cuánto se espera entre reinicios (backoff con techo, no un bucle
 * de reinicios que fríe el PC) y cuándo se deja de reintentar y se avisa al
 * dueño en llano. Puro salvo ejecutarSalud, que corre los chequeos con
 * timeout: un chequeo colgado cuenta como caído, nunca bloquea el informe.
 */

export interface ChequeoSalud {
  nombre: string;
  /** Crítico caído = daemon caído. No crítico caído = degradado. */
  critico: boolean;
  /** true = bien; string = mal, con el motivo en llano. Puede lanzar. */
  run: () => Promise<boolean | string> | boolean | string;
}

export interface ResultadoChequeo {
  nombre: string;
  critico: boolean;
  ok: boolean;
  ms: number;
  detalle?: string;
}

export type EstadoSalud = 'ok' | 'degradado' | 'caido';

export interface InformeSalud {
  estado: EstadoSalud;
  resultados: ResultadoChequeo[];
}

async function correrChequeo(chequeo: ChequeoSalud, timeoutMs: number): Promise<ResultadoChequeo> {
  const inicio = Date.now();
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  try {
    const resultado = await Promise.race([
      Promise.resolve().then(() => chequeo.run()),
      new Promise<never>((_, reject) => {
        temporizador = setTimeout(() => reject(new Error('sin respuesta')), timeoutMs);
      }),
    ]);
    const ok = resultado === true;
    return {
      nombre: chequeo.nombre,
      critico: chequeo.critico,
      ok,
      ms: Date.now() - inicio,
      ...(ok ? {} : { detalle: typeof resultado === 'string' ? resultado : 'falló' }),
    };
  } catch (err) {
    return {
      nombre: chequeo.nombre,
      critico: chequeo.critico,
      ok: false,
      ms: Date.now() - inicio,
      detalle: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (temporizador) clearTimeout(temporizador);
  }
}

/** Corre todos los chequeos en paralelo; ninguno puede colgar el informe. */
export async function ejecutarSalud(
  chequeos: readonly ChequeoSalud[],
  timeoutMs = 5000,
): Promise<InformeSalud> {
  const resultados = await Promise.all(chequeos.map((c) => correrChequeo(c, timeoutMs)));
  const estado: EstadoSalud = resultados.some((r) => !r.ok && r.critico)
    ? 'caido'
    : resultados.some((r) => !r.ok)
      ? 'degradado'
      : 'ok';
  return { estado, resultados };
}

export const ESPERA_BASE_MS = 30_000;
export const ESPERA_MAX_MS = 15 * 60_000;
export const MAX_REINICIOS_VENTANA = 5;

export interface DecisionRecuperacion {
  accion: 'ninguna' | 'reiniciar' | 'avisar';
  /** Espera antes de reiniciar (backoff). 0 si no toca reiniciar. */
  esperaMs: number;
  motivo: string;
}

/**
 * Política de autorrecuperación:
 * - Sano o degradado (solo no críticos): no reiniciar; degradado se anota.
 * - Caído: reiniciar con backoff exponencial 30 s → 15 min de techo.
 * - Más de 5 reinicios en la ventana: parar de reintentar y avisar. Un
 *   daemon que se reinicia en bucle es peor que uno parado y avisado.
 */
export function decisionRecuperacion(input: {
  estado: EstadoSalud;
  fallosSeguidos: number;
  reiniciosEnVentana: number;
}): DecisionRecuperacion {
  if (input.estado === 'ok') {
    return { accion: 'ninguna', esperaMs: 0, motivo: 'todo sano' };
  }
  if (input.estado === 'degradado') {
    return {
      accion: 'ninguna',
      esperaMs: 0,
      motivo: 'degradado pero vivo: se anota, no se reinicia por un chequeo no crítico',
    };
  }
  if (input.reiniciosEnVentana >= MAX_REINICIOS_VENTANA) {
    return {
      accion: 'avisar',
      esperaMs: 0,
      motivo: `ya van ${input.reiniciosEnVentana} reinicios sin recuperarse: paro y aviso en vez de seguir en bucle`,
    };
  }
  const esperaMs = Math.min(
    ESPERA_MAX_MS,
    ESPERA_BASE_MS * 2 ** Math.max(0, input.fallosSeguidos - 1),
  );
  return {
    accion: 'reiniciar',
    esperaMs,
    motivo: `chequeo crítico caído ${input.fallosSeguidos} vez/veces seguidas: reinicio tras ${Math.round(esperaMs / 1000)} s`,
  };
}

/** Informe en llano para `pa fiabilidad salud` y para el aviso al dueño. */
export function renderSalud(informe: InformeSalud): string {
  const titulo =
    informe.estado === 'ok'
      ? 'Salud: todo bien.'
      : informe.estado === 'degradado'
        ? 'Salud: funciona, con algo degradado.'
        : 'Salud: algo crítico está caído.';
  const lineas = informe.resultados.map((r) =>
    r.ok
      ? `✓ ${r.nombre} (${r.ms} ms)`
      : `✗ ${r.nombre}${r.critico ? ' (crítico)' : ''}: ${r.detalle ?? 'falló'}`,
  );
  return [titulo, ...lineas].join('\n');
}
