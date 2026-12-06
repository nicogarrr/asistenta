/**
 * Sonda TV de la batería E2E. La lanza el caso tv/aviso de bateria-qa.mjs como
 * subproceso; no va sola. Ejecuta la tool `tv` REAL (createTvTool + tvToolDeps,
 * vault portable por PA_SECRET_TV_*) contra una tele LG falsa (fake-lg.mjs).
 *
 * Uso: node [--import tsx] scripts/e2e/sonda-tv.mjs --base <ruta a src|dist> --mensaje <texto>
 * Entorno: PA_STATE_DIR (estado aislado), PA_SECRET_TV_HOST / PA_SECRET_TV_CLIENTKEY /
 * PA_SECRET_TV_SECURE=0 y PA_SECRET_TV_GLASSHOUSEURL apuntando a un endpoint muerto
 * (fuerza el transporte SSAP, que es lo que ejercita la tele falsa).
 */
import { pathToFileURL } from 'node:url';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (!v) throw new Error(`falta --${name}`);
  return v;
}

const base = arg('base');
const mensaje = arg('mensaje');
const imp = (p) => import(pathToFileURL(p).href);

const [{ createTvTool }, { tvToolDeps }, { Store }] = await Promise.all([
  imp(`${base}/tools/tv.js`),
  imp(`${base}/plugins/tv.js`),
  imp(`${base}/db.js`),
]);

const tool = createTvTool(tvToolDeps(new Store()));
const res = await tool.execute('sonda-tv', { action: 'toast', message: mensaje });
const texto = (res.content ?? [])
  .map((c) => (c.type === 'text' ? c.text : ''))
  .join(' ')
  .trim();
console.log(`SONDA-TV-OK ${texto}`);
process.exit(0);
