import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Cohesión: todo módulo de `src/` debe estar conectado al binario `pa` (alcanzable
 * por imports desde `src/cli.ts`) o figurar aquí con el motivo. Antes había 18 módulos
 * terminados y testeados que el daemon no usaba nunca (el resumen de las 08:00, la
 * retención de sesiones…) y CI no se enteraba. Si añades un módulo y este test falla:
 * conéctalo al daemon/router, o añádelo aquí con una razón honesta.
 */
const KNOWN_UNWIRED: Record<string, string> = {
  'src/conexiones/calendario.ts':
    'conexiones P4: lector de Calendario de solo lectura; se cablea con el flujo de conectar cuentas',
  'src/conexiones/github.ts':
    'conexiones P5: lector de GitHub de solo lectura y repos elegidos; se cablea con el flujo de conectar cuentas',
  'src/senuelo/rutas.ts': 'señuelo fase 2, pieza 2: rutas falsas; cuelga de index.ts, sin cablear',
  'src/senuelo/aviso.ts':
    'señuelo fase 2, pieza 4: aviso con interfaz inyectada; sin cablear al daemon',
  'src/senuelo/registro.ts': 'señuelo fase 2, pieza 4: registro en anillo; sin cablear al daemon',
  'src/senuelo/canarios.ts': 'señuelo fase 2, pieza 3: canarios; cuelga de index.ts, sin cablear',
  'src/senuelo/tarpit.ts':
    'señuelo fase 2, pieza 2: topes del tarpit; cuelga de index.ts, sin cablear',
  'src/senuelo/index.ts':
    'señuelo fase 2, pieza 1: el núcleo aislado; el daemon lo arranca con PA_SENUELO=1 en la pieza de aviso',
  'src/evolve/battery-case.ts':
    'evaluador de la batería: lo carga scripts/evolve-battery-case.mjs en la copia que se mide',
  'src/evolve/battery-case-env.ts':
    'lector del caso de la batería: scripts/evolve-battery-case.mjs lo carga antes que el asistente',
  'src/evals/battery.ts': 'solo evals (scripts/run-evals.mjs), no es del daemon',
  'src/evals/harness.ts': 'solo evals (scripts/run-evals.mjs), no es del daemon',
  'src/evals/live.ts': 'solo evals (scripts/run-evals.mjs), no es del daemon',
  'src/memory/recall-metrics.ts':
    'métricas de la batería de recall (#2459): solo la usa test/recall-bench.test.ts, no el daemon',
  'src/ahorro/detector.ts':
    'pieza 1 del carril de ahorro (detector puro de suscripciones): aún sin conectar al daemon, a propósito',
  'src/ahorro/registro.ts':
    'pieza 2 del carril de ahorro (registro SQLite): aún sin conectar al daemon, a propósito',
  'src/ahorro/escaner.ts':
    'pieza 3 del carril de ahorro (escáner de solo lectura): aún sin conectar al daemon, a propósito',
  'src/ahorro/propuesta.ts':
    'pieza 4 del carril de ahorro (redactor de propuestas): aún sin conectar al daemon, a propósito',
  'src/ahorro/fuente-correo.ts':
    'pieza A del carril de ahorro (fuente de correo IMAP de solo lectura): aún sin conectar al daemon, a propósito',
  'src/ahorro/reembolsos.ts':
    'pieza C1 del carril de ahorro (cargos duplicados + borrador de reclamación, sin envío): aún sin conectar al daemon, a propósito',
  'src/ahorro/extracto.ts':
    'pieza B del carril de ahorro (parser de extractos CSV): aún sin conectar al daemon, a propósito',
  'src/tools/renfe.ts':
    'herramienta usada solo por las evals; falta decidir si se ofrece al agente',
  'src/tv/diagnostics.ts': 'rescate telnet de la tele (#145), solo manual; no se toca la TV',
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return p.endsWith('.ts') && !p.endsWith('.d.ts') ? [p] : [];
  });
}

const posix = (p: string): string => p.split('\\').join('/');
// Estáticos (`import … from`, `export … from`), dinámicos (`import('…')`) y de efecto (`import '…'`).
const SPEC =
  /(?:import|export)\s[^'"`;]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|import\s+['"](\.{1,2}\/[^'"]+)['"]/g;

function reachableFrom(entry: string, all: Set<string>): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(SPEC)) {
      const base = posix(normalize(join(dirname(file), (m[1] ?? m[2] ?? m[3]) as string)));
      const target = [base.replace(/\.js$/, '.ts'), `${base}.ts`, `${base}/index.ts`].find((c) =>
        all.has(c),
      );
      if (target && !seen.has(target)) stack.push(target);
    }
  }
  return seen;
}

describe('módulos sueltos (no conectados a `pa`)', () => {
  const all = new Set(walk('src').map((p) => posix(relative('.', p))));
  // src/pa.ts es la entrada de `pa` (caché de compilación) y carga src/cli.ts.
  const reachable = new Set([
    ...reachableFrom('src/cli.ts', all),
    ...reachableFrom('src/pa.ts', all),
  ]);
  const unwired = [...all].filter((f) => !reachable.has(f)).sort();

  it('cada módulo de src/ está conectado o explicado en KNOWN_UNWIRED', () => {
    expect(unwired.filter((f) => !(f in KNOWN_UNWIRED))).toEqual([]);
  });

  it('KNOWN_UNWIRED solo encoge: al cablear o borrar un módulo, quita su entrada', () => {
    const stale = Object.keys(KNOWN_UNWIRED).filter((f) => !all.has(f) || reachable.has(f));
    expect(stale, `entradas que sobran en KNOWN_UNWIRED: ${stale.join(', ')}`).toEqual([]);
  });

  it('el grafo llega al núcleo, a lo cableado y a lo que funciona (computer use, tele)', () => {
    for (const f of [
      'src/core/agent.ts',
      'src/core/tool-registry.ts',
      'src/permissions.ts',
      'src/tools/computer.ts',
      'src/screen/windows.ts',
      'src/tools/tv.ts',
      'src/tv/lgtv.ts',
      'src/maintenance.ts',
      'src/audit/audit-cli.ts',
      'src/audit/query.ts',
    ]) {
      expect(reachable.has(f), `${f} debería estar cableado`).toBe(true);
    }
  });
});
