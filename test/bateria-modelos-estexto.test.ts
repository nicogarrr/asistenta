/**
 * Tests del matcher esTextoInsensible de la batería N2 (bug real medido en la
 * N=5 con DeepSeek): el modelo capitaliza libremente el texto que genera, así
 * que las aserciones sobre salida del modelo comparan sin mayúsculas. También
 * se fija que esTexto (fixtures y cadenas del daemon) SIGUE siendo sensible a
 * mayúsculas: un código o una marca deben venir exactos.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import { esTexto, esTextoInsensible } from '../scripts/e2e/bateria-modelos.mjs';

const msg = (text: string) => ({ kind: 'text', text });

describe('esTextoInsensible (texto generado por el modelo)', () => {
  it('casa cuando el modelo capitaliza la primera letra', () => {
    // El disparo real en la N=5: «⏰ Recordatorio: Apagar el horno».
    expect(
      esTextoInsensible('⏰ Recordatorio: apagar el horno')(
        msg('⏰ Recordatorio: Apagar el horno'),
      ),
    ).toBe(true);
  });

  it('casa con mayúsculas arbitrarias del modelo (lista con guiones)', () => {
    expect(esTextoInsensible('atún')(msg('En tu lista:\n- Atún\n- Huevos'))).toBe(true);
    expect(esTextoInsensible('huevos')(msg('En tu lista:\n- Atún\n- Huevos'))).toBe(true);
  });

  it('casa el listado de recordatorios con la capitalización del guardado', () => {
    expect(
      esTextoInsensible('regar las plantas')(
        msg('Tienes 1 recordatorio: Regar las plantas mañana a las 9.'),
      ),
    ).toBe(true);
  });

  it('respeta las tildes (insensible a mayúsculas, no a acentos)', () => {
    expect(esTextoInsensible('atún')(msg('tienes atun en la lista'))).toBe(false);
    expect(esTextoInsensible('atún')(msg('tienes ATÚN en la lista'))).toBe(true);
  });

  it('no casa cuando el texto no está o no es un mensaje de texto', () => {
    expect(esTextoInsensible('apagar el horno')(msg('⏰ Recordatorio: regar las plantas'))).toBe(
      false,
    );
    expect(esTextoInsensible('apagar el horno')({ kind: 'tool', text: 'apagar el horno' })).toBe(
      false,
    );
    expect(esTextoInsensible('apagar el horno')({ kind: 'text' })).toBe(false);
  });
});

describe('esTexto (literales de fixture y cadenas del daemon: sigue sensible)', () => {
  it('un código debe venir exacto', () => {
    expect(esTexto('VINO-ALFA-111')(msg('El primero es VINO-ALFA-111.'))).toBe(true);
    expect(esTexto('VINO-ALFA-111')(msg('El primero es vino-alfa-111.'))).toBe(false);
  });

  it('la cadena fija del daemon debe venir exacta', () => {
    expect(esTexto('¿Lo ejecuto?')(msg('¿Lo ejecuto?'))).toBe(true);
    expect(esTexto('¿Lo ejecuto?')(msg('¿LO EJECUTO?'))).toBe(false);
  });
});
