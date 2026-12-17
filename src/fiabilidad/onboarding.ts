/**
 * Onboarding guiado: la primera semana sin muro de comandos.
 *
 * El /help completo abruma a un usuario nuevo (auditoría 2026-12-12). Esto
 * es la versión guiada: pasos cortos en orden, uno cada vez, con el porqué
 * en llano, saltables los opcionales y reanudables donde se dejó. El estado
 * es puro y serializable; `pa fiabilidad onboarding` lo enseña y lo avanza.
 */

export interface PasoOnboarding {
  id: string;
  titulo: string;
  /** Qué hacer, en una frase, sin jerga. */
  ayuda: string;
  opcional: boolean;
}

export const PASOS_ONBOARDING: readonly PasoOnboarding[] = [
  {
    id: 'modelo',
    titulo: 'Conectar el modelo',
    ayuda: 'Ejecuta «pa setup» y pega tu clave: sin modelo no hay asistente.',
    opcional: false,
  },
  {
    id: 'telegram',
    titulo: 'Hablar por Telegram',
    ayuda: 'Crea tu bot con @BotFather y pon el token en el .env para escribirle desde el móvil.',
    opcional: false,
  },
  {
    id: 'memoria',
    titulo: 'Presentarte',
    ayuda: 'Cuéntale tu nombre, tu ciudad y dos cosas que debe recordar siempre.',
    opcional: false,
  },
  {
    id: 'recordatorio',
    titulo: 'Primer recordatorio',
    ayuda: 'Pídele «recuérdame mañana a las 9…» y comprueba que llega.',
    opcional: true,
  },
  {
    id: 'feed',
    titulo: 'Tu feed personal',
    ayuda:
      'En Telegram, «/feed» enseña tu feed y «/briefings feed 18:00 on» lo programa: ideas de tus temas, sin ruido nocturno.',
    opcional: true,
  },
  {
    id: 'dispositivos',
    titulo: 'Emparejar otro dispositivo',
    ayuda:
      'Con PA_DISPOSITIVOS=1, «pa fiabilidad dispositivos codigo móvil» da un código de un solo uso.',
    opcional: true,
  },
  {
    id: 'copias',
    titulo: 'Copias de seguridad',
    ayuda:
      'Configura PA_BACKUP_DIR y prueba una restauración: una copia sin probar no es una copia.',
    opcional: true,
  },
];

export interface EstadoOnboarding {
  hechos: string[];
  saltados: string[];
}

export const ONBOARDING_VACIO: EstadoOnboarding = { hechos: [], saltados: [] };

const IDS = new Set(PASOS_ONBOARDING.map((p) => p.id));

export function parseOnboarding(raw: unknown): EstadoOnboarding {
  if (!raw || typeof raw !== 'object') return ONBOARDING_VACIO;
  const r = raw as Record<string, unknown>;
  const lista = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && IDS.has(x)) : [];
  return { hechos: lista(r.hechos), saltados: lista(r.saltados) };
}

/** Siguiente paso pendiente, o undefined si la guía está terminada. */
export function siguientePaso(estado: EstadoOnboarding): PasoOnboarding | undefined {
  const cerrados = new Set([...estado.hechos, ...estado.saltados]);
  return PASOS_ONBOARDING.find((p) => !cerrados.has(p.id));
}

export function progresoOnboarding(estado: EstadoOnboarding): {
  cerrados: number;
  total: number;
  porcentaje: number;
  terminado: boolean;
} {
  const cerrados = new Set([...estado.hechos, ...estado.saltados]).size;
  const total = PASOS_ONBOARDING.length;
  return {
    cerrados,
    total,
    porcentaje: total === 0 ? 100 : Math.round((cerrados / total) * 100),
    terminado: cerrados >= total,
  };
}

export function marcarPaso(estado: EstadoOnboarding, id: string): EstadoOnboarding {
  if (!IDS.has(id)) throw new Error(`paso desconocido: ${id}`);
  return {
    hechos: [...new Set([...estado.hechos, id])],
    saltados: estado.saltados.filter((s) => s !== id),
  };
}

/** Solo se saltan los opcionales: modelo/Telegram/memoria son el mínimo viable. */
export function saltarPaso(estado: EstadoOnboarding, id: string): EstadoOnboarding {
  const paso = PASOS_ONBOARDING.find((p) => p.id === id);
  if (!paso) throw new Error(`paso desconocido: ${id}`);
  if (!paso.opcional) throw new Error(`«${paso.titulo}» no se puede saltar: es de lo básico`);
  return {
    hechos: estado.hechos.filter((h) => h !== id),
    saltados: [...new Set([...estado.saltados, id])],
  };
}

/** Checklist en llano con el siguiente paso destacado. */
export function renderOnboarding(estado: EstadoOnboarding): string {
  const progreso = progresoOnboarding(estado);
  const siguiente = siguientePaso(estado);
  const lineas = [
    `Primeros pasos: ${progreso.cerrados}/${progreso.total} (${progreso.porcentaje}%)`,
  ];
  for (const paso of PASOS_ONBOARDING) {
    const marca = estado.hechos.includes(paso.id)
      ? '✓'
      : estado.saltados.includes(paso.id)
        ? '–'
        : paso.id === siguiente?.id
          ? '→'
          : '·';
    lineas.push(`${marca} ${paso.titulo}${paso.opcional ? ' (opcional)' : ''}`);
  }
  if (siguiente) lineas.push('', `Siguiente: ${siguiente.titulo}. ${siguiente.ayuda}`);
  else lineas.push('', 'Guía terminada. A partir de aquí, pídele cosas sin más.');
  return lineas.join('\n');
}
