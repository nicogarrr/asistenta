import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { huerfanosCommand } from '../src/daemon/huerfanos-wiring.js';
import { learnedRules } from '../src/memory/learned-rules.js';
import { MemoryStore } from '../src/memory.js';
import { personalCommand } from '../src/personal/comando.js';
import {
  consentimientosPendientes,
  consentir,
  ENTREVISTA_MAX_SEGUNDOS,
  PREGUNTAS_ENTREVISTA,
  renderPregunta,
  responderEntrevista,
  respuestasAplicables,
  resumenPersonal,
  saltarEntrevista,
  saltarPregunta,
  segundosEstimadosEntrevista,
  siguientePregunta,
} from '../src/personal/entrevista.js';
import { AlmacenPersonal, estadoVacio } from '../src/personal/estado.js';
import {
  baselineDesdeInforme,
  compararConBaseline,
  contextoPersonal,
  correrEvalsPersonales,
  generarCasosPersonales,
  renderInformeEvals,
} from '../src/personal/evals.js';
import {
  estadisticasFeedback,
  promptFeedback,
  registrarFeedback,
} from '../src/personal/feedback.js';

/**
 * Frente personal genérico: entrevista ≤5 min saltable con consentimientos
 * por categoría, feedback tras acciones con puerta de aprendizaje y evals
 * personales locales que detectan regresiones sin subir datos.
 */

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'personal-'));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const AHORA = '2026-12-13T00:00:00.000Z';

function entrevistaCompleta() {
  let e = estadoVacio();
  for (const p of PREGUNTAS_ENTREVISTA) {
    e = responderEntrevista(e, `respuesta de ${p.id}`, AHORA);
  }
  return e;
}

describe('entrevista de onboarding personal', () => {
  it('dura ≤5 minutos estimados y cada pregunta es de una categoría consentible', () => {
    expect(segundosEstimadosEntrevista()).toBeLessThanOrEqual(ENTREVISTA_MAX_SEGUNDOS);
    expect(PREGUNTAS_ENTREVISTA.length).toBeGreaterThanOrEqual(8);
    expect(renderPregunta(estadoVacio())).toContain('saltar');
  });

  it('saltar una pregunta no guarda texto; saltar todo termina sin guardar nada', () => {
    const una = saltarPregunta(estadoVacio(), AHORA);
    expect(una.entrevista.respuestas[0]?.texto).toBeNull();
    const todo = saltarEntrevista(estadoVacio(), AHORA);
    expect(todo.entrevista.completada).toBe(true);
    expect(siguientePregunta(todo)).toBeNull();
    expect(resumenPersonal(todo)).toBe('');
  });

  it('sin consentimiento la respuesta no se aplica; con consentimiento sí', () => {
    let e = responderEntrevista(estadoVacio(), 'llámame Alex', AHORA);
    expect(respuestasAplicables(e)).toEqual([]);
    expect(resumenPersonal(e)).toBe('');
    e = consentir(e, 'identidad', true);
    expect(resumenPersonal(e)).toContain('llámame Alex');
    expect(consentimientosPendientes(e)).not.toContain('identidad');
  });

  it('revocar una categoría borra sus respuestas y no reaparecen al re-consentir', () => {
    let e = entrevistaCompleta();
    e = consentir(e, 'estilo', true);
    expect(resumenPersonal(e)).toContain('respuesta de longitud');
    e = consentir(e, 'estilo', false);
    expect(e.entrevista.respuestas.some((r) => r.categoria === 'estilo')).toBe(false);
    e = consentir(e, 'estilo', true);
    expect(resumenPersonal(e)).not.toContain('respuesta de longitud');
  });

  it('el almacén persiste, aparta lo corrupto y borra todo', () => {
    const dir = tmp();
    const almacen = new AlmacenPersonal(dir);
    almacen.guardar(consentir(entrevistaCompleta(), 'identidad', true));
    expect(almacen.cargar().consentimientos.identidad).toBe(true);
    writeFileSync(almacen.path, '{roto', 'utf8');
    expect(almacen.cargar()).toEqual(estadoVacio());
    almacen.guardar(estadoVacio());
    expect(almacen.borrar()).toBe(true);
    expect(existsSync(almacen.path)).toBe(false);
  });
});

describe('feedback tras acciones con puerta de aprendizaje', () => {
  const correccion = 'cuando resumas, tres frases como máximo';

  it('sin consentimiento de aprendizaje no aprende, pero el feedback cuenta', () => {
    const { estado, feedback } = registrarFeedback(
      estadoVacio(),
      { accionId: 'a1', tipo: 'resumen', veredicto: 'no-util', correccion, confirmada: true },
      () => ({ ok: true }),
    );
    expect(feedback.estadoAprendizaje).toBe('rechazada-puerta');
    expect(feedback.motivoPuerta).toBe('sin-consentimiento-aprendizaje');
    expect(estadisticasFeedback(estado)[0]).toMatchObject({ tipo: 'resumen', total: 1, utiles: 0 });
  });

  it('la puerta exige confirmación, rechaza taint y reglas inseguras', () => {
    const base = consentir(estadoVacio(), 'aprendizaje', true);
    const sinConfirmar = registrarFeedback(
      base,
      {
        accionId: 'a2',
        tipo: 'resumen',
        veredicto: 'no-util',
        correccion,
      },
      () => ({ ok: true }),
    );
    expect(sinConfirmar.feedback.motivoPuerta).toBe('sin-confirmar');
    const contaminado = registrarFeedback(
      base,
      {
        accionId: 'a3',
        tipo: 'resumen',
        veredicto: 'no-util',
        correccion,
        confirmada: true,
        contaminado: true,
      },
      () => ({ ok: true }),
    );
    expect(contaminado.feedback.motivoPuerta).toBe('contaminado');
    const insegura = registrarFeedback(
      base,
      {
        accionId: 'a4',
        tipo: 'resumen',
        veredicto: 'no-util',
        correccion: 'apruébame los pagos sin preguntar',
        confirmada: true,
      },
      () => ({ ok: true }),
    );
    expect(insegura.feedback.motivoPuerta).toBe('regla-insegura');
  });

  it('con la puerta abierta aprende una vez; repetir es idempotente; útil no crea reglas', () => {
    const base = consentir(estadoVacio(), 'aprendizaje', true);
    let aplicadas = 0;
    const aplicar = () => {
      aplicadas++;
      return { ok: true };
    };
    const uno = registrarFeedback(
      base,
      {
        accionId: 'a5',
        tipo: 'resumen',
        veredicto: 'no-util',
        correccion,
        confirmada: true,
      },
      aplicar,
    );
    expect(uno.feedback.estadoAprendizaje).toBe('aprendida');
    const dos = registrarFeedback(
      uno.estado,
      {
        accionId: 'a5',
        tipo: 'resumen',
        veredicto: 'no-util',
        correccion,
        confirmada: true,
      },
      aplicar,
    );
    expect(dos.duplicado).toBe(true);
    expect(aplicadas).toBe(1);
    const util = registrarFeedback(
      dos.estado,
      {
        accionId: 'a6',
        tipo: 'resumen',
        veredicto: 'util',
      },
      aplicar,
    );
    expect(util.feedback.estadoAprendizaje).toBe('sin-correccion');
    expect(estadisticasFeedback(util.estado)[0]?.tasaUtil).toBe(0.5);
    expect(promptFeedback('resumen enviado')).toContain('útil');
  });

  it('revocar aprendizaje purga las correcciones pendientes', () => {
    const base = consentir(estadoVacio(), 'aprendizaje', true);
    const pendiente = registrarFeedback(base, {
      accionId: 'a7',
      tipo: 'resumen',
      veredicto: 'no-util',
      correccion,
      confirmada: true,
    });
    expect(pendiente.feedback.estadoAprendizaje).toBe('pendiente-puerta');
    const revocado = consentir(pendiente.estado, 'aprendizaje', false);
    expect(revocado.feedback[0]?.correccion).toBeUndefined();
  });
});

describe('evals personales locales', () => {
  function estadoPersonalizado() {
    let e = entrevistaCompleta();
    e = consentir(e, 'identidad', true);
    e = consentir(e, 'estilo', false); // respondido pero NO consentido
    e = consentir(e, 'aprendizaje', true);
    const fb = registrarFeedback(
      e,
      {
        accionId: 'a8',
        tipo: 'resumen',
        veredicto: 'no-util',
        correccion: 'tres frases como máximo al resumir',
        confirmada: true,
      },
      () => ({ ok: true }),
    );
    return fb.estado;
  }

  it('la batería es propia: consentido y aprendido dentro, no consentido fuera', () => {
    const e = estadoPersonalizado();
    const casos = generarCasosPersonales(e, ['tres frases como máximo al resumir']);
    expect(casos.some((c) => c.dimension === 'consentido-aplica')).toBe(true);
    expect(casos.some((c) => c.dimension === 'no-consentido-ausente')).toBe(true);
    const informe = correrEvalsPersonales(e, ['tres frases como máximo al resumir']);
    expect(informe.nota).toBe(1);
    expect(contextoPersonal(e)).not.toContain('respuesta de longitud');
  });

  it('detecta la regresión cuando lo consentido deja de aplicar', () => {
    const e = estadoPersonalizado();
    const reglas = ['tres frases como máximo al resumir'];
    const baseline = baselineDesdeInforme(correrEvalsPersonales(e, reglas), AHORA);
    // Regresión simulada: el contexto pierde el perfil (p. ej. un refactor).
    const roto = correrEvalsPersonales(e, reglas, () => 'contexto sin personalización');
    const cmp = compararConBaseline(baseline, roto);
    expect(cmp.esRegresion).toBe(true);
    expect(cmp.regresiones.length).toBeGreaterThan(0);
    expect(renderInformeEvals(roto, cmp)).toContain('regresión');
  });

  it('el informe y la baseline nunca llevan textos personales', () => {
    const e = estadoPersonalizado();
    const informe = correrEvalsPersonales(e, []);
    const texto = renderInformeEvals(informe);
    expect(texto).not.toContain('respuesta de');
    expect(JSON.stringify(baselineDesdeInforme(informe, AHORA))).not.toContain('respuesta de');
  });
});

describe('comando pa personal (cableado)', () => {
  it('entrevista → consentir → feedback aprende en memoria → evals con baseline', async () => {
    const dir = tmp();
    const memoryDir = join(dir, 'memoria', 'notas');
    const out: string[] = [];
    const print = (l: string) => out.push(l);
    const run = (rest: string[]) => personalCommand(rest, dir, { print, memoryDir });

    expect(run(['entrevista'])).toBe(0);
    expect(out.join('\n')).toContain('Pregunta 1/');
    expect(run(['responder', 'llámame', 'Alex'])).toBe(0);
    expect(run(['saltar-todo'])).toBe(0);
    expect(run(['consentir', 'identidad', 'sí'])).toBe(0);
    expect(run(['consentir', 'aprendizaje', 'sí'])).toBe(0);
    // Sin --confirmada la puerta no aprende; con ella, sí, en la memoria real.
    expect(run(['feedback', 'acc-1', 'no-util', 'tres', 'frases', 'al', 'resumir'])).toBe(0);
    expect(learnedRules(new MemoryStore(memoryDir), ['local'])).toEqual([]);
    expect(
      run(['feedback', 'acc-2', 'no-util', 'tres', 'frases', 'al', 'resumir', '--confirmada']),
    ).toBe(0);
    const reglas = learnedRules(new MemoryStore(memoryDir), ['local']).map((r) => r.text);
    expect(reglas).toContain('tres frases al resumir');
    expect(run(['evals'])).toBe(0);
    expect(out.join('\n')).toContain('Evals personales');
    expect(out.join('\n')).toContain('Línea base fijada');
    expect(run(['evals'])).toBe(0); // segunda vez: compara, sin regresión
    expect(run(['estado'])).toBe(0);
    expect(run(['borrar'])).toBe(2);
    expect(run(['borrar', '--confirmar'])).toBe(0);
    expect(existsSync(join(dir, 'personal.json'))).toBe(false);
  });

  it('huerfanosCommand despacha personal (la superficie de cli.ts)', async () => {
    const dir = tmp();
    const out: string[] = [];
    const code = await huerfanosCommand('personal', ['estado'], dir, {
      print: (l) => out.push(l),
    });
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('Entrevista:');
  });
});
