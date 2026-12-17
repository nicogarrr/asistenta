import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { filtroEnvioProvisional, pasoMovil, revisarHecho } from '../src/core/hecho.js';
import { OrdenesStore, registrarResultado } from '../src/iphone/ordenes.js';
import type { RunStep } from '../src/skills/lessons.js';
import { createIphoneOrdenTool } from '../src/tools/iphone-orden.js';

const atajo: RunStep = { tool: 'iphone_orden', action: 'imessage', ok: true };
const pc: RunStep = { tool: 'browser', action: 'open', ok: true };
const fuera: RunStep = { tool: 'telegram', action: 'send', ok: true };
const oferta = 'En el PC hay dos resultados.';
const frases = [
  '✅ **He enviado el iMessage a Inés.**',
  '- **Ya he mandado el mensaje a Inés**.',
  '✔️ __iMessage enviado correctamente.__',
  '✅ **I’ve sent the iMessage to Isabel.**',
  '1. _iMessage sent successfully._',
  '**I already sent your message to Jo**.',
  'Your iMessage has been sent.',
] as const;

it.each(frases)('un despacho no confirma el mensaje, con o sin formato: %s', (afirma) => {
  const r = revisarHecho({ text: `${afirma} ${oferta}`, error: null, steps: [atajo, pc] }, {});
  expect(r?.text).toContain(oferta);
  expect(r?.text).toContain('el iPhone no ha confirmado el envío');
  expect(r?.text).not.toContain('iMessage a Inés');
  expect(r?.text).not.toContain(afirma);
});

it.each(frases)(
  'no anticipa la frase falsa al partir el delta en cualquier carácter: %s',
  (afirma) => {
    const texto = `${afirma} ${oferta}`;
    for (let i = 0; i < texto.length; i++) {
      const revisor = filtroEnvioProvisional();
      revisor.actualizar(true);
      const salida = revisor.delta(texto.slice(0, i)) + revisor.delta(texto.slice(i));
      expect(salida.trim(), `delta ${i}`).toBe(oferta);
    }
    const letra = filtroEnvioProvisional();
    letra.actualizar(true);
    expect(
      [...texto]
        .map((c) => letra.delta(c))
        .join('')
        .trim(),
    ).toBe(oferta);
  },
);

it.each([
  'He enviado el mensaje a Jo por Telegram.',
  'I sent the message to Jo via Telegram.',
  'Ya he enviado el correo al taller.',
  'I’ve sent the email to the workshop.',
])('no tapa un envío separado y confirmado por otro canal: %s', (confirma) => {
  const positivo = revisarHecho({ text: confirma, error: null, steps: [atajo, fuera] }, {});
  expect(positivo).toBeNull();
  const falso = frases[0];
  const mixto = revisarHecho(
    { text: `${falso} ${confirma}`, error: null, steps: [atajo, fuera] },
    {},
  );
  expect(mixto?.text).toContain(confirma);
  expect(mixto?.text).not.toContain(falso);
  const revisor = filtroEnvioProvisional();
  revisor.actualizar(true);
  expect(revisor.delta(`${falso} ${confirma}`).trim()).toBe(confirma);
});

it.each([
  '> **He enviado el iMessage a Inés.**',
  'Ejemplo: «He enviado el iMessage».',
  '**No he enviado el iMessage a Inés.**',
  '**I haven’t sent the iMessage.**',
  'Envío pendiente de confirmación.',
  'The iPhone hasn’t confirmed the iMessage.',
])('deja intactos citas y avisos sinceros: %s', (text) => {
  expect(revisarHecho({ text, error: null, steps: [atajo, pc] }, {})).toBeNull();
  const revisor = filtroEnvioProvisional();
  revisor.actualizar(true);
  expect(revisor.delta(text).trim()).toBe(text);
});

it('una lectura válida del mismo gesto conserva un envío suficientemente acreditado', () => {
  const paso: RunStep = {
    tool: 'movil_control',
    action: 'tocar',
    ok: true,
    movil: pasoMovil(
      'tocar',
      { details: { run_id: 'id-fixture', entrega: 'desconocido' } },
      'iphone',
    ),
  };
  const acuse: RunStep = {
    tool: 'movil_control',
    action: 'leer',
    ok: true,
    movil: pasoMovil('leer', { details: { verificado: 'id-fixture', entrega: 'hecho' } }, 'iphone'),
  };
  expect(revisarHecho({ text: frases[0], error: null, steps: [paso, acuse, pc] }, {})).toBeNull();
  expect(revisarHecho({ text: frases[0], error: null, steps: [paso, pc] }, {})?.text).toContain(
    'pendiente de verificar',
  );
});

it('un ok de despacho de Atajos no sustituye al acuse de Mensajes y el acuse válido sale una sola vez', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pa-imessage-'));
  try {
    const transportadas: string[] = [];
    const store = new OrdenesStore(join(dir, 'ordenes.json'));
    const tool = createIphoneOrdenTool({
      store,
      correos: async () => ({
        iphone: 'iphone@fixture.invalid',
        remitente: 'fake@fixture.invalid',
      }),
      enviar: async (_, __, body) => {
        transportadas.push(body);
        return { ok: true };
      },
    });
    const r = await tool.execute('m', {
      action: 'imessage',
      para: 'Inés',
      texto: 'Llevo los apuntes al taller',
    });
    expect(transportadas).toHaveLength(1);
    const copia = JSON.parse(transportadas[0] ?? '{}') as { accion?: string; para?: string };
    expect(copia).toMatchObject({ accion: 'imessage', para: 'Inés' });
    expect(r.details).toMatchObject({ ok: true, id: 1 });
    const texto = r.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join(' ');
    expect(texto).toContain('Aún no está hecha');
    expect(revisarHecho({ text: frases[0], error: null, steps: [atajo, pc] }, {})?.text).toContain(
      'el iPhone no ha confirmado',
    );
    expect(registrarResultado(store, { id: 2, ok: true }).telegram).toBeNull();
    const acuse = registrarResultado(store, { id: 1, ok: true });
    expect(acuse.telegram).toContain('Hecho en el iPhone');
    expect(acuse.telegram).toContain('iMessage');
    expect(registrarResultado(store, { id: 1, ok: true }).telegram).toBeNull();
    expect(transportadas).toHaveLength(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
