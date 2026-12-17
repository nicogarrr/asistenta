/**
 * Frente personalización+tokens (ronda 2): entrevista/feedback hablando
 * en el chat del dueño y nota personal selectiva por mensaje.
 * Puerta: lo consentido relevante sigue llegando entero al turno; lo
 * que no toca el mensaje deja de viajar cada turno (tokens volátiles).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { comandoPersonalChat, respuestaPersonalArgs } from '../src/personal/chat.js';
import { notaPersonalDesdeEstado } from '../src/personal/contexto.js';
import { consentir, responderEntrevista, saltarEntrevista } from '../src/personal/entrevista.js';
import { AlmacenPersonal, CATEGORIAS, estadoVacio } from '../src/personal/estado.js';
import { correrEvalsPersonales } from '../src/personal/evals.js';

const dir = () => mkdtempSync(join(tmpdir(), 'pa-personal-chat-'));
const tok = (s: string) => Math.ceil(s.length / 4);

function estadoCompleto() {
  let e = estadoVacio();
  const respuestas = [
    'Alex',
    'castellano, de tú',
    'cortas; detalle solo si lo pido',
    'listas sí, emojis no',
    'trabajo 9-18; no molestar después de las 23',
    'oficina lunes a viernes, deporte martes y jueves',
    'running y vivienda en mi zona',
    'preparar una oposición este año',
    'solo de lo urgente',
    'mínima',
    'sí, pero enséñame lo aprendido',
  ];
  for (const r of respuestas) e = responderEntrevista(e, r);
  for (const c of CATEGORIAS) e = consentir(e, c, true);
  return e;
}

describe('entrevista conversando en el chat', () => {
  it('/personal enseña la pregunta y espera respuesta en texto normal', () => {
    const d = dir();
    const r = comandoPersonalChat('', d);
    expect(r.texto).toContain('Pregunta 1/11');
    expect(r.esperaRespuesta).toBe(true);
  });

  it('la respuesta en texto normal entra y «saltar» no se guarda como texto', () => {
    const d = dir();
    comandoPersonalChat('', d);
    const r1 = comandoPersonalChat(respuestaPersonalArgs('Alex') ?? '', d);
    expect(r1.texto).toContain('Pregunta 2/11');
    const r2 = comandoPersonalChat(respuestaPersonalArgs('saltar') ?? '', d);
    expect(r2.texto).toContain('Pregunta 3/11');
    const estado = new AlmacenPersonal(d).cargar();
    expect(estado.entrevista.respuestas.map((r) => r.texto)).toEqual(['Alex', null]);
  });

  it('texto libre con la entrevista en curso es la respuesta; sin curso no guarda nada', () => {
    const d = dir();
    comandoPersonalChat('Alex', d);
    expect(new AlmacenPersonal(d).cargar().entrevista.respuestas[0]?.texto).toBe('Alex');
    const d2 = dir();
    new AlmacenPersonal(d2).guardar(saltarEntrevista(estadoVacio()));
    const r = comandoPersonalChat('hola que tal', d2);
    expect(r.texto).toContain('/personal');
    expect(
      new AlmacenPersonal(d2).cargar().entrevista.respuestas.every((x) => x.texto === null),
    ).toBe(true);
  });

  it('consentir hablando («identidad sí», «sí» a secas) y revocar borra', () => {
    const d = dir();
    new AlmacenPersonal(d).guardar(responderEntrevista(saltarEntrevista(estadoVacio()), 'tarde'));
    // Entrevista completa salvo la primera respuesta re-hecha: se fuerza
    // el estado realista completando y dejando consentimientos pendientes.
    let e = estadoVacio();
    e = responderEntrevista(e, 'Alex');
    e = saltarEntrevista(e);
    new AlmacenPersonal(d).guardar(e);
    const r1 = comandoPersonalChat('identidad sí', d);
    expect(r1.texto).toContain('Consentimiento dado');
    expect(r1.esperaRespuesta).toBe(true);
    const r2 = comandoPersonalChat('sí', d);
    expect(r2.texto).toContain('Consentimiento dado');
    expect(new AlmacenPersonal(d).cargar().consentimientos).toMatchObject({
      identidad: true,
      estilo: true,
    });
    const r3 = comandoPersonalChat('revocar identidad', d);
    expect(r3.texto).toContain('revocado y borrado');
    const estado = new AlmacenPersonal(d).cargar();
    expect(estado.consentimientos.identidad).toBe(false);
    expect(estado.entrevista.respuestas.some((r) => r.categoria === 'identidad' && r.texto)).toBe(
      false,
    );
  });

  it('un sí o no durante la entrevista responde sin otorgar permisos', () => {
    const d = dir();
    for (const texto of ['sí', 'no']) comandoPersonalChat(respuestaPersonalArgs(texto) ?? '', d);
    const estado = new AlmacenPersonal(d).cargar();
    expect(estado.entrevista.respuestas.map((r) => r.texto)).toEqual(['sí', 'no']);
    expect(estado.consentimientos).toEqual(estadoVacio().consentimientos);
  });

  it('una confirmación negada no permite aprender', () => {
    const d = dir();
    const store = new AlmacenPersonal(d);
    store.guardar(consentir(saltarEntrevista(estadoVacio()), 'aprendizaje', true));
    comandoPersonalChat('no útil sé breve no aprende esto', d, { memoryDir: dir() });
    expect(store.cargar().feedback.at(-1)?.motivoPuerta).toBe('sin-confirmar');
  });

  it('feedback hablando pasa por la misma puerta de aprendizaje', () => {
    const d = dir();
    const memoryDir = dir();
    let e = saltarEntrevista(estadoVacio());
    e = consentir(e, 'aprendizaje', true);
    new AlmacenPersonal(d).guardar(e);
    const util = comandoPersonalChat('útil', d, { memoryDir, ahora: '2026-12-13T02:00:00Z' });
    expect(util.texto).toContain('útil');
    const sinConfirmar = comandoPersonalChat('no útil resume en una frase', d, {
      memoryDir,
      ahora: '2026-12-13T02:01:00Z',
    });
    expect(sinConfirmar.texto).toContain('aprende esto');
    const pendiente = new AlmacenPersonal(d).cargar().feedback.at(-1);
    expect(pendiente?.motivoPuerta).toBe('sin-confirmar');
    const aprendido = comandoPersonalChat('no útil resume en una frase aprende esto', d, {
      memoryDir,
      ahora: '2026-12-13T02:02:00Z',
    });
    expect(aprendido.texto).toContain('Aprendido');
    const votos = new AlmacenPersonal(d).cargar().feedback;
    expect(votos).toHaveLength(2);
    expect(votos.at(-1)).toMatchObject({
      id: pendiente?.id,
      accionId: pendiente?.accionId,
      correccion: 'resume en una frase',
      estadoAprendizaje: 'aprendida',
    });
  });
});

describe('nota personal selectiva por mensaje (tokens)', () => {
  const e = estadoCompleto();

  it('sin mensaje la nota es completa: la eval personal no baja', () => {
    const nota = notaPersonalDesdeEstado(e);
    for (const marca of ['Alex', 'running', 'no molestar', 'urgente', 'enséñame']) {
      expect(nota).toContain(marca);
    }
    expect(correrEvalsPersonales(e).nota).toBe(1);
  });

  it('charla corta: identidad y estilo siempre; el resto no viaja', () => {
    const nota = notaPersonalDesdeEstado(e, 'hola, ¿qué tal?');
    expect(nota).toContain('Alex');
    expect(nota).toContain('cortas');
    expect(nota).not.toContain('running');
    expect(nota).not.toContain('no molestar');
    expect(nota).not.toContain('urgente');
    // «aprendizaje» es un permiso interno, no instrucción de respuesta.
    expect(nota).not.toContain('enséñame');
    expect(tok(nota)).toBeLessThan(tok(notaPersonalDesdeEstado(e)));
  });

  it('mensaje del terreno: rutinas, intereses y proactividad llegan enteros', () => {
    expect(notaPersonalDesdeEstado(e, '¿qué planes tengo hoy según mi horario?')).toContain(
      'no molestar después de las 23',
    );
    expect(notaPersonalDesdeEstado(e, 'salgo a running, ¿alguna ruta?')).toContain(
      'running y vivienda en mi zona',
    );
    expect(notaPersonalDesdeEstado(e, '¿alguna novedad urgente? avísame')).toContain(
      'solo de lo urgente',
    );
  });

  it('ahorro medido en la entrevista completa típica', () => {
    const completa = tok(notaPersonalDesdeEstado(e));
    const charla = tok(notaPersonalDesdeEstado(e, 'hola, ¿qué tal?'));
    // Cifras del estimador de producción (4 chars/token): la nota pasa
    // de 170 a 92 tok/turno en charla (-46 %); con respuestas largas
    // (tope 500 chars) el ahorro crece, nunca baja de identidad+estilo.
    expect(completa).toBeGreaterThan(120);
    expect(charla).toBeLessThan(completa * 0.7);
  });
});
