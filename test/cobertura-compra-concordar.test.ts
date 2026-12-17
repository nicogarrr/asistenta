import { describe, expect, it } from 'vitest';
import { concordar, esPlural } from '../src/compra-concordar.js';

describe('concordar al plural', () => {
  it('pluraliza nombre y adjetivos hasta «de», «con» o una coma', () => {
    expect(concordar('diente de ajo', true)).toBe('dientes de ajo');
    expect(concordar('cebolla grande, picada', true)).toBe('cebollas grandes, picada');
    expect(concordar('tortilla con cebolla', true)).toBe('tortillas con cebolla');
    expect(concordar('vaso de agua', true)).toBe('vasos de agua');
  });
  it('reglas de plural: z→ces, tilde que se va, y -es tras l/n/r/d', () => {
    expect(concordar('arroz', true)).toBe('arroces');
    expect(concordar('limón', true)).toBe('limones');
    expect(concordar('calabacín', true)).toBe('calabacines');
    expect(concordar('pan', true)).toBe('panes');
    expect(concordar('yogur', true)).toBe('yogures');
    expect(concordar('sal', true)).toBe('sales');
    expect(concordar('café', true)).toBe('cafés');
  });
  it('no toca abreviaturas, siglas ni lo que va entre paréntesis', () => {
    expect(concordar('cda de azúcar', true)).toBe('cda de azúcar');
    expect(concordar('200 g de harina', true)).toBe('200 g de harina');
    expect(concordar('(opcional) guarnición', true)).toBe('(opcional) guarnición');
  });
});

describe('concordar al singular', () => {
  it('deshace los plurales habituales, con tilde incluida', () => {
    expect(concordar('huevos', false)).toBe('huevo');
    expect(concordar('cebollas grandes, picada', false)).toBe('cebolla grande, picada');
    expect(concordar('limones', false)).toBe('limón');
    expect(concordar('calabacines', false)).toBe('calabacín');
    expect(concordar('nueces', false)).toBe('nuez');
    expect(concordar('arroces', false)).toBe('arroz');
    expect(concordar('yogures', false)).toBe('yogur');
    expect(concordar('panes', false)).toBe('pan');
    expect(concordar('dientes de ajo', false)).toBe('diente de ajo');
  });
});

describe('esPlural', () => {
  it('1 y menos es singular; más de uno, plural', () => {
    expect(esPlural(1)).toBe(false);
    expect(esPlural(0.5)).toBe(false);
    expect(esPlural(2)).toBe(true);
    expect(esPlural(1.5)).toBe(true);
  });
});
