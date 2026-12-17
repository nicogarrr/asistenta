import { describe, expect, it } from 'vitest';
import {
  MEMORY_CONTEXT_SELECTIVE_CAP,
  MEMORY_RELEVANT_CAP,
  MEMORY_RELEVANT_MAX,
  renderMemoryContext,
} from '../src/memory/context.js';
import { type MemoryEntry, scoreEntry } from '../src/memory.js';

const today = '2026-12-13';
const fact = (id: string, text: string, fields: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id,
  text,
  date: today,
  tags: [],
  supersedes: [],
  supersededBy: null,
  ...fields,
});
const recent = [fact('n1', 'Apunte suelto'), fact('n2', 'Otra cosa')];
const render = (facts: MemoryEntry[], query: string) =>
  renderMemoryContext([...facts, ...recent], today, { query, selective: true });

describe('precisión léxica de la memoria del turno', () => {
  it.each([
    ['Ana', 'Ana está en Bilbao', 'Mañana llueve'],
    ['IVA', 'El IVA es un impuesto', 'La bici está operativa'],
    ['TV', 'Mando de la TV', 'Emite RTVE'],
    ['950', 'La línea 950', 'El año 1950'],
    ['32', 'La talla es 32', 'El número 320'],
    ['rio', 'Cita junto al río', 'Empieza el periodo'],
    ['casa', 'La casa azul', 'Tengo mucha escasez'],
    ['trenes', 'El tren sale a las cinco', 'El viaje es de noche'],
    ['reuniones', 'La reunión es por la mañana', 'Recado semanal'],
    ['canción', 'Canciones en portugués', 'Un disco en portugués'],
    ['luces', 'Luz del garaje', 'La lámpara está apagada'],
  ])('acepta «%s» completo y evita falsas coincidencias', (q, yes, no) => {
    const hit = fact('si', yes);
    const miss = fact('no', no);
    const result = render([hit, miss], q);
    expect(result?.relevantBody).toContain('[si]');
    expect(result?.relevantBody).not.toContain('[no]');
    expect(scoreEntry(hit, q)).toBeGreaterThan(0);
    expect(scoreEntry(miss, q)).toBe(0);
  });

  it('un término corto en una etiqueta compuesta gana ante la mención incidental', () => {
    const out = render(
      [fact('usb', 'El adaptador es rojo', { tags: ['cable-usb'] }), fact('otro', 'Sin USB')],
      '¿Dónde está mi USB?',
    );
    expect(out?.relevantBody).toMatch(/^- \[usb\]/);
  });

  it('no trae notas por partículas frecuentes del diálogo en español o inglés', () => {
    const notes = [fact('a', '¿Qué tal? Tengo mucho que hacer'), fact('b', 'The time is now')];
    expect(render(notes, '¿Qué tal?')?.relevantBody).toBe('');
    expect(render(notes, 'What is this?')?.relevantBody).toBe('');
  });

  it('sin respuesta no mete notas en el turno y la paráfrasis sí', () => {
    const notes = [
      fact('zapatos', 'La talla de zapatos es la 43'),
      fact('bici', 'Guarda la bicicleta en el garaje'),
      fact('favorito', 'Su restaurante favorito es un japonés'),
    ];
    expect(render(notes, '¿qué talla de pantalón usa?')?.relevantBody).toBe('');
    expect(render(notes, '¿cuál es el color favorito de su abuelo?')?.relevantBody).toBe('');
    expect(render(notes, '¿dónde está su vehículo de dos ruedas?')?.relevantBody).toContain(
      '[bici]',
    );
  });

  it('una coincidencia vieja detrás de un índice largo sigue visible y vigente', () => {
    const old = [
      fact('ok', 'El autobús 945 pasa por el museo', { caduca: today }),
      fact('fuera', 'El autobús 945 ya pasó', { caduca: '2026-12-12' }),
      fact('previo', 'El autobús 945 se mudó', { supersededBy: 'ok' }),
    ];
    const notes = Array.from({ length: 300 }, (_, i) => fact(`i${i}`, 'Prueba sin coincidencias'));
    const out = render([...old, ...notes], '945');
    expect(out?.body).not.toContain('945');
    expect(out?.relevantBody).toContain('[ok]');
    expect(out?.relevantBody).toContain(`vale hasta ${today}`);
    expect(out?.relevantShown).toBe(1);
    expect(out?.relevantBody).not.toMatch(/fuera|previo/);
  });
});

describe('presupuesto estricto de contexto', () => {
  it('si el primer resultado excede el bloque, conserva id, vencimiento y elipsis', () => {
    const result = render([fact('abc', `Gijón ${'🍏'.repeat(980)}`, { caduca: today })], 'Gijón');
    const body = result?.relevantBody ?? '';
    expect(body.length).toBeLessThanOrEqual(MEMORY_RELEVANT_CAP);
    expect(body).toMatch(/^- \[abc\].*Gijón.*….*vale hasta 2026-12-13/);
    expect(body.isWellFormed()).toBe(true);
    expect(result?.relevantShown).toBe(1);
  });

  it('un resultado que no cabe no impide mostrar otros enteros de menor rango', () => {
    const input = [
      ...Array.from({ length: 6 }, (_, i) => fact(`c${i}`, `Garaje en Gijón ${i}`)),
      fact('grande', `Garaje en Gijón ${'z'.repeat(1300)}`),
      fact('top', 'Gijón con garaje'),
    ];
    const result = render(input, 'Gijón garaje');
    expect(result?.relevantBody).toContain('[top]');
    expect(result?.relevantBody).toContain('[c5]');
    expect(result?.relevantBody).not.toContain('[grande]');
    expect(result?.relevantShown).toBe(MEMORY_RELEVANT_MAX);
  });

  it('si la última nota supera el núcleo, mantiene el índice anterior y el id para get', () => {
    const result = renderMemoryContext(
      [
        fact('otra', 'El taller cierra a las siete'),
        fact('larga', 'z'.repeat(1900), { caduca: today }),
      ],
      today,
      { selective: true },
    );
    expect(result?.body.length).toBeLessThanOrEqual(MEMORY_CONTEXT_SELECTIVE_CAP);
    expect(result?.body).toContain('El taller cierra');
    expect(result?.body).toContain('[larga]');
    expect(result?.body).toContain(`vale hasta ${today}`);
    expect(result?.hiddenByCap).toBe(0);
    expect(result?.fullShown).toBe(1);
  });

  it('limita el coste de presentar un índice grande y mantiene las reglas aprendidas', () => {
    const entries = Array.from({ length: 1000 }, (_, i) => fact(`n${i}`, `Dato ${i}`));
    const rule = fact('rule', 'Regla fija de estilo', { tags: ['aprendido'] });
    const result = render([rule, ...entries], '¿Algo?');
    expect(result?.body).toContain('Regla fija de estilo');
    expect(result?.body).toContain('Dato 999');
    expect(result?.body).toContain(`y ${result?.hiddenByCap} más`);
    expect(result?.body.length).toBeLessThanOrEqual(MEMORY_CONTEXT_SELECTIVE_CAP);
    expect(result?.fullShown).toBe(1);
  });
});
