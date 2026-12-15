import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { BandejaQueue } from '../../src/bandeja/procesar.js';
import { BandejaStore } from '../../src/bandeja/store.js';

// Proceso separado: el primer error no capturado ya existe en la cola y no debe
// llegar al ejecutor de tests. Aquí solo probamos el reavivado de los otros ids.
const store = new BandejaStore(':memory:');
const expectedFailure = new Error('fallo sintético antes del procesado');
const seen: number[] = [];
let queued: Promise<void> | undefined;
let normal: Promise<void> | undefined;
const impossible = async (): Promise<never> => {
  throw new Error('la prueba no debe consultar red ni modelo');
};
const queue = new BandejaQueue(store, {
  complete: impossible,
  fetchRaw: impossible,
  videoText: impossible,
});
store.get = (id) => {
  seen.push(id);
  if (id === 1) {
    normal = queue.enqueue(2);
    queued = queue.enqueue(3);
    throw expectedFailure;
  }
  return null;
};

try {
  const escaped = once(process, 'unhandledRejection');
  void queue.enqueue(1);
  const [failure] = await escaped;
  assert.equal(failure, expectedFailure);
  assert.ok(normal && queued);
  assert.deepEqual(seen, [1]);
  const promoted = queue.enqueue(3, { first: true });
  await setImmediate();
  assert.deepEqual(seen, [1, 3, 2]);
  assert.equal(queue.size, 0);
  await Promise.all([normal, queued, promoted]);
  console.log('cola drenada');
} finally {
  store.close();
}
