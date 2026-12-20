/**
 * Orbit: núcleo puro (sin red, sin DOM) de la interfaz espacial tipo Jarvis.
 *
 * Una orden hablada se descompone en intenciones (tareas, correo, calendario,
 * resultados, música, cerrar) que se ejecutan en paralelo con herramientas
 * inyectadas; cada resultado es un panel flotante y también un panel Canvas
 * A2UI (`src/canvas/`): la misma declaración la pintan Orbit y el panel web,
 * sin HTML del agente. Los gestos de mano (pinza = clic, barrido = cerrar
 * todo) se detectan aquí a partir de landmarks, para poder probarlos sin
 * webcam. La página (page.ts) solo pinta y captura.
 */
import {
  CANVAS_PROTOCOL_VERSION,
  type CanvasComponent,
  type CanvasPanel,
  type CanvasPresentMessage,
  validateCanvasMessage,
} from '../canvas/protocol.js';

export type OrbitIntent =
  | 'tareas'
  | 'correo'
  | 'calendario'
  | 'github'
  | 'resultados'
  | 'musica'
  | 'movil'
  | 'asistente'
  | 'cerrar';

export interface OrbitCorreoFila {
  remitente: string;
  asunto: string;
  fecha: string | null;
  leido: boolean;
}

export interface OrbitPanel {
  id: string;
  intent: OrbitIntent;
  titulo: string;
  subtitulo?: string;
  fuente?: 'asistente' | 'conector' | 'stardive' | 'local';
  lineas: string[];
  /** Filas de correo estructuradas; la página las pinta sin repetir el contador de `lineas`. */
  correo?: OrbitCorreoFila[];
  /** Enlace opcional que la página abre solo si la persona hace pinza/clic. */
  url?: string;
  imagenes?: string[];
  archivos?: Array<{ name: string; url: string }>;
  /** El mismo panel en A2UI declarativo; lo rellena `runOrbit`. */
  canvas?: CanvasPanel;
}

/** Acción Canvas declarada para abrir el enlace del panel (la URL no viaja en A2UI). */
export const ORBIT_ACCION_ABRIR = 'abrir-enlace';

const textoCanvas = (v: string, max: number): string =>
  v
    // Canvas rechaza HTML en origen: el dato de terceros se pinta como texto
    // plano, así que los ángulos se neutralizan en vez de tumbar el panel.
    .replace(/[<>]/g, ' ')
    .replace(/^\s*(javascript|data|vbscript)\s*:/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** Panel Orbit → panel Canvas A2UI (métricas «Etiqueta: valor», resto lista). */
export function canvasDePanel(panel: OrbitPanel): CanvasPanel {
  const components: CanvasComponent[] = [];
  const lista: string[] = [];
  if (panel.correo?.length) {
    components.push({
      kind: 'table',
      columns: ['Asunto', 'De', 'Estado', 'Fecha'],
      rows: panel.correo.map((fila) => [
        textoCanvas(fila.asunto, 512) || 'Sin asunto',
        textoCanvas(fila.remitente, 160) || 'Remitente',
        fila.leido ? 'Leído' : 'Sin leer',
        textoCanvas(fila.fecha ?? '', 64) || '—',
      ]),
    });
  }
  for (const linea of panel.correo?.length ? [] : panel.lineas.slice(0, 24)) {
    const metrica = /^([^:]{1,60}):\s*(\S.*)$/.exec(linea.trim());
    if (metrica && /^-?[\d.,%€$ ]+$/.test(metrica[2] ?? '')) {
      components.push({
        kind: 'metric',
        label: textoCanvas(metrica[1] ?? '', 160) || 'Dato',
        value: textoCanvas(metrica[2] ?? '', 160) || '—',
      });
    } else {
      const texto = textoCanvas(linea, 4000);
      if (texto) lista.push(texto);
    }
  }
  if (lista.length === 1) components.unshift({ kind: 'text', text: lista[0] as string });
  else if (lista.length > 1) components.push({ kind: 'list', items: lista });
  if (components.length === 0) components.push({ kind: 'text', text: 'Sin datos.' });
  const canvas: CanvasPanel = {
    id: textoCanvas(panel.id, 64).replace(/[^a-zA-Z0-9._-]/g, '-') || panel.intent,
    title: textoCanvas(panel.titulo, 160) || panel.intent,
    components,
  };
  if (panel.url) {
    canvas.actions = [{ id: ORBIT_ACCION_ABRIR, label: `Abrir ${canvas.title}` }];
    components.push({ kind: 'button', actionId: ORBIT_ACCION_ABRIR });
  }
  return canvas;
}

/**
 * Mensaje `canvas.present` de una tanda de paneles, validado entero contra el
 * protocolo: si algo no encaja devuelve null y Orbit pinta las líneas de
 * siempre, nunca un Canvas a medias.
 */
export function canvasPresentOrbit(
  paneles: OrbitPanel[],
  revision: number,
  sessionKey = 'agent:main:orbit',
): CanvasPresentMessage | null {
  if (paneles.length === 0) return null;
  const mensaje: CanvasPresentMessage = {
    type: 'canvas.present',
    version: CANVAS_PROTOCOL_VERSION,
    sessionKey,
    canvasId: 'orbit',
    revision,
    panels: paneles.map((p) => p.canvas ?? canvasDePanel(p)),
  };
  const validado = validateCanvasMessage(mensaje);
  return validado.ok && validado.message.type === 'canvas.present' ? validado.message : null;
}

export interface OrbitTool {
  intent: OrbitIntent;
  /** Esta herramienta solo se sirve sin scripts de terceros en la página. */
  soloLocal?: true;
  run: (orden: string, signal?: AbortSignal) => Promise<OrbitPanel>;
}

const PATRONES: Array<[OrbitIntent, RegExp]> = [
  [
    'cerrar',
    /\b(cierra|cerrar|close|quita|esconde)\b.*\b(todo|everything|paneles|all)\b|\bclose everything\b/i,
  ],
  ['tareas', /\b(tareas?|tasks?|pendientes?|to-do|to ?do list)\b/i],
  ['correo', /\b(correo|correos|email|e-?mail|gmail|bandeja|inbox)\b/i],
  ['calendario', /\b(calendario|agenda|calendar|eventos?|citas?)\b/i],
  ['github', /\b(github|prs?|pull requests?|repos?|commits?|issues?)\b/i],
  ['resultados', /\b(resultados?|scores?|marcadores?|partidos?|nba|nfl|f[uú]tbol)\b/i],
  ['musica', /\b(m[uú]sica|music|spotify|canci[oó]n|pon algo|play)\b/i],
  ['movil', /\b(m[oó]vil|iphone|android|stardive|tel[eé]fono)\b/i],
];

/** Descompone una orden compuesta en intenciones, en orden de aparición. */
export function planOrbit(orden: string): OrbitIntent[] {
  const texto = orden.trim();
  if (!texto) return [];
  const halladas: Array<{ intent: OrbitIntent; pos: number }> = [];
  for (const [intent, patron] of PATRONES) {
    const m = patron.exec(texto);
    if (m) halladas.push({ intent, pos: m.index });
  }
  halladas.sort((a, b) => a.pos - b.pos);
  const unicas = [...new Set(halladas.map((h) => h.intent))];
  // «Cierra todo» manda sobre el resto: no abrir paneles para cerrarlos.
  return unicas.includes('cerrar') ? ['cerrar'] : unicas;
}

export interface OrbitResultado {
  paneles: OrbitPanel[];
  cerrarTodo: boolean;
  resumen: string;
}

/**
 * Ejecuta el plan en paralelo. Una herramienta que falla no tumba a las
 * demás: su panel lo dice tal cual, sin inventar datos.
 */
export async function runOrbit(
  orden: string,
  tools: OrbitTool[],
  signal?: AbortSignal,
): Promise<OrbitResultado> {
  const plan = planOrbit(orden);
  if (plan.includes('cerrar')) {
    return { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' };
  }
  if (plan.length === 0) {
    return {
      paneles: [],
      cerrarTodo: false,
      resumen: 'No he entendido qué paneles abrir. Prueba: «tareas, correo, calendario y música».',
    };
  }
  const porIntent = new Map(tools.map((t) => [t.intent, t]));
  const resultados = await Promise.allSettled(
    plan.map(async (intent) => {
      const tool = porIntent.get(intent);
      if (!tool) {
        return {
          id: intent,
          intent,
          titulo: intent,
          lineas: ['Sin conectar todavía en esta instalación.'],
        } satisfies OrbitPanel;
      }
      return tool.run(orden, signal);
    }),
  );
  const paneles: OrbitPanel[] = resultados.map((r, i) =>
    r.status === 'fulfilled'
      ? r.value
      : {
          id: plan[i] as string,
          intent: plan[i] as OrbitIntent,
          titulo: plan[i] as string,
          lineas: [
            `No se pudo cargar: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`,
          ],
        },
  );
  for (const panel of paneles) panel.canvas = canvasDePanel(panel);
  return {
    paneles,
    cerrarTodo: false,
    resumen: paneles.map((p) => `${p.titulo}: ${p.lineas[0] ?? ''}`).join(' '),
  };
}

/** Herramientas por defecto: honestas, sin datos inventados ni cuentas falsas. */
export function orbitToolsPorDefecto(): OrbitTool[] {
  const sinConectar = (intent: OrbitIntent, titulo: string, ayuda: string): OrbitTool => ({
    intent,
    run: async () => ({ id: intent, intent, titulo, lineas: [ayuda] }),
  });
  return [
    sinConectar(
      'tareas',
      'Tareas de hoy',
      'Abre el panel de Asistenta para ver tus tareas; Orbit aún no las lee en directo.',
    ),
    sinConectar(
      'correo',
      'Correo',
      'Orbit no tiene el correo activo. Abre «Conectar cuentas → Gmail» para ver los pasos.',
    ),
    sinConectar(
      'calendario',
      'Calendario',
      'Orbit no tiene el calendario activo. Abre «Conectar cuentas → Calendario, Drive y Telegram».',
    ),
    sinConectar(
      'github',
      'GitHub',
      'Orbit no tiene GitHub conectado. Usa «/conexiones → Conectar una app → GitHub» o «pa conexiones conectar github dueño/repo».',
    ),
    sinConectar('resultados', 'Resultados', 'Sin fuente de resultados conectada todavía.'),
    sinConectar(
      'movil',
      'Móvil (Stardive)',
      'Puente Stardive no configurado. Activa PA_MOVIL_PUENTE=1 y PA_MOVIL_PUENTE_TOKEN en .env y arranca «npm run movil».',
    ),
    {
      intent: 'musica',
      run: async (orden) => {
        const q = orden.replace(/.*\b(pon|play|m[uú]sica|music|spotify)\b/i, '').trim();
        return {
          id: 'musica',
          intent: 'musica',
          titulo: 'Música',
          lineas: [q ? `Buscar «${q}» en Spotify` : 'Abrir Spotify'],
          url: `https://open.spotify.com/search/${encodeURIComponent(q || 'top hits')}`,
        };
      },
    },
  ];
}

/**
 * Interpreta órdenes cortas de aprobación por voz o texto.
 * Solo acepta frases exactas para evitar aprobaciones accidentales en preguntas normales.
 * Sin aprobación permanente por voz: «aprueba siempre» no concede nada; una
 * aprobación «siempre» exige la superficie de confirmación del Gate, no Orbit.
 */
export function interpretarOrdenAprobacion(texto: string): 'once' | 'deny' | null {
  const limpio = texto
    .trim()
    .replace(/[.!¡¿?]+$/g, '')
    .trim();
  if (!limpio) return null;
  if (/^(?:aprueba(?:\s+una\s+vez)?|acepta|permite)$/i.test(limpio)) return 'once';
  if (/^(?:deniega|rechaza|cancela|no\s+apruebes)$/i.test(limpio)) return 'deny';
  return null;
}

// --- Gestos de mano -------------------------------------------------------

export interface Landmark {
  x: number;
  y: number;
}

export type OrbitGesto =
  | { tipo: 'cursor'; x: number; y: number }
  | { tipo: 'pinza'; x: number; y: number }
  | { tipo: 'barrido' };

/** Detecta si una mano forma pinza (pulgar 4 e índice 8 juntos) y su punto medio. */
export function esPinza(
  landmarks: Landmark[] | undefined,
  umbralPinza = 0.045,
): { pinza: boolean; centro?: Landmark } {
  const pulgar = landmarks?.[4];
  const indice = landmarks?.[8];
  if (!pulgar || !indice) return { pinza: false };
  const distancia = Math.hypot(pulgar.x - indice.x, pulgar.y - indice.y);
  return {
    pinza: distancia < umbralPinza,
    centro: { x: (pulgar.x + indice.x) / 2, y: (pulgar.y + indice.y) / 2 },
  };
}

/**
 * Detecta zoom bimanual cuando ambas manos están en pinza simultánea.
 * Devuelve la distancia y el punto medio entre los centros de ambas pinzas.
 */
export function detectarZoomBimanual(
  manos: Landmark[][],
  umbralPinza = 0.045,
): { distancia: number; centro: Landmark } | null {
  if (!Array.isArray(manos) || manos.length < 2) return null;
  const p1 = esPinza(manos[0], umbralPinza);
  const p2 = esPinza(manos[1], umbralPinza);
  if (!p1.pinza || !p2.pinza || !p1.centro || !p2.centro) return null;
  const dx = p2.centro.x - p1.centro.x;
  const dy = p2.centro.y - p1.centro.y;
  return {
    distancia: Math.hypot(dx, dy),
    centro: {
      x: (p1.centro.x + p2.centro.x) / 2,
      y: (p1.centro.y + p2.centro.y) / 2,
    },
  };
}

/**
 * Detector de gestos sobre landmarks tipo MediaPipe Hands (21 puntos;
 * 4 = pulgar, 8 = índice). Pinza: distancia pulgar-índice pequeña.
 * Barrido: el índice cruza media pantalla en horizontal en < 400 ms.
 * Coordenadas espejo (la webcam se ve como un espejo).
 */
export class DetectorGestos {
  private pinzando = false;
  private historial: Array<{ x: number; t: number }> = [];
  // La espera entre barridos solo empieza tras el primero.
  private ultimoBarrido = Number.NEGATIVE_INFINITY;

  private readonly umbralPinza: number;
  private readonly ventanaBarridoMs: number;
  private readonly distanciaBarrido: number;

  constructor(umbralPinza = 0.045, ventanaBarridoMs = 400, distanciaBarrido = 0.5) {
    this.umbralPinza = umbralPinza;
    this.ventanaBarridoMs = ventanaBarridoMs;
    this.distanciaBarrido = distanciaBarrido;
  }

  procesar(landmarks: Landmark[] | undefined, ahoraMs: number): OrbitGesto[] {
    const pulgar = landmarks?.[4];
    const indice = landmarks?.[8];
    if (!pulgar || !indice) {
      this.pinzando = false;
      this.historial = [];
      return [];
    }
    const x = 1 - indice.x;
    const y = indice.y;
    const gestos: OrbitGesto[] = [{ tipo: 'cursor', x, y }];

    const { pinza } = esPinza(landmarks, this.umbralPinza);
    if (pinza && !this.pinzando) gestos.push({ tipo: 'pinza', x, y });
    this.pinzando = pinza;
    // La pinza no debe cerrar el panel que acaba de abrir ni iniciar un barrido.
    if (pinza) {
      this.historial = [];
      return gestos;
    }

    this.historial.push({ x, t: ahoraMs });
    this.historial = this.historial.filter((h) => ahoraMs - h.t <= this.ventanaBarridoMs);
    // Si la mano empezó en el centro, comparar solo con el punto más antiguo
    // ignoraría el tramo completo de izquierda a derecha (o viceversa).
    if (
      ahoraMs - this.ultimoBarrido > 1000 &&
      this.historial.some((h) => Math.abs(x - h.x) >= this.distanciaBarrido)
    ) {
      this.ultimoBarrido = ahoraMs;
      this.historial = [];
      gestos.push({ tipo: 'barrido' });
    }
    return gestos;
  }
}
