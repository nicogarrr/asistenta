import { PuenteMovil } from '../../src/movil/puente.js';
import { RecibosFinalesMovil } from '../../src/movil/recibos.js';
import { GuardiaRunMovil } from '../../src/movil/run-guard.js';
import { createMovilControlTool } from '../../src/tools/movil-control.js';

const [archivo, modo] = process.argv.slice(2);
if (!archivo || !modo || !process.send) throw new Error('Solo fixture de prueba');
const recibos = new RecibosFinalesMovil(archivo, 'llave-ficticia-de-recibos', () => 10_000);
const guardia = new GuardiaRunMovil({ ahora: () => 10_000 });
const puente = new PuenteMovil('http://127.0.0.1', 'token-ficticio', async (_, init) => {
  const { accion } = JSON.parse(init?.body ?? '{}');
  if (accion !== 'tocar') throw new Error('Fixture: solo gesto final');
  process.send?.('tocados');
  if (modo === 'caida') return new Promise(() => {});
  return { ok: true, status: 200, text: async () => '{"ok":true,"texto":"Efecto ficticio"}' };
});
const tool = createMovilControlTool(() => puente, { guardia, recibos, cuentaAtrasMs: 0 });
process.once('message', async () => {
  const r = await tool.execute('m', {
    plataforma: 'iphone',
    action: 'tocar',
    finalidad: 'enviar',
    objetivo: 'orden ficticia concurrente',
    x: 10,
    y: 20,
  });
  process.send?.({ resultado: r.details });
  process.disconnect();
});
process.send('listo');
