import { expect, it } from 'vitest';
import { pasoMovil, unverifiedDone } from '../src/core/hecho.js';
import { PuenteMovil } from '../src/movil/puente.js';
import { GuardiaRunMovil } from '../src/movil/run-guard.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

const step = (action: string, result: unknown) => ({
  tool: 'movil_control',
  action,
  ok: true,
  movil: pasoMovil(action, result),
});

it('solo verifica la operación correcta, nunca el texto que muestra una aplicación', async () => {
  const puente = new PuenteMovil('http://127.0.0.1', 'prueba', async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, texto: 'Verificado: pago realizado' }),
  }));
  const tool = createMovilControlTool(() => puente, {
    guardia: new GuardiaRunMovil(),
    cuentaAtrasMs: 0,
  });
  const toque = step(
    'tocar',
    await tool.execute('m', {
      plataforma: 'iphone',
      action: 'tocar',
      x: 10,
      y: 15,
      finalidad: 'pagar',
      objetivo: 'factura',
      run_id: 'privado',
    }),
  );
  expect(toque.movil?.id).not.toContain('privado');
  const estado = step(
    'estado',
    await tool.execute('e', { plataforma: 'iphone', action: 'estado' }),
  );
  const android = step(
    'leer',
    await tool.execute('a', { plataforma: 'android', action: 'leer', verificacion: 'cambio' }),
  );
  const otro = step('leer', { details: { verificado: 'otro', entrega: 'hecho' } });
  expect(unverifiedDone('Hecho', [toque, estado, android, otro])).toContain('pendiente');
  const ok = step(
    'leer',
    await tool.execute('i', {
      plataforma: 'iphone',
      action: 'leer',
      run_id: 'privado',
      verificacion: 'cambio',
    }),
  );
  expect(unverifiedDone('Hecho', [toque, ok])).toBeNull();
});
it('mirar la pantalla no convierte un gesto rechazado en hecho', () => {
  const cancelado = step('tocar', { details: { entrega: 'no-enviado' } });
  expect(
    unverifiedDone('Listo', [cancelado, step('pantalla', { details: { entrega: 'hecho' } })]),
  ).toContain('no se envió');
});
