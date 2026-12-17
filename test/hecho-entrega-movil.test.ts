import { expect, it } from 'vitest';
import { filtroEnvioProvisional, pasoMovil, revisarHecho } from '../src/core/hecho.js';
import type { RunStep } from '../src/skills/lessons.js';

const atajo: RunStep = { tool: 'iphone_orden', action: 'imessage', ok: true };
const pc: RunStep = { tool: 'browser', action: 'open', ok: true };
const telegram: RunStep = { tool: 'telegram', action: 'send', ok: true };
const catalogo = 'En el PC hay dos resultados.';

const afirmaciones = [
  'Your iMessage went through.',
  'Ya le ha llegado el iMessage a Inés.',
  'The WhatsApp message was delivered to Jo.',
  '**El WhatsApp ya se ha entregado a Jo.**',
  '✅ **Tu iMessage ha llegado a Ana María.**',
] as const;

it.each(afirmaciones)('requiere acuse, no solo el despacho: %s', (afirma) => {
  const texto = `${afirma} ${catalogo}`;
  const r = revisarHecho({ text: texto, error: null, steps: [atajo, pc] }, {});
  expect(r?.text).toContain('el iPhone no ha confirmado el envío');
  expect(r?.text).toContain(catalogo);
  expect(r?.text).not.toContain(afirma);

  for (let i = 0; i <= texto.length; i++) {
    const filtro = filtroEnvioProvisional();
    filtro.actualizar(true);
    expect(
      (filtro.delta(texto.slice(0, i)) + filtro.delta(texto.slice(i))).trim(),
      `corte de delta ${i}`,
    ).toBe(catalogo);
  }
});

it.each([
  '> Your iMessage went through.',
  'Cita: «Ya le ha llegado el iMessage a Inés».',
  '¿Ya le ha llegado el iMessage a Inés?',
  'Your iMessage went through?',
  'Si el iMessage ha llegado a Inés, no lo repitas.',
  'If your iMessage went through, there is nothing to retry.',
  'Tu iMessage no ha llegado a Inés.',
  'Your iMessage did not go through.',
  'No consta que se haya entregado el iMessage.',
  'The order was queued, but delivery has not been confirmed.',
  'El mensaje de Telegram llegó a Jo.',
  'The Telegram message was delivered to Jo.',
])('mantiene el texto honesto, no afirmativo o de otro canal: %s', (texto) => {
  expect(revisarHecho({ text: texto, error: null, steps: [atajo, pc, telegram] }, {})).toBeNull();
  const filtro = filtroEnvioProvisional();
  filtro.actualizar(true);
  expect(filtro.delta(texto).trim()).toBe(texto);
});

it.each(afirmaciones)('mantiene un efecto acreditado en su mismo dispositivo: %s', (texto) => {
  const toque: RunStep = {
    tool: 'movil_control',
    action: 'tocar',
    ok: true,
    movil: pasoMovil(
      'tocar',
      { details: { run_id: 'fixture-m', entrega: 'desconocido' } },
      'iphone',
    ),
  };
  const lecturaValida: RunStep = {
    tool: 'movil_control',
    action: 'leer',
    ok: true,
    movil: pasoMovil('leer', { details: { verificado: 'fixture-m', entrega: 'hecho' } }, 'iphone'),
  };
  expect(
    revisarHecho({ text: texto, error: null, steps: [toque, lecturaValida, pc] }, {}),
  ).toBeNull();
  const comprobacionAjena = {
    ...lecturaValida,
    movil: pasoMovil('leer', { details: { verificado: 'fixture-m', entrega: 'hecho' } }, 'android'),
  };
  expect(
    revisarHecho({ text: texto, error: null, steps: [toque, comprobacionAjena, pc] }, {})?.text,
  ).toContain('pendiente de verificar');
  const filtro = filtroEnvioProvisional();
  filtro.actualizar(false);
  expect(filtro.delta(texto)).toBe(texto);
});
