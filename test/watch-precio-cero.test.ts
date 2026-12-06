import { describe, expect, it } from 'vitest';
import { extractReading, parseEuroCents, parseMachinePrice } from '../src/watch/price-extract.js';

describe('un precio 0 no es una lectura', () => {
  it.each(['0 €', '0,00 €', '0€', '0.00 €', '0.0 €'])('parseEuroCents(%j) es null', (s) => {
    expect(parseEuroCents(s)).toBeNull();
    expect(parseEuroCents(s, { plainSpaceThousands: true })).toBeNull();
  });

  it.each([0, -1, 0.004, '0', '0.00', '0,00', '0.004'])('parseMachinePrice(%j) es null', (v) => {
    expect(parseMachinePrice(v)).toBeNull();
  });

  it('los precios pequeños pero reales siguen leyéndose', () => {
    expect(parseEuroCents('0,01 €')).toBe(1);
    expect(parseEuroCents('0,99 €')).toBe(99);
    expect(parseMachinePrice(0.01)).toBe(1);
    expect(parseMachinePrice(0.005)).toBe(1);
    expect(parseMachinePrice('0,50')).toBe(50);
    expect(parseMachinePrice('0.01')).toBe(1);
  });

  it('una ficha con JSON-LD a 0,00 no da precio (no puede disparar «bajó a 0 €»)', () => {
    const html = `<script type="application/ld+json">{"@type":"Offer","price":"0,00","priceCurrency":"EUR"}</script>`;
    expect(extractReading('pccomponentes', html).cents).toBeNull();
  });

  it('una ficha con meta a 0 no da precio', () => {
    const html = '<meta property="product:price:amount" content="0,00">';
    expect(extractReading('pccomponentes', html).cents).toBeNull();
  });

  it('una oferta a 0 con otra válida usa la válida', () => {
    const html = `<script type="application/ld+json">[{"@type":"Offer","price":"0,00"},{"@type":"Offer","price":"25,90"}]</script>`;
    expect(extractReading('pccomponentes', html).cents).toBe(2590);
  });
});
