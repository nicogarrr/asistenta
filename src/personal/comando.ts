/**
 * Superficie CLI de lo personal: `pa personal …`.
 *
 * - `entrevista` / `responder <texto>` / `saltar` / `saltar-todo`: la
 *   entrevista breve paso a paso (cada invocación, una pregunta).
 * - `consentir <categoría> sí|no` / `revocar <categoría>`: consentimiento
 *   por categoría; revocar borra las respuestas de esa categoría.
 * - `feedback <accionId> util|no-util [corrección…] [--confirmada]`: tras
 *   una acción; la corrección solo se aprende si pasa la puerta
 *   (feedback.ts) y entonces entra como regla aprendida en la memoria del
 *   dueño (ámbito local, el que lee la unión de superficies).
 * - `evals`: batería personal local contra su línea base; la primera vez
 *   la fija, después avisa de regresiones. Nada se sube.
 * - `estado` / `borrar --confirmar`: ver y borrar todo lo personal.
 */
import { join } from 'node:path';
import { learnedRules, saveLearnedRule } from '../memory/learned-rules.js';
import { ownerReadScopes } from '../memory/superficies.js';
import { MemoryStore } from '../memory.js';
import { paths } from '../paths.js';
import {
  consentimientosPendientes,
  consentir,
  progresoEntrevista,
  renderPregunta,
  responderEntrevista,
  saltarEntrevista,
  saltarPregunta,
} from './entrevista.js';
import { AlmacenPersonal, CATEGORIAS, type CategoriaConsentimiento } from './estado.js';
import {
  baselineDesdeInforme,
  compararConBaseline,
  correrEvalsPersonales,
  renderInformeEvals,
} from './evals.js';
import { estadisticasFeedback, lineaFeedback, registrarFeedback } from './feedback.js';

export const PERSONAL_USAGE = [
  'Uso:',
  '  pa personal entrevista                 siguiente pregunta (≤5 min, saltable)',
  '  pa personal responder <texto>          responder a la pregunta actual',
  '  pa personal saltar | saltar-todo       saltar una pregunta o toda la entrevista',
  `  pa personal consentir <categoría> sí|no  categorías: ${CATEGORIAS.join(', ')}`,
  '  pa personal revocar <categoría>        revocar y borrar esa categoría',
  '  pa personal feedback <id> util|no-util [corrección…] [--confirmada]',
  '  pa personal evals                      tu batería personal, en local',
  '  pa personal estado                     resumen de lo personal guardado',
  '  pa personal borrar --confirmar         borrar todo lo personal',
].join('\n');

export interface PersonalDeps {
  print?: (line: string) => void;
  /** Carpeta de la memoria (por defecto, la real); los tests pasan la suya. */
  memoryDir?: string;
}

const esCategoria = (v: string | undefined): v is CategoriaConsentimiento =>
  CATEGORIAS.includes(v as CategoriaConsentimiento);

const esSi = (v: string | undefined): boolean | null => {
  const n = (v ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (['si', 'yes', 'true', '1'].includes(n)) return true;
  if (['no', 'false', '0'].includes(n)) return false;
  return null;
};

export function personalCommand(
  rest: readonly string[],
  stateDir: string,
  deps: PersonalDeps = {},
): number {
  const print = deps.print ?? ((line: string) => console.log(line));
  const almacen = new AlmacenPersonal(stateDir);
  const estado = almacen.cargar();
  const [sub, ...args] = rest;

  switch (sub) {
    case undefined:
    case 'entrevista':
      print(renderPregunta(estado));
      return 0;
    case 'responder': {
      const next = responderEntrevista(estado, args.join(' '));
      almacen.guardar(next);
      print(renderPregunta(next));
      return 0;
    }
    case 'saltar': {
      const next = saltarPregunta(estado);
      almacen.guardar(next);
      print(renderPregunta(next));
      return 0;
    }
    case 'saltar-todo': {
      const next = saltarEntrevista(estado);
      almacen.guardar(next);
      print(renderPregunta(next));
      return 0;
    }
    case 'consentir': {
      const si = esSi(args[1]);
      if (!esCategoria(args[0]) || si === null) {
        print(PERSONAL_USAGE);
        return 2;
      }
      almacen.guardar(consentir(estado, args[0], si));
      print(
        si
          ? `Consentimiento dado: «${args[0]}» se aplica. Puedes revocarlo cuando quieras.`
          : `Sin consentimiento: «${args[0]}» no se aplica y sus respuestas se han borrado.`,
      );
      return 0;
    }
    case 'revocar': {
      if (!esCategoria(args[0])) {
        print(PERSONAL_USAGE);
        return 2;
      }
      almacen.guardar(consentir(estado, args[0], false));
      print(`«${args[0]}» revocado y borrado.`);
      return 0;
    }
    case 'feedback': {
      const [accionId, veredictoRaw, ...resto] = args;
      const veredicto =
        veredictoRaw === 'util' || veredictoRaw === 'útil'
          ? 'util'
          : veredictoRaw === 'no-util' || veredictoRaw === 'no-útil'
            ? 'no-util'
            : null;
      if (!accionId || !veredicto) {
        print(PERSONAL_USAGE);
        return 2;
      }
      const confirmada = resto.includes('--confirmada');
      const correccion = resto.filter((a) => a !== '--confirmada').join(' ') || undefined;
      const memory = new MemoryStore(deps.memoryDir ?? paths.memory);
      const {
        estado: next,
        feedback,
        duplicado,
      } = registrarFeedback(
        estado,
        { accionId, tipo: 'accion', veredicto, correccion, confirmada },
        (regla, tipo) => {
          const outcome = saveLearnedRule(memory, 'local', regla, tipo, [
            'local',
            ...ownerReadScopes('local', memory.scopes(), null),
          ]);
          return { ok: outcome.status === 'saved' || outcome.status === 'updated' };
        },
      );
      almacen.guardar(next);
      print(lineaFeedback(feedback, duplicado));
      return 0;
    }
    case 'evals': {
      const memory = new MemoryStore(deps.memoryDir ?? paths.memory);
      const reglas = learnedRules(memory, ownerReadScopes('local', memory.scopes(), null)).map(
        (e) => e.text,
      );
      const informe = correrEvalsPersonales(estado, reglas);
      const comparacion = compararConBaseline(estado.baseline, informe);
      print(renderInformeEvals(informe, estado.baseline ? comparacion : undefined));
      if (!estado.baseline && informe.total) {
        almacen.guardar({ ...estado, baseline: baselineDesdeInforme(informe) });
        print('Línea base fijada en local: las próximas evals avisarán si algo regresa.');
      }
      return comparacion.esRegresion ? 1 : 0;
    }
    case 'estado': {
      const p = progresoEntrevista(estado);
      const pendientes = consentimientosPendientes(estado);
      print(
        `Entrevista: ${p.hechas}/${p.total}${p.completada ? ' (terminada)' : ''}. ` +
          `Consentimientos pendientes: ${pendientes.length ? pendientes.join(', ') : 'ninguno'}.`,
      );
      for (const e of estadisticasFeedback(estado)) {
        print(
          `Feedback ${e.tipo}: ${e.utiles}/${e.total} útiles` +
            `${e.tasaUtil === null ? '' : ` (${Math.round(e.tasaUtil * 100)}%)`}, ${e.aprendidas} correcciones aprendidas.`,
        );
      }
      print(
        estado.baseline
          ? `Evals personales: línea base ${(estado.baseline.nota * 100).toFixed(1)}% (${estado.baseline.ts.slice(0, 10)}).`
          : 'Evals personales: sin línea base todavía (`pa personal evals`).',
      );
      print(`Todo vive en local: ${join(stateDir, 'personal.json')}`);
      return 0;
    }
    case 'borrar': {
      if (!args.includes('--confirmar')) {
        print(
          'Esto borra entrevista, consentimientos, feedback y línea base. Repite con --confirmar.',
        );
        return 2;
      }
      print(almacen.borrar() ? 'Todo lo personal, borrado.' : 'No había nada personal guardado.');
      return 0;
    }
    default:
      print(PERSONAL_USAGE);
      return 2;
  }
}
