import { expect, it } from 'vitest';
import {
  doneCheckLine,
  filtroEnvioProvisional,
  pasoMovil,
  revisarHecho,
  unverifiedDone,
  uploadOutcomeWarning,
} from '../src/core/hecho.js';
import { findRecoveries, type RunStep } from '../src/skills/lessons.js';

const pc: RunStep = { tool: 'browser', action: 'open', ok: true };
const tv: RunStep = { tool: 'tv', action: 'launch', ok: true };
const atajo: RunStep = { tool: 'iphone_orden', action: 'whatsapp', ok: true };
const gesto = (plataforma: string, recibo?: string): RunStep => ({
  tool: 'movil_control',
  action: 'tocar',
  ok: true,
  movil: pasoMovil(
    'tocar',
    { details: { run_id: 'privado', entrega: 'desconocido', recibo_final: recibo } },
    plataforma,
  ),
});
const lectura = (plataforma: string, recibo?: string): RunStep => ({
  tool: 'movil_control',
  action: 'leer',
  ok: true,
  movil: pasoMovil(
    'leer',
    { details: { verificado: 'privado', entrega: 'hecho', recibo_final: recibo } },
    plataforma,
  ),
});

it('solo verifica la operación correcta en el dispositivo correcto y después del gesto', () => {
  const i = gesto('iphone', 'recibo-A');
  const bien = lectura('iphone', 'recibo-A');
  expect(i.movil?.id).toMatch(/^[a-f0-9]{24}$/);
  expect(JSON.stringify(i)).not.toMatch(/privado|recibo-A|iphone/);
  for (const pasos of [
    [bien, i],
    [i, lectura('android', 'recibo-A')],
    [i, lectura('iphone', 'recibo-B')],
    [i, lectura('iphone')],
    [i, { ...bien, ok: false }],
    [i, { ...bien, action: 'estado' }],
    [gesto('iphone'), lectura('android')],
    [gesto('iphone', 'privado'), lectura('iphone')],
    [i, gesto('iphone', 'recibo-B'), bien],
  ]) {
    expect(unverifiedDone('Hecho.', [...pasos, tv, pc])).toContain('pendiente');
  }
  expect(unverifiedDone('Hecho.', [i, pc, bien, tv])).toBeNull();
  expect(unverifiedDone('Hecho.', [gesto('iphone'), pc, lectura('iphone')])).toBeNull();
});

it('un rechazo no se convierte en éxito por una segunda acción en el PC', () => {
  const rechazo = pasoMovil('tocar', { details: { entrega: 'no-enviado' } }, 'iphone');
  expect(unverifiedDone('Listo.', [{ ...gesto('iphone'), movil: rechazo }, pc])).toContain(
    'no se envió',
  );
});

it.each([
  'Hecho, he enviado el WhatsApp.',
  'El WhatsApp ya está enviado.',
  'He mandado el mensaje a Pablo.',
  'iMessage enviado.',
  'Todo listo.',
  'WhatsApp: enviado.',
  'Ya lo he enviado.',
])('conserva el resultado independiente, no la afirmación sin acuse: %s', (afirmacion) => {
  const texto = ['No pude abrir la tele.', afirmacion, 'Veo dos ofertas en el PC.'].join(' ');
  const result = { text: texto, error: null, steps: [{ ...tv, ok: false }, atajo, pc] };
  const revisado = revisarHecho(result, {});
  expect(revisado?.text).toContain('No pude abrir la tele. Veo dos ofertas en el PC.');
  expect(revisado?.text).not.toContain(afirmacion);
  expect(revisado?.note).toContain('iPhone');
  expect(doneCheckLine(result, { PA_VERIFICAR_HECHO: '0' })).toBeNull();
  expect(doneCheckLine({ ...result, error: 'abort' }, {})).toBeNull();
});

it.each([
  'No he enviado el WhatsApp.',
  'La orden está pendiente de confirmación en el iPhone.',
  'La tele no respondió.',
  'En el PC hay dos ofertas.',
])('no añade ruido a %s', (text) => {
  expect(revisarHecho({ text, error: null, steps: [atajo, pc] }, {})).toBeNull();
});

it('la denegación queda en el rastro, sin copiar el destinatario, los datos ni el objetivo', () => {
  for (const [tool, args] of [
    ['iphone_orden', { action: 'imessage', texto: 'dato-ficticio', para: 'persona-fixture' }],
    ['movil_control', { action: 'tocar', finalidad: 'enviar', objetivo: 'dato-ficticio' }],
  ] as const) {
    const turn = {
      text: 'Mensaje enviado.',
      error: null,
      steps: [pc],
      trail: [{ tool, args, ok: false }],
    };
    const lectura = revisarHecho(turn, {});
    expect(lectura?.text).toContain('no consta');
    expect(lectura?.text).not.toMatch(/dato-ficticio|persona-fixture|Mensaje enviado/);
  }
});

it('conserva también el aviso propio de una subida de fichero que no se pudo comprobar', () => {
  const warn = uploadOutcomeWarning('browser', 'upload', { details: { delivery: 'unverified' } });
  const salida = revisarHecho(
    { text: 'Hecho.', error: null, steps: [gesto('iphone'), { ...pc, action: 'upload', warn }] },
    {},
  );
  expect(salida?.text).toContain('móvil');
  expect(salida?.text).toContain('fichero');
});

it('no aprende una vía de reenvío ni confunde dispositivos; conserva fetch → browser', () => {
  for (const uno of [tv, atajo, gesto('iphone')]) {
    for (const dos of [
      tv,
      atajo,
      pc,
      gesto('iphone'),
      lectura('android'),
      { ...tv, action: 'search' },
    ]) {
      expect(findRecoveries([{ ...uno, ok: false }, dos])).toEqual([]);
    }
  }
  const fallo = { tool: 'fetch', action: '', ok: false };
  expect(findRecoveries([fallo, pc])).toEqual([{ failed: fallo, worked: pc }]);
});

it('no adelanta un envío incierto por voz ni por el borrador, en cualquier corte', () => {
  const aviso =
    'La tele respondió. Hecho, he enviado el WhatsApp. En el PC veo ofertas. El iPhone sigue pendiente de comprobar.';
  for (let i = 0; i < aviso.length; i++) {
    const filtro = filtroEnvioProvisional();
    expect(filtro.delta('Navegando sin esperar')).toBe('Navegando sin esperar');
    filtro.actualizar(true);
    const salida = filtro.delta(aviso.slice(0, i)) + filtro.delta(aviso.slice(i));
    expect(salida).not.toContain('he enviado');
    expect(salida).toContain('La tele respondió.');
    expect(salida).toContain('En el PC veo ofertas.');
    expect(salida).toContain('pendiente de comprobar.');
    filtro.actualizar(false);
    expect(filtro.delta('WhatsApp enviado.')).toBe('WhatsApp enviado.');
  }
});
