/**
 * Sonda acotada de la cola ilegible: la ejecuta el test padre en un subproceso
 * (node + tsx, dependencia declarada) con timeout duro. Si el guardia de
 * `readRecentCallAudit` se rompe, esta sonda se queda colgada y el padre la
 * mata (el runner nunca se atasca).
 *
 * Escenario (datos sintéticos): ledger válido de 4 líneas, caché del agregado
 * caliente por (tamaño, mtime) y chmod 000 después: la cola falla a mitad de
 * consulta. PROBE_OK solo con el throw del guardia; 2 si devuelve sin error,
 * 3 con otro error y 4 si falla el montaje.
 *
 * El directorio de trabajo lo crea el padre y se pasa por argv[2]. La sonda lo
 * deja VACÍO en todo camino que no sea un SIGKILL: `process.exit` va detrás de
 * la limpieza, nunca dentro del escenario (bajo SIGKILL no corre ni el
 * finally: por eso el padre borra el directorio en su propio finally).
 */
import { chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { appendCallAudit } from '../../src/audit/calls.js';
import { getLedgerSummary, readRecentCallAudit } from '../../src/audit/query.js';

const probeDir = process.argv[2];
if (!probeDir) {
  console.error('PROBE_NO_DIR');
  process.exit(2);
}

const file = join(probeDir, 'calls.jsonl');
let code = 2;
let marker = 'PROBE_UNEXPECTED_RETURN';
try {
  for (let i = 0; i < 4; i += 1) {
    appendCallAudit({ callId: `c${i}`, tool: 'buscar', argsHash: `h${i}`, verdict: 'allow' }, file);
  }
  // Caché caliente: el agregado ya cargó y no relee antes de quitar el permiso.
  getLedgerSummary(file);
  chmodSync(file, 0o000);
  try {
    readRecentCallAudit(file, {}, { limit: 5, sinceMs: 0 });
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes('no se pudo leer la cola del registro de llamadas')
    ) {
      code = 0;
      marker = 'PROBE_OK';
    } else {
      code = 3;
      marker = `PROBE_WRONG_ERROR ${String(err)}`;
    }
  }
} catch (err) {
  code = 4;
  marker = `PROBE_SETUP_ERROR ${String(err)}`;
} finally {
  try {
    chmodSync(file, 0o600);
  } catch {
    // Puede no existir si el montaje falló antes de crearlo.
  }
  rmSync(file, { force: true });
}
console.log(marker);
process.exit(code);
