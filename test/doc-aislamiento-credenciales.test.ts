import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DOC = 'docs/aislamiento-credenciales.md';

function rutasCitadas(texto: string): string[] {
  const out = new Set<string>();
  for (const m of texto.matchAll(/`((?:src|test|docs)\/[\w./-]+)`/g)) out.add(m[1] as string);
  return [...out];
}

describe('docs/aislamiento-credenciales.md no cita lo que no existe', () => {
  const texto = readFileSync(DOC, 'utf8');
  const rutas = rutasCitadas(texto);

  it('cita ficheros y los cita con literales mínimos (no un documento vacío)', () => {
    expect(rutas.length).toBeGreaterThanOrEqual(30);
    expect(rutas.filter((r) => r.startsWith('test/')).length).toBeGreaterThanOrEqual(20);
  });

  it('cada fichero o test citado existe', () => {
    const faltan = rutas.filter((r) => !existsSync(r));
    expect(faltan).toEqual([]);
  });

  it('cada afirmación de las secciones 1 a 6 tiene un test citado en su fila', () => {
    const filas = texto
      .split('\n')
      .filter((l) => l.startsWith('| ') && !l.startsWith('| Qué') && !l.startsWith('|---'));
    expect(filas.length).toBeGreaterThanOrEqual(25);
    const sinTest = filas.filter((l) => !/`test\//.test(l));
    expect(sinTest).toEqual([]);
  });

  it('el test citado en cada fila contiene la palabra clave de esa fila (<!--k:palabra-->)', () => {
    const filas = texto.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Qué'));
    const sinClave = filas.filter((l) => !/<!--k:.+?-->/.test(l));
    expect(sinClave).toEqual([]);
    for (const fila of filas) {
      const clave = (/<!--k:(.+?)-->/.exec(fila)?.[1] ?? '').toLowerCase();
      const tests = [...fila.matchAll(/`(test\/[\w./-]+)`/g)].map((m) => m[1] as string);
      const alguno = tests.some((f) => readFileSync(f, 'utf8').toLowerCase().includes(clave));
      expect(alguno, `${clave} en ${tests.join(', ')}`).toBe(true);
    }
  });

  it('declara los límites: mismo usuario, chat al proveedor y sandbox apagado', () => {
    expect(texto).toContain('## Límites conocidos');
    expect(texto).toContain('Mismo usuario del sistema');
    expect(texto).toContain('llega al proveedor del modelo');
    expect(texto).toContain('apagado por defecto');
    expect(texto).toContain('## 7. Cuentas conectadas');
    expect(texto).toContain('no se reconoce por el texto');
  });
});
