// Frente tokens A: memoria selectiva por relevancia con presupuesto,
// deduplicación entre superficies y compresión del transcript de resumen.
// Puerta de calidad: lo relevante y las reglas aprendidas van completos,
// las decisiones del usuario nunca se recortan, y con el flag apagado el
// render clásico no cambia.
import { describe, expect, it } from 'vitest';
import { renderForSummary } from '../src/core/history.js';
import { dedupeContextNote, splitContextNote } from '../src/daemon/context-note.js';
import {
  MEMORY_CONTEXT_SELECTIVE_CAP,
  MEMORY_RELEVANT_CAP,
  renderMemoryContext,
} from '../src/memory/context.js';
import type { MemoryEntry } from '../src/memory.js';

function entry(id: string, text: string, tags: string[] = []): MemoryEntry {
  return {
    id,
    date: '2026-11-01',
    text,
    tags,
    supersedes: [],
    supersededBy: null,
  } as MemoryEntry;
}

function corpus(): MemoryEntry[] {
  const out: MemoryEntry[] = [
    entry(
      'gijon',
      'El piso de Gijón en la calle Corrida cuesta 185.000 euros, tiene tres habitaciones y garaje incluido.',
      ['piso'],
    ),
  ];
  for (let i = 0; i < 30; i++) {
    out.push(
      entry(
        `x${i}`,
        `Apunte ${i} sobre temas variados sin relación con la petición, con detalle de sobra para el índice.`,
        ['varios'],
      ),
    );
  }
  out.push(
    entry('regla', 'Regla aprendida: no repetir la pregunta ya respondida en la conversación.', [
      'aprendido',
    ]),
  );
  return out;
}

describe('memoria selectiva (PA_MEMORIA_SELECTIVA)', () => {
  it('el hecho relevante antiguo va COMPLETO en el bloque volátil, no en snippet', () => {
    const r = renderMemoryContext(corpus(), '2026-12-13', {
      query: '¿qué piso de Gijón me gustaba y cuánto costaba?',
      selective: true,
    });
    expect(r?.relevantBody).toContain('garaje incluido');
    expect(r?.relevantShown).toBeGreaterThan(0);
    expect((r?.relevantBody ?? '').length).toBeLessThanOrEqual(MEMORY_RELEVANT_CAP + 300);
  });

  it('charla sin relación: sin bloque relevante y núcleo bajo el tope selectivo', () => {
    const r = renderMemoryContext(corpus(), '2026-12-13', {
      query: 'hola, ¿qué tal?',
      selective: true,
    });
    expect(r?.relevantBody).toBe('');
    expect((r?.body ?? '').length).toBeLessThanOrEqual(MEMORY_CONTEXT_SELECTIVE_CAP);
  });

  it('las reglas aprendidas van completas en el núcleo estable siempre', () => {
    const r = renderMemoryContext(corpus(), '2026-12-13', {
      query: 'escribe un haiku sobre la lluvia',
      selective: true,
    });
    expect(r?.body).toContain('no repetir la pregunta ya respondida');
  });

  it('sin selective, el render clásico no trae bloque relevante (flag apagado = antes)', () => {
    const r = renderMemoryContext(corpus(), '2026-12-13', {
      query: '¿qué piso de Gijón me gustaba?',
      selective: false,
    });
    expect(r?.relevantBody).toBe('');
    expect(r?.body).toContain('activas');
  });

  it('el bloque relevante es volátil: no entra en el prefijo cacheable', () => {
    const note = '<memory>\nnúcleo\n</memory>\n<memoria_relevante>\n- hecho\n</memoria_relevante>';
    const { stable, dynamic } = splitContextNote(note);
    expect(stable).toContain('núcleo');
    expect(stable).not.toContain('hecho');
    expect(dynamic).toContain('hecho');
  });
});

describe('dedupeContextNote (entre superficies)', () => {
  it('el mismo hecho en perfil e índice se paga una vez; gana el completo', () => {
    const hecho = 'El piso de Gijón en la calle Corrida cuesta 185.000 euros con garaje incluido.';
    const note = [
      '<perfil>',
      `- [p1] (2026-11-01) #piso ${hecho}`,
      '</perfil>',
      '<memory>',
      `- [m1] (2026-11-02) #piso ${hecho.slice(0, 80)}…`,
      '- [m2] (2026-11-03) #gym Levanta 53 kg en press banca tres días por semana.',
      '</memory>',
    ].join('\n');
    const out = dedupeContextNote(note);
    expect(out.match(/calle Corrida/g)).toHaveLength(1);
    expect(out).toContain('garaje incluido');
    expect(out).toContain('press banca');
  });

  it('nunca cae una línea más larga que la ya vista ni líneas cortas/etiquetas', () => {
    const note = ['<memory>', '- corto', '- corto', '</memory>', '</memory>'].join('\n');
    expect(dedupeContextNote(note)).toBe(note);
  });
});

describe('renderForSummary: compresión sin perder decisiones', () => {
  it('recorta respuestas largas del asistente pero nunca lo del usuario', () => {
    const decision = `Decisión: no pagar más de 185.000 euros. ${'Detalle del usuario. '.repeat(200)}`;
    const transcript = renderForSummary([
      { role: 'user', content: [{ type: 'text', text: decision }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Respuesta larga. '.repeat(300) }] },
    ] as never);
    expect(transcript).toContain(decision.trim());
    expect(transcript).toContain('caracteres omitidos');
    expect(transcript.length).toBeLessThan(decision.length + 2200);
  });
});
