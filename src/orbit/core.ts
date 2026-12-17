/**
 * Orbit: núcleo puro (sin red, sin DOM) de la interfaz espacial tipo Jarvis.
 *
 * Una orden hablada se descompone en intenciones (tareas, correo, resultados,
 * música, cerrar) que se ejecutan en paralelo con herramientas inyectadas;
 * cada resultado es un panel flotante. Los gestos de mano (pinza = clic,
 * barrido = cerrar todo) se detectan aquí a partir de landmarks, para poder
 * probarlos sin webcam. La página (page.ts) solo pinta y captura.
 */

export type OrbitIntent = 'tareas' | 'correo' | 'resultados' | 'musica' | 'cerrar';

export interface OrbitPanel {
  id: string;
  intent: OrbitIntent;
  titulo: string;
  lineas: string[];
  /** Enlace opcional que la página abre solo si la persona hace pinza/clic. */
  url?: string;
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
  ['resultados', /\b(resultados?|scores?|marcadores?|partidos?|nba|nfl|f[uú]tbol)\b/i],
  ['musica', /\b(m[uú]sica|music|spotify|canci[oó]n|pon algo|play)\b/i],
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
      resumen: 'No he entendido qué paneles abrir. Prueba: «tareas, correo, resultados y música».',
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
      'Conecta Gmail en Asistenta (tras su flag) para ver aquí tu bandeja.',
    ),
    sinConectar('resultados', 'Resultados', 'Sin fuente de resultados conectada todavía.'),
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

// --- Gestos de mano -------------------------------------------------------

export interface Landmark {
  x: number;
  y: number;
}

export type OrbitGesto =
  | { tipo: 'cursor'; x: number; y: number }
  | { tipo: 'pinza'; x: number; y: number }
  | { tipo: 'barrido' };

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

    const distancia = Math.hypot(pulgar.x - indice.x, pulgar.y - indice.y);
    const pinza = distancia < this.umbralPinza;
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
