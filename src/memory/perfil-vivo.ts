/**
 * Perfil vivo: aprendizaje personal SOLO con consentimiento explícito por
 * categoría, con procedencia y confianza por hecho, relaciones declaradas
 * (nunca inferidas) y prueba visible de qué preferencia cambió qué.
 *
 * Reglas que protege este módulo (genérico, para cualquier persona):
 * - Por defecto NO se aprende nada solo: cada categoría nace sin
 *   consentimiento y solo el dueño lo concede (`/perfil consentimiento
 *   <categoría> sí`), revocable en cualquier momento. Revocar también
 *   olvida los hechos aprendidos de esa categoría si así se pide.
 * - Lo que el dueño declara en el momento («recuerda que…», `/perfil
 *   guardar …`) es consentimiento explícito para ESE hecho y se guarda con
 *   procedencia «declarado» y confianza 1. Lo inferido o repetido (auto)
 *   exige el consentimiento previo de su categoría.
 * - Categorías sensibles (salud, finanzas, creencias): jamás se infieren,
 *   ni con consentimiento. Solo entran si el dueño las declara él mismo.
 * - Relaciones: personas y grupos con la relación que el dueño declaró
 *   («Lucía es mi hermana»). Nunca se deduce una relación ni un atributo
 *   sensible de un tercero a partir de menciones.
 * - Preferencias aplicadas y demostradas: cada vez que una preferencia del
 *   perfil cambia una respuesta o acción queda registrada (qué preferencia,
 *   qué efecto, cuándo, en qué superficie) y se puede consultar con
 *   `/perfil aplicaciones`. Sin registro no se afirma que se aplicó.
 *
 * El estado vive junto al fichero del perfil de cada propietario
 * (`consentimientos.json`, `aplicaciones.json` en su mismo directorio), así
 * que funciona igual para cualquier persona y superficie. GerarAI u otros
 * conectores no intervienen: son opcionales y ajenos a este módulo.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { revocarPorCategoriaPerfil } from '../personal/entrevista.js';
import { AlmacenPersonal, PERSONAL_FILE } from '../personal/estado.js';
import { foldAccents } from '../text.js';
import { type OwnerProfile, type ProfileFact, profileFactPromptLine } from './profile.js';

export const CATEGORIAS_PERFIL = [
  'identidad',
  'preferencias',
  'relaciones',
  'rutinas',
  'trabajo',
  'hogar',
  'intereses',
  'salud',
  'finanzas',
  'creencias',
] as const;
export type CategoriaPerfil = (typeof CATEGORIAS_PERFIL)[number];

/** Nunca inferidas: solo entran declaradas por el propio dueño. */
export const CATEGORIAS_SENSIBLES: ReadonlySet<CategoriaPerfil> = new Set([
  'salud',
  'finanzas',
  'creencias',
]);

export function esCategoria(valor: string): valor is CategoriaPerfil {
  return (CATEGORIAS_PERFIL as readonly string[]).includes(valor);
}

function fold(texto: string): string {
  return foldAccents(texto.toLowerCase());
}

/**
 * Categoría probable de un hecho, para pedir/aplicar el consentimiento que
 * toca. Es una clasificación del texto que el dueño ya dijo, no una
 * inferencia de atributos: ante la duda, «preferencias» (la menos sensible
 * de las que se aprenden solas) o «identidad» si habla de quién es.
 */
export function clasificarCategoria(texto: string): CategoriaPerfil {
  const t = fold(texto);
  if (/\b(alergi|diabet|celiac|intoleran|medic|enferm|discapac|salud|dieta por)\w*/.test(t))
    return 'salud';
  if (/\b(sueldo|salario|hipoteca|deuda|ahorr|invers|banco|cuenta corriente|dinero)\w*/.test(t))
    return 'finanzas';
  if (/\b(religion|catolic|musulman|judio|evangelic|ateo|politic|voto|partido)\w*/.test(t))
    return 'creencias';
  if (/^(mi|mis)\s+\w+\s+(es|son|se llama|se llaman|vive|viven|trabaja)\b/.test(t))
    return 'relaciones';
  if (
    /\b(prefier\w*|le gusta|me gusta|no me gusta|me encanta|odio|no me escribas|no me llames|responde|hablame|en espanol|en ingles|breve|directo|con listas)\b/.test(
      t,
    )
  )
    return 'preferencias';
  if (/\b(cada (dia|manana|noche|semana)|suelo|rutina|me levanto|me acuesto|entreno)\b/.test(t))
    return 'rutinas';
  if (/\b(trabajo|oficina|jefe|empresa|remoto|turnos)\b/.test(t)) return 'trabajo';
  if (/\b(vivo en|mi casa|mi piso|mi barrio|mudanza)\b/.test(t)) return 'hogar';
  if (/\b(me llamo|soy de|naci|tengo \d+ anos|cumpleanos)\b/.test(t)) return 'identidad';
  return 'intereses';
}

// ---------------------------------------------------------------------------
// Consentimiento por categoría
// ---------------------------------------------------------------------------

export interface Consentimiento {
  categoria: CategoriaPerfil;
  concedido: boolean;
  /** Cuándo lo decidió el dueño (ISO). */
  fecha: string;
  /** Cómo: siempre una orden explícita suya. */
  via: 'comando' | 'declarado';
}

function escribirAtomico(ruta: string, datos: unknown): void {
  mkdirSync(dirname(ruta), { recursive: true });
  const tmp = `${ruta}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(datos, null, 2)}\n`, 'utf8');
  renameSync(tmp, ruta);
}

function leerJson(ruta: string): unknown {
  try {
    if (!existsSync(ruta)) return null;
    return JSON.parse(readFileSync(ruta, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/** Consentimientos de un propietario; sin fichero = nada concedido. */
export class ConsentimientosPerfil {
  readonly ruta: string;

  constructor(ruta: string) {
    this.ruta = ruta;
  }

  /** Junto al fichero del perfil de ese propietario. */
  static juntoA(perfil: OwnerProfile): ConsentimientosPerfil {
    return new ConsentimientosPerfil(join(dirname(perfil.file), 'consentimientos.json'));
  }

  listar(): Consentimiento[] {
    const raw = leerJson(this.ruta);
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (c): c is Consentimiento =>
        !!c &&
        typeof c === 'object' &&
        esCategoria(String((c as Consentimiento).categoria)) &&
        typeof (c as Consentimiento).concedido === 'boolean',
    );
  }

  concedido(categoria: CategoriaPerfil): boolean {
    return this.listar().some((c) => c.categoria === categoria && c.concedido);
  }

  decidir(
    categoria: CategoriaPerfil,
    concedido: boolean,
    via: Consentimiento['via'] = 'comando',
    ahora: Date = new Date(),
  ): Consentimiento {
    const resto = this.listar().filter((c) => c.categoria !== categoria);
    const entrada: Consentimiento = {
      categoria,
      concedido,
      fecha: ahora.toISOString(),
      via,
    };
    escribirAtomico(this.ruta, [...resto, entrada]);
    return entrada;
  }
}

// ---------------------------------------------------------------------------
// Aprender un hecho (la puerta de consentimiento)
// ---------------------------------------------------------------------------

export type ResultadoAprender =
  | { ok: true; hecho: ProfileFact }
  | { ok: false; motivo: 'sin-consentimiento' | 'sensible-inferido'; categoria: CategoriaPerfil };

export interface HechoNuevo {
  texto: string;
  categoria?: CategoriaPerfil;
  /** 'user' = lo declaró él; 'auto'/'assistant' = aprendido/inferido. */
  source: ProfileFact['source'];
  /** 0..1; declarado = 1, repetido = según repeticiones, inferido < 0,8. */
  confianza?: number;
  detalleProcedencia?: string;
  relacion?: ProfileFact['relacion'];
}

/**
 * Única puerta para aprender del dueño. Declarado por él: entra (es su
 * consentimiento explícito para ese hecho). Aprendido/inferido: solo con
 * consentimiento previo de la categoría, y nunca en categorías sensibles.
 */
export function aprenderHecho(
  perfil: OwnerProfile,
  consentimientos: ConsentimientosPerfil,
  nuevo: HechoNuevo,
): ResultadoAprender {
  const categoria = nuevo.categoria ?? clasificarCategoria(nuevo.texto);
  const declarado = nuevo.source === 'user';
  if (!declarado && CATEGORIAS_SENSIBLES.has(categoria)) {
    return { ok: false, motivo: 'sensible-inferido', categoria };
  }
  if (!declarado && !consentimientos.concedido(categoria)) {
    return { ok: false, motivo: 'sin-consentimiento', categoria };
  }
  const confianza = declarado ? 1 : Math.min(0.95, Math.max(0, nuevo.confianza ?? 0.6));
  const hecho = perfil.add(nuevo.texto, {
    source: nuevo.source,
    tags: [categoria],
    categoria,
    confianza,
    procedencia: {
      tipo: declarado ? 'declarado' : nuevo.source === 'auto' ? 'repetido' : 'inferido',
      detalle: nuevo.detalleProcedencia,
      fecha: new Date().toISOString(),
    },
    relacion: nuevo.relacion,
  });
  return { ok: true, hecho };
}

/**
 * Relación declarada por el dueño («Lucía es mi hermana», «el equipo de
 * pádel es mi grupo de los jueves»). Sin declaración suya no hay relación:
 * este es el único camino y exige `declaradaPorDueno: true`.
 */
export function declararRelacion(
  perfil: OwnerProfile,
  consentimientos: ConsentimientosPerfil,
  input: {
    nombre: string;
    tipo: 'persona' | 'grupo';
    relacion: string;
    declaradaPorDueno: boolean;
  },
): ResultadoAprender {
  const nombre = input.nombre.replace(/\s+/g, ' ').trim();
  const relacion = input.relacion.replace(/\s+/g, ' ').trim();
  if (!input.declaradaPorDueno || !nombre || !relacion) {
    return { ok: false, motivo: 'sin-consentimiento', categoria: 'relaciones' };
  }
  return aprenderHecho(perfil, consentimientos, {
    texto: `${nombre} es ${relacion}`,
    categoria: 'relaciones',
    source: 'user',
    detalleProcedencia: 'relación declarada por el dueño',
    relacion: { nombre, tipo: input.tipo, relacion },
  });
}

export function relacionesDeclaradas(perfil: OwnerProfile): ProfileFact[] {
  return perfil
    .load()
    .filter((f) => f.supersededBy === null && f.categoria === 'relaciones' && f.relacion);
}

// ---------------------------------------------------------------------------
// Preferencias aplicadas, con prueba
// ---------------------------------------------------------------------------

export interface AplicacionPreferencia {
  hechoId: string;
  preferencia: string;
  /** Qué cambió en concreto («respuesta en español», «sin avisos antes de las 9»). */
  efecto: string;
  superficie: string;
  fecha: string;
}

const MAX_APLICACIONES = 200;

/** Registro consultable de preferencias que de verdad cambiaron algo. */
export class RegistroAplicaciones {
  readonly ruta: string;

  constructor(ruta: string) {
    this.ruta = ruta;
  }

  static juntoA(perfil: OwnerProfile): RegistroAplicaciones {
    return new RegistroAplicaciones(join(dirname(perfil.file), 'aplicaciones.json'));
  }

  listar(): AplicacionPreferencia[] {
    const raw = leerJson(this.ruta);
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (a): a is AplicacionPreferencia =>
        !!a &&
        typeof a === 'object' &&
        typeof (a as AplicacionPreferencia).preferencia === 'string' &&
        typeof (a as AplicacionPreferencia).efecto === 'string',
    );
  }

  registrar(aplicacion: Omit<AplicacionPreferencia, 'fecha'>, ahora: Date = new Date()): void {
    const todas = [...this.listar(), { ...aplicacion, fecha: ahora.toISOString() }];
    escribirAtomico(this.ruta, todas.slice(-MAX_APLICACIONES));
  }

  texto(ultimas = 10): string {
    const todas = this.listar();
    if (!todas.length)
      return 'Todavía no he aplicado ninguna preferencia de tu perfil a una respuesta o acción.';
    const lineas = todas
      .slice(-ultimas)
      .map((a) => `- (${a.fecha.slice(0, 10)}, ${a.superficie}) «${a.preferencia}» → ${a.efecto}`);
    return `Preferencias aplicadas (qué cambió cada una):\n${lineas.join('\n')}`;
  }
}

/** Efectos deterministas conocidos de una preferencia sobre la respuesta. */
const EFECTOS: ReadonlyArray<{ patron: RegExp; efecto: string }> = [
  { patron: /en espanol|castellano/, efecto: 'respuesta en español' },
  { patron: /en ingles/, efecto: 'respuesta en inglés' },
  { patron: /en portugues|en brasileno/, efecto: 'respuesta en portugués brasileño' },
  { patron: /breve|directo|al grano|sin rodeos/, efecto: 'respuesta breve y directa' },
  { patron: /con listas|en lista|puntos/, efecto: 'respuesta en lista' },
  { patron: /sin listas|en prosa/, efecto: 'respuesta en prosa, sin listas' },
  {
    patron: /no me escribas antes de las (\d{1,2})/,
    efecto: 'sin mensajes proactivos antes de esa hora',
  },
  { patron: /no me llames/, efecto: 'sin llamadas; solo mensajes' },
];

/**
 * Solo el bloque inicial ya renderizado para esta petición. No buscamos en
 * citas, historial ni otras notas, ni fiamos una referencia a un ID recortado
 * o ambiguo. Un mismo ID dos veces no identifica una frase concreta.
 */
function perfilVisible(contexto: string | undefined): Map<string, string | null> {
  const lines = new Map<string, string | null>();
  const open = '<perfil>\n';
  const close = '\n</perfil>';
  if (!contexto?.startsWith(open)) return lines;
  const end = contexto.indexOf(close, open.length);
  const next = contexto.charAt(end + close.length);
  if (end < 0 || (next && next !== '\n')) return lines;
  for (const line of contexto.slice(open.length, end).split('\n')) {
    const id = /^- \[([^\]]+)\] \(/.exec(line)?.[1];
    // Una etiqueta literal puede acabar en el bloque volátil al partir el
    // contexto. No referenciamos una línea que el modelo podría ver partida.
    if (id) lines.set(id, lines.has(id) || line.includes('<') ? null : line);
  }
  return lines;
}

/**
 * Preferencias vigentes que aplican a este turno, con su efecto concreto.
 * Registra cada aplicación (la prueba) y devuelve la nota para el prompt:
 * el modelo sabe qué debe cambiar y el dueño puede auditarlo después.
 */
export function aplicarPreferencias(
  perfil: OwnerProfile,
  registro: RegistroAplicaciones,
  superficie: string,
  /** Nota de contexto que recibirá este turno; sin ella se conserva la cita. */
  contexto?: string,
): { nota: string; aplicadas: AplicacionPreferencia[] } {
  const preferencias = perfil
    .load()
    .filter(
      (f) =>
        f.supersededBy === null &&
        (f.categoria === 'preferencias' || clasificarCategoria(f.text) === 'preferencias'),
    );
  const aplicadas: AplicacionPreferencia[] = [];
  const visibles = perfilVisible(contexto);
  const ids = new Set<string>();
  const ambiguos = new Set<string>();
  for (const { id } of preferencias) {
    if (ids.has(id)) ambiguos.add(id);
    ids.add(id);
  }
  const lineas: string[] = [];
  for (const hecho of preferencias) {
    const t = fold(hecho.text);
    const efecto = EFECTOS.find((e) => e.patron.test(t))?.efecto;
    if (!efecto) continue;
    const aplicacion: AplicacionPreferencia = {
      hechoId: hecho.id,
      preferencia: hecho.text,
      efecto,
      superficie,
      fecha: new Date().toISOString(),
    };
    registro.registrar(aplicacion);
    aplicadas.push(aplicacion);
    const ref = `[${hecho.id}]`;
    const cita = `«${hecho.text}»`;
    const duplicada =
      !ambiguos.has(hecho.id) &&
      visibles.get(hecho.id) === profileFactPromptLine(hecho) &&
      Buffer.byteLength(ref, 'utf8') < Buffer.byteLength(cita, 'utf8');
    // La cita íntegra queda en <perfil> y en el registro. Si no está en el
    // prompt (tope, deduplicación, nueva revisión), la nota sigue siendo autónoma.
    lineas.push(`- ${duplicada ? ref : cita} → ${efecto}`);
  }
  if (!aplicadas.length) return { nota: '', aplicadas };
  const nota = ['<preferencias-aplicadas>', ...lineas, '</preferencias-aplicadas>'].join('\n');
  return { nota, aplicadas };
}

// ---------------------------------------------------------------------------
// Comando /perfil (parte nueva; null = no es de este módulo)
// ---------------------------------------------------------------------------

export interface ContextoComandoPerfil {
  perfil: OwnerProfile;
  consentimientos: ConsentimientosPerfil;
  aplicaciones: RegistroAplicaciones;
}

function lineaHecho(f: ProfileFact): string {
  const categoria = f.categoria ?? clasificarCategoria(f.text);
  const confianza =
    f.confianza === undefined ? '' : `, confianza ${Math.round(f.confianza * 100)}%`;
  const procedencia = f.procedencia
    ? `, ${f.procedencia.tipo}${f.procedencia.detalle ? `: ${f.procedencia.detalle}` : ''} (${f.procedencia.fecha.slice(0, 10)})`
    : `, fuente ${f.source} (${f.updatedAt.slice(0, 10)})`;
  return `- [${f.id}] (${categoria}${confianza}${procedencia}) ${f.text}`;
}

export function textoListarPerfil(perfil: OwnerProfile): string {
  const hechos = perfil.load().filter((f) => f.supersededBy === null);
  if (!hechos.length)
    return 'Aún no sé nada de ti. Cuéntame lo que quieras que recuerde, o mira /perfil consentimiento.';
  return `Perfil vivo (${hechos.length}):\n${hechos.map(lineaHecho).join('\n')}\n\nCorregir: /perfil corregir <id> <texto nuevo>. Olvidar: /perfil olvidar <id|texto>.`;
}

/**
 * Subcomandos del perfil vivo. Devuelve el texto a responder, o null si el
 * subcomando no es de aquí (listar/guardar/buscar/olvidar/migrar/exportar
 * siguen en cli.ts, que delega en este módulo para guardar y listar).
 */
export function comandoPerfilVivo(args: string, ctx: ContextoComandoPerfil): string | null {
  const limpio = args.trim();
  const [subRaw, ...rest] = limpio.split(/\s+/).filter(Boolean);
  const sub = fold(subRaw ?? '');
  const resto = rest.join(' ').trim();

  if (sub === 'consentimiento' || sub === 'consentimientos' || sub === 'permisos') {
    const [categoriaRaw, decisionRaw] = rest;
    if (!categoriaRaw) {
      const concedidas = new Set(
        ctx.consentimientos
          .listar()
          .filter((c) => c.concedido)
          .map((c) => c.categoria),
      );
      const lineas = CATEGORIAS_PERFIL.map(
        (c) =>
          `- ${c}${CATEGORIAS_SENSIBLES.has(c) ? ' (sensible: nunca se infiere)' : ''}: ${
            concedidas.has(c) ? 'puedo aprender solo' : 'no aprendo solo'
          }`,
      );
      return `Consentimiento por categoría (sin tu sí, no aprendo nada solo):\n${lineas.join('\n')}\n\nCambiar: /perfil consentimiento <categoría> sí|no. Lo que me declares tú («recuerda que…») se guarda siempre, con su procedencia.`;
    }
    const categoria = fold(categoriaRaw);
    if (!esCategoria(categoria))
      return `Categoría no válida. Son: ${CATEGORIAS_PERFIL.join(', ')}.`;
    const decision = fold(decisionRaw ?? '');
    if (decision === 'si' || decision === 'sí') {
      ctx.consentimientos.decidir(categoria, true);
      return CATEGORIAS_SENSIBLES.has(categoria)
        ? `Vale: «${categoria}» es sensible, así que nunca lo inferiré; solo guardaré lo que declares tú.`
        : `Vale: puedo aprender solo hechos de «${categoria}». Cada uno llevará su procedencia y confianza, y podrás corregirlo u olvidarlo.`;
    }
    if (decision === 'no') {
      ctx.consentimientos.decidir(categoria, false);
      const olvidados = ctx.perfil.olvidarCategoria(categoria, { soloAprendidos: true });
      // Un «no» vale en todas las superficies: también revoca la categoría
      // equivalente de la entrevista de onboarding y borra sus respuestas
      // (personal.json vive junto a profile/, en el directorio de estado).
      let entrevista = '';
      try {
        const stateDir = dirname(dirname(ctx.perfil.file));
        if (existsSync(join(stateDir, PERSONAL_FILE))) {
          const almacen = new AlmacenPersonal(stateDir);
          const antes = almacen.cargar();
          const despues = revocarPorCategoriaPerfil(antes, categoria);
          if (despues !== antes) {
            almacen.guardar(despues);
            entrevista = ' También he revocado y borrado esa parte de tu entrevista personal.';
          }
        }
      } catch {
        entrevista = '';
      }
      return `Hecho: dejo de aprender solo «${categoria}»${olvidados ? ` y he olvidado ${olvidados} hecho(s) aprendido(s) de esa categoría` : ''}.${entrevista} Lo que declaraste tú sigue; bórralo con /perfil olvidar si quieres.`;
    }
    return 'Uso: /perfil consentimiento <categoría> sí|no';
  }

  if (sub === 'corregir' || sub === 'correccion') {
    const [id, ...texto] = rest;
    if (!id || !texto.join(' ').trim())
      return 'Uso: /perfil corregir <id> <texto nuevo> (el id sale en /perfil listar).';
    const corregido = ctx.perfil.update(id, { text: texto.join(' ').trim() });
    return corregido
      ? `Corregido: «${corregido.text}» (la versión anterior queda en el historial exportable).`
      : 'No encuentro un hecho vigente con ese id. Mira /perfil listar.';
  }

  if (sub === 'relaciones') {
    if (!resto) {
      const relaciones = relacionesDeclaradas(ctx.perfil);
      return relaciones.length
        ? `Relaciones que me declaraste:\n${relaciones
            .map((f) => `- ${f.relacion?.nombre} (${f.relacion?.tipo}): ${f.relacion?.relacion}`)
            .join('\n')}`
        : 'No me has declarado ninguna relación. Añade una: /perfil relaciones persona Lucía | mi hermana. Nunca deduzco relaciones por mi cuenta.';
    }
    const m = /^(persona|grupo)\s+(.+?)\s*\|\s*(.+)$/i.exec(resto);
    if (!m?.[1] || !m[2] || !m[3])
      return 'Uso: /perfil relaciones persona|grupo <nombre> | <relación declarada por ti>';
    const resultado = declararRelacion(ctx.perfil, ctx.consentimientos, {
      nombre: m[2],
      tipo: fold(m[1]) === 'grupo' ? 'grupo' : 'persona',
      relacion: m[3],
      declaradaPorDueno: true,
    });
    return resultado.ok
      ? `Apuntado: «${resultado.hecho.text}» (declarado por ti).`
      : 'No lo he guardado: una relación solo entra si la declaras tú.';
  }

  if (sub === 'aplicaciones' || sub === 'por-que' || sub === 'porque') {
    return ctx.aplicaciones.texto();
  }

  return null;
}
