/**
 * Conector Stardive de solo lectura para Orbit (HUD del teléfono).
 *
 * Reutiliza `puenteActivo` y `PuenteMovil.desdeEnv` de `src/movil/puente.ts`,
 * pero solo ejecuta acciones de observación (`estado`, `leer`, `pantalla`):
 * nunca envía `X-Stardive-Confirmado`, nunca muta el teléfono y nunca expone
 * `PA_MOVIL_PUENTE_TOKEN`.
 */
import { type PlataformaMovil, PuenteMovil, puenteActivo, puenteUrl } from '../movil/puente.js';
import { canvasDePanel, type OrbitPanel, type OrbitTool } from './core.js';

export type ModoLecturaStardive = 'estado' | 'leer' | 'pantalla';

export interface OrbitStardiveEstado {
  configurado: boolean;
  conectado: boolean;
  plataformas: PlataformaMovil[];
  ocupado: Record<string, boolean>;
  detalle: string;
}

export interface OrbitStardiveBridge {
  estado: (signal?: AbortSignal) => Promise<OrbitStardiveEstado>;
  leer: (
    plataforma: PlataformaMovil,
    modo: ModoLecturaStardive,
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; panel: OrbitPanel; resumen: string }>;
}

const MODOS_SOLO_LECTURA: ReadonlySet<string> = new Set(['estado', 'leer', 'pantalla']);
const COMANDO_ARRANQUE = 'npm run movil -- --iphone IP:8200 / --android / --mock';

function sanitizar(texto: string, token: string): string {
  return token ? texto.split(token).join('[oculto]') : texto;
}

function resumenCorto(texto: string, fallback: string): string {
  const limpio = texto.replace(/\s+/g, ' ').trim();
  if (!limpio) return fallback;
  return limpio.length > 240 ? `${limpio.slice(0, 239).trimEnd()}…` : limpio;
}

function esPlataforma(v: unknown): v is PlataformaMovil {
  return v === 'iphone' || v === 'android';
}

function construirPanelStardive(
  plataforma: PlataformaMovil,
  modo: ModoLecturaStardive,
  texto: string,
  imagenPngBase64?: string,
): OrbitPanel {
  const lineas = texto
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 24);
  const subtitulo =
    modo === 'pantalla'
      ? 'Captura de pantalla'
      : modo === 'estado'
        ? 'Estado del puente'
        : 'Lectura de pantalla';
  const panel: OrbitPanel = {
    id: 'movil',
    intent: 'movil',
    titulo: plataforma === 'iphone' ? 'iPhone (Stardive)' : 'Android (Stardive)',
    subtitulo,
    fuente: 'stardive',
    lineas: lineas.length > 0 ? lineas : ['Sin datos del teléfono.'],
    ...(imagenPngBase64 ? { imagenes: [`data:image/png;base64,${imagenPngBase64}`] } : {}),
  };
  panel.canvas = canvasDePanel(panel);
  return panel;
}

async function consultarSaludPuente(
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<OrbitStardiveEstado> {
  if (!puenteActivo(env)) {
    return {
      configurado: false,
      conectado: false,
      plataformas: [],
      ocupado: {},
      detalle:
        'Puente Stardive no configurado. Activa PA_MOVIL_PUENTE=1 y PA_MOVIL_PUENTE_TOKEN en .env.',
    };
  }
  const token = (env.PA_MOVIL_PUENTE_TOKEN ?? '').trim();
  const base = puenteUrl(env);
  const plazo = AbortSignal.timeout(2_500);
  const corte = signal ? AbortSignal.any([signal, plazo]) : plazo;
  try {
    const resp = await fetch(`${base}/health`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: corte,
    });
    if (resp.status === 401 || resp.status === 403) {
      return {
        configurado: true,
        conectado: false,
        plataformas: [],
        ocupado: {},
        detalle: 'El puente Stardive rechazó PA_MOVIL_PUENTE_TOKEN.',
      };
    }
    if (!resp.ok) {
      return {
        configurado: true,
        conectado: false,
        plataformas: [],
        ocupado: {},
        detalle: `El puente Stardive respondió ${resp.status}. Comprueba ${COMANDO_ARRANQUE}.`,
      };
    }
    const datos = (await resp.json()) as Record<string, unknown>;
    if (!datos || typeof datos !== 'object' || datos.ok !== true) {
      return {
        configurado: true,
        conectado: false,
        plataformas: [],
        ocupado: {},
        detalle: `Salud del puente no válida. Revisa ${COMANDO_ARRANQUE}.`,
      };
    }
    const listaRaw = Array.isArray(datos.backends)
      ? datos.backends
      : Array.isArray(datos.plataformas)
        ? datos.plataformas
        : [];
    const plataformas = listaRaw.filter(esPlataforma);
    const ocupado: Record<string, boolean> = {};
    if (datos.ocupado && typeof datos.ocupado === 'object' && !Array.isArray(datos.ocupado)) {
      for (const [k, v] of Object.entries(datos.ocupado as Record<string, unknown>)) {
        if (typeof v === 'boolean') ocupado[k] = v;
      }
    }
    return {
      configurado: true,
      conectado: true,
      plataformas,
      ocupado,
      detalle:
        plataformas.length > 0
          ? `Puente Stardive conectado (${plataformas.join(', ')}).`
          : 'Puente Stardive conectado sin dispositivos activos.',
    };
  } catch (err) {
    const detalleBase = `Puente Stardive sin conexión en ${base}. Arráncalo en Windows: ${COMANDO_ARRANQUE}.`;
    const msg = err instanceof Error ? sanitizar(err.message, token) : '';
    return {
      configurado: true,
      conectado: false,
      plataformas: [],
      ocupado: {},
      detalle: msg ? `${detalleBase} (${msg})` : detalleBase,
    };
  }
}

/** Crea el puente Stardive de solo lectura para Orbit, o `null` si no está configurado. */
export function crearPuenteStardive(
  env: NodeJS.ProcessEnv = process.env,
): OrbitStardiveBridge | null {
  if (!puenteActivo(env)) return null;
  const puente = PuenteMovil.desdeEnv(env);
  const token = (env.PA_MOVIL_PUENTE_TOKEN ?? '').trim();

  return {
    estado: (signal) => consultarSaludPuente(env, signal),

    async leer(plataforma, modo, signal) {
      if (!MODOS_SOLO_LECTURA.has(modo)) {
        throw new Error('Stardive en Orbit solo permite acciones de lectura.');
      }
      const resp = await puente.llamar({ plataforma, accion: modo }, signal);
      const texto = sanitizar(resp.texto, token);
      const panel = construirPanelStardive(
        plataforma,
        modo,
        texto,
        resp.ok ? resp.imagenPngBase64 : undefined,
      );
      return {
        ok: resp.ok,
        panel,
        resumen: resumenCorto(texto, panel.titulo),
      };
    },
  };
}

function elegirPlataforma(orden: string, disponibles: PlataformaMovil[]): PlataformaMovil {
  if (/\bandroid\b/i.test(orden)) return 'android';
  if (/\b(iphone|ios)\b/i.test(orden)) return 'iphone';
  return disponibles[0] ?? 'iphone';
}

function elegirModo(orden: string): ModoLecturaStardive {
  if (/\b(pantalla|captura|screenshot|foto)\b/i.test(orden)) return 'pantalla';
  return 'leer';
}

/** Herramienta Orbit para observar el móvil vía Stardive en modo estrictamente solo lectura. */
export function orbitToolMovil(env: NodeJS.ProcessEnv = process.env): OrbitTool {
  return {
    intent: 'movil',
    soloLocal: true,
    run: async (orden, signal) => {
      const bridge = crearPuenteStardive(env);
      if (!bridge) {
        const panel: OrbitPanel = {
          id: 'movil',
          intent: 'movil',
          titulo: 'Móvil (Stardive)',
          fuente: 'stardive',
          lineas: [
            'Puente Stardive no configurado. Activa PA_MOVIL_PUENTE=1 y PA_MOVIL_PUENTE_TOKEN en .env.',
          ],
        };
        panel.canvas = canvasDePanel(panel);
        return panel;
      }

      const salud = await bridge.estado(signal);
      if (!salud.conectado) {
        const panel: OrbitPanel = {
          id: 'movil',
          intent: 'movil',
          titulo: 'Móvil (Stardive)',
          subtitulo: 'Sin conexión con el puente',
          fuente: 'stardive',
          lineas: [salud.detalle],
        };
        panel.canvas = canvasDePanel(panel);
        return panel;
      }

      const plataforma = elegirPlataforma(orden, salud.plataformas);
      const modo = elegirModo(orden);
      const lectura = await bridge.leer(plataforma, modo, signal);
      if (lectura.ok) return lectura.panel;

      const estado = await bridge.leer(plataforma, 'estado', signal);
      return estado.ok ? estado.panel : lectura.panel;
    },
  };
}
