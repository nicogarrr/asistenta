import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROBE = join(ROOT, 'test', 'helpers', 'audit-tail-fallo-probe.ts');
/**
 * Un único proceso directo: `node --import tsx` (tsx declarado en
 * devDependencies) registra el loader y ejecuta la sonda EN el mismo node,
 * sin CLI intermedia. Si la sonda se cuelga, el SIGKILL del timeout mata al
 * propio proceso medido: no queda nieto huérfano con el bucle.
 */
const PROBE_ARGS = ['--import', 'tsx', PROBE];

/** chmod POSIX aplica; en Windows esta prueba no tiene escenario. */
const POSIX = process.platform === 'linux' || process.platform === 'darwin';
/** Root ignora los permisos: el escenario no se puede montar. */
const NO_ROOT = !(typeof process.getuid === 'function' && process.getuid() === 0);

describe('readRecentCallAudit con cola ilegible a mitad de consulta', () => {
  // Explícito, nunca silencioso: fuera de POSIX o como root la prueba se marca
  // SALTADA en el informe. La sonda corre en un subproceso con timeout duro de
  // 15 s: si el guardia se rompe, el hijo se cuelga y muere ahí (la prueba
  // falla acotada) en vez de atascar el runner. El directorio temporal lo
  // crea, verifica y borra el padre: en éxito la sonda lo deja vacío; en
  // cualquier estado (éxito, fallo, SIGKILL) el finally del padre lo elimina.
  it.skipIf(!POSIX || !NO_ROOT)(
    'denuncia en subproceso acotado en vez de ensanchar la ventana sin fin',
    () => {
      const parent = mkdtempSync(join(tmpdir(), 'audit-tail-parent-'));
      const probeDir = join(parent, 'probe');
      mkdirSync(probeDir);
      try {
        const r = spawnSync(process.execPath, [...PROBE_ARGS, probeDir], {
          cwd: ROOT,
          encoding: 'utf8',
          timeout: 15_000,
          killSignal: 'SIGKILL',
        });
        expect(r.error).toBeUndefined();
        expect(r.signal).toBeNull();
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('PROBE_OK');
        expect(readdirSync(probeDir)).toEqual([]);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    },
    25_000,
  );
});
