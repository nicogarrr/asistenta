import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Las dependencias instaladas tienen que ser las que fija package-lock.json.
 *
 * Tras un `git pull` sin `npm ci` (o un node_modules copiado de un clon viejo) los tests
 * corren contra versiones antiguas y fallan con mensajes que confunden: así pasó con
 * test/mail-recipients-envelope.test.ts, que fallaba con nodemailer 10.0.13 cuando
 * package.json ya pedía 10.3.1 (el arreglo de seguridad de addressparser). Este test
 * dice directamente qué paquete está desfasado y qué hacer.
 */
type Lock = { packages: Record<string, { version?: string; optional?: boolean }> };
type Pkg = Record<
  'dependencies' | 'devDependencies' | 'optionalDependencies',
  Record<string, string> | undefined
>;

const root = new URL('../', import.meta.url);
const readJson = <T>(rel: string): T => JSON.parse(readFileSync(new URL(rel, root), 'utf8')) as T;

function installedVersion(name: string): string | null {
  try {
    return readJson<{ version: string }>(`node_modules/${name}/package.json`).version;
  } catch {
    return null;
  }
}

function directDependencies(pkg: Pkg): Record<string, string> {
  return { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
}

function lockedDirectDependencyProblems(pkg: Pkg, lock: Lock): string[] {
  const problems: string[] = [];
  for (const [name, pin] of Object.entries(directDependencies(pkg))) {
    const locked = lock.packages[`node_modules/${name}`]?.version;
    if (locked !== pin)
      problems.push(`${name}: package.json pide ${pin}, lock: ${locked ?? 'sin versión'}`);
  }
  return problems;
}

const pkg = readJson<Pkg>('package.json');
const lock = readJson<Lock>('package-lock.json');

describe('las versiones directas están fijadas en package-lock.json', () => {
  it('cada dependencia declarada tiene una versión exacta correspondiente en el lock', () => {
    expect(Object.keys(directDependencies(pkg)).length).toBeGreaterThan(0);
    expect(lockedDirectDependencyProblems(pkg, lock)).toEqual([]);
  });

  it('detecta entradas ausentes y versiones distintas, aunque sean opcionales', () => {
    const example = {
      dependencies: { app: '1.0.0' },
      devDependencies: { build: '2.1.0', lint: '4.0.0' },
      optionalDependencies: { native: '3.0.0' },
    };
    expect(
      lockedDirectDependencyProblems(example, {
        packages: {
          'node_modules/app': { version: '1.0.0' },
          'node_modules/build': { version: '2.0.0' },
          'node_modules/native': { optional: true },
        },
      }),
    ).toEqual([
      'build: package.json pide 2.1.0, lock: 2.0.0',
      'lint: package.json pide 4.0.0, lock: sin versión',
      'native: package.json pide 3.0.0, lock: sin versión',
    ]);
  });
});

describe('node_modules coincide con package-lock.json', () => {
  it('cada dependencia directa está instalada en la versión del lock', () => {
    const stale: string[] = [];
    for (const name of Object.keys(directDependencies(pkg))) {
      const entry = lock.packages[`node_modules/${name}`];
      if (!entry?.version) continue; // La comprobación del lock anterior informa de este caso.
      const have = installedVersion(name);
      if (have === null && entry.optional) continue;
      if (have !== entry.version)
        stale.push(`${name} ${have ?? 'no instalado'} (el lock pide ${entry.version})`);
    }
    expect(stale, `node_modules desfasado, ejecuta \`npm ci\`: ${stale.join('; ')}`).toEqual([]);
  });
});
