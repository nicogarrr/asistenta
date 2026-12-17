/**
 * Política de proactividad determinista desde la entrevista consentida.
 *
 * Hasta aquí las respuestas de «avisos», «frecuencia-avisos» y «horarios»
 * solo orientaban al modelo dentro de la nota del turno: decir «mínima,
 * solo lo urgente, no molestar después de las 23» no cambiaba ni el
 * presupuesto ni el silencio del árbitro de avisos, que seguía gobernado
 * solo por `/avisos` y la rutina declarada. Este módulo convierte esas
 * respuestas —solo las aplicables, es decir con consentimiento de su
 * categoría; quien llama filtra— en una política que el árbitro hace
 * cumplir igual en todos los carriles.
 *
 * Conservador por diseño, porque parsea texto libre de cualquier persona:
 * - Solo frases claras producen efecto. Lo ambiguo no inventa política:
 *   el campo queda a null y manda lo de antes (`/avisos` + rutina).
 * - La política solo ESTRECHA, nunca afloja: el presupuesto es un techo
 *   que se combina con el del ritmo quedándose el menor, el cooldown es
 *   un suelo que se combina quedándose el mayor, y «mucha» no sube
 *   ningún tope (para eso está `/avisos`, una orden expresa y visible).
 * - «Solo urgente» frena lo normal y lo bajo; lo alto y lo crítico siguen
 *   pasando, igual que con la pausa por descartes: pedir poca
 *   proactividad no puede silenciar un plazo que vence.
 * - El silencio de la entrevista («no molestar después de las 23») se
 *   suma al silencio de serie y al sueño de la rutina; no los sustituye.
 * - Revocar la categoría borra las respuestas (entrevista.ts), así que
 *   la política desaparece sola en el siguiente intento: no hay estado
 *   derivado que pueda quedarse huérfano.
 *
 * Puro y sin imports: recibe respuestas ya filtradas por consentimiento
 * y devuelve la política; el árbitro (arbitro-avisos.ts) la aplica.
 */

export interface RespuestaAplicable {
  preguntaId: string;
  categoria: string;
  texto: string | null;
}

export type NivelProactividad = 'minima' | 'normal' | 'mucha';

export interface PoliticaProactividad {
  /** Nivel declarado en «frecuencia-avisos», si se entendió. */
  nivel: NivelProactividad | null;
  /** Techo de avisos no críticos/24 h que pidió la persona (solo baja). */
  presupuestoMax: number | null;
  /** Separación mínima entre avisos normal/baja, en ms (solo sube). */
  cooldownMinMs: number | null;
  /** «Solo lo urgente»: lo normal y lo bajo no salen por iniciativa propia. */
  soloUrgente: boolean;
  /** «Nada de resúmenes»: el carril de briefing/resumen no sale solo. */
  sinResumenes: boolean;
  /** Silencio declarado en «horarios»: minutos locales [desde, hasta). */
  silencio: { desdeMin: number; hastaMin: number } | null;
}

export const POLITICA_VACIA: PoliticaProactividad = {
  nivel: null,
  presupuestoMax: null,
  cooldownMinMs: null,
  soloUrgente: false,
  sinResumenes: false,
  silencio: null,
};

/** ¿La política cambia algo frente a no tener entrevista? */
export function politicaActiva(p: PoliticaProactividad): boolean {
  return (
    p.presupuestoMax !== null ||
    p.cooldownMinMs !== null ||
    p.soloUrgente ||
    p.sinResumenes ||
    p.silencio !== null
  );
}

const norm = (t: string): string =>
  t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function horaMin(h: string, m?: string): number | null {
  const hh = Number(h);
  const mm = m ? Number(m) : 0;
  return hh <= 23 && mm <= 59 ? hh * 60 + mm : null;
}

/**
 * Silencio desde «horarios»: solo con una frase de no-molestar explícita.
 * «no molestar después de las 23» → 23:00–08:00 (hasta las 8 si no dice
 * otra cosa: es el fin de silencio de serie, no una invención nueva).
 * «no molestar antes de las 9» → 22:00–09:00. Con las dos, manda el par.
 * «trabajo 9–18» sin no-molestar NO crea silencio: trabajar no es dormir.
 */
function silencioDesde(texto: string): { desdeMin: number; hastaMin: number } | null {
  const t = norm(texto);
  if (!/(no molestar|no me escribas|no escribir|silencio|sin avisos|no avisar)/.test(t)) {
    return null;
  }
  const despues = /(?:despues|a partir) de las? (\d{1,2})(?:[:.h](\d{2}))?/.exec(t);
  const antes = /antes de las? (\d{1,2})(?:[:.h](\d{2}))?/.exec(t);
  const desde = despues ? horaMin(despues[1] ?? '', despues[2]) : null;
  const hasta = antes ? horaMin(antes[1] ?? '', antes[2]) : null;
  if (desde === null && hasta === null) return null;
  return { desdeMin: desde ?? 22 * 60, hastaMin: hasta ?? 8 * 60 };
}

function nivelDesde(texto: string): NivelProactividad | null {
  const t = norm(texto);
  // Negaciones primero: «nada de mucha proactividad» no es «mucha».
  if (/\b(minima|poca|poco|muy poca|casi nada|nada)\b/.test(t)) return 'minima';
  if (/\b(mucha|mucho|alta|toda|sin limite)\b/.test(t)) return 'mucha';
  if (/\b(normal|media|moderada|la de siempre)\b/.test(t)) return 'normal';
  return null;
}

/**
 * Política desde las respuestas APLICABLES de la entrevista (con texto y
 * consentimiento; el filtro es de quien llama, ver contexto.ts). Sin
 * respuestas de proactividad/rutinas devuelve la política vacía.
 */
export function politicaDesdeRespuestas(
  respuestas: readonly RespuestaAplicable[],
): PoliticaProactividad {
  const p: PoliticaProactividad = { ...POLITICA_VACIA };
  for (const r of respuestas) {
    if (!r.texto) continue;
    if (r.preguntaId === 'frecuencia-avisos') {
      p.nivel = nivelDesde(r.texto);
    } else if (r.preguntaId === 'avisos') {
      const t = norm(r.texto);
      if (
        /(solo (de )?lo urgente|solo urgentes|solo si es urgente|nada que no sea urgente)/.test(t)
      ) {
        p.soloUrgente = true;
      }
      if (/(nada de resumenes|sin resumenes|no quiero resumenes|nada de briefing)/.test(t)) {
        p.sinResumenes = true;
      }
      // Un tope dicho en llano («máximo 2 avisos al día») manda como techo.
      const tope = /(?:maximo|max|hasta|no mas de) (\d{1,2}) avisos/.exec(t);
      if (tope) {
        const n = Number(tope[1]);
        if (n >= 1 && n <= 50) p.presupuestoMax = n;
      }
    } else if (r.preguntaId === 'horarios') {
      p.silencio = silencioDesde(r.texto) ?? p.silencio;
    }
  }
  // El nivel estrecha como el ritmo /avisos (minimo=3, menos=6): los
  // mismos números que ya conoce la persona, no una escala nueva.
  if (p.nivel === 'minima') {
    p.presupuestoMax = Math.min(p.presupuestoMax ?? 3, 3);
    p.cooldownMinMs = 2 * 3_600_000;
  } else if (p.nivel === 'normal') {
    p.presupuestoMax = Math.min(p.presupuestoMax ?? 6, 6);
    p.cooldownMinMs = 30 * 60_000;
  }
  // «mucha» no afloja nada: sin techo ni suelo nuevos.
  return p;
}

/** ¿Cae ese minuto local dentro del silencio declarado? Cruza medianoche. */
export function enSilencioPolitica(p: PoliticaProactividad, minutoLocal: number): boolean {
  if (!p.silencio) return false;
  const { desdeMin, hastaMin } = p.silencio;
  if (desdeMin === hastaMin) return false;
  return desdeMin < hastaMin
    ? minutoLocal >= desdeMin && minutoLocal < hastaMin
    : minutoLocal >= desdeMin || minutoLocal < hastaMin;
}

const hhmm = (min: number): string =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/**
 * Línea compacta y auditable de lo que la política hace cumplir, para la
 * nota del turno y las evals personales: la persona (y la batería) ven el
 * efecto concreto, no solo su respuesta en bruto. '' si no hay política.
 */
export function resumenPolitica(p: PoliticaProactividad): string {
  if (!politicaActiva(p)) return '';
  const partes: string[] = [];
  if (p.soloUrgente) partes.push('solo urgente (normal/bajo no sale solo)');
  if (p.sinResumenes) partes.push('sin resúmenes por iniciativa propia');
  if (p.presupuestoMax !== null) partes.push(`máx ${p.presupuestoMax} avisos/día`);
  if (p.cooldownMinMs !== null) {
    partes.push(`≥${Math.round(p.cooldownMinMs / 60_000)} min entre avisos`);
  }
  if (p.silencio) partes.push(`silencio ${hhmm(p.silencio.desdeMin)}–${hhmm(p.silencio.hastaMin)}`);
  return `proactividad aplicada: ${partes.join('; ')}`;
}
