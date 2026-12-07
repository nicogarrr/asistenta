/**
 * Paso manual: instala config/PERSONALIDAD.ejemplo.md como PERSONALIDAD.md en el estado.
 * `npx tsx scripts/instalar-personalidad.ts` no pisa uno distinto; con `--pisar` hace
 * antes una copia PERSONALIDAD.md.bak-<fecha>.
 */
import { join } from 'node:path';
import { installPersonality } from '../src/personality.js';

const res = installPersonality(
  join(process.cwd(), 'config', 'PERSONALIDAD.ejemplo.md'),
  undefined,
  {
    overwrite: process.argv.includes('--pisar'),
  },
);
const msg: Record<string, string> = {
  instalada: `Instalada.${res.backup ? ` Copia del anterior: ${res.backup}` : ''}`,
  'ya-igual': 'Ya estaba igual, no toco nada.',
  'existe-distinta':
    'Ya hay un PERSONALIDAD.md distinto: no lo piso. Repite con --pisar (hace copia antes).',
  'sin-ejemplo': 'No encuentro config/PERSONALIDAD.ejemplo.md (ejecuta desde la raíz del repo).',
  error: 'No he podido instalarla (mira el log).',
};
console.log(msg[res.status]);
process.exit(res.status === 'instalada' || res.status === 'ya-igual' ? 0 : 1);
