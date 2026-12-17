import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { instalar } from '../scripts/instalar.mjs';

// Tropiezos de la primera instalación en un Windows nuevo: compilar con el antivirus
// bloqueando archivos, no tener git y el aviso de SmartScreen al abrir instalar.bat.
function deps(over: Record<string, unknown> = {}) {
  const out: string[] = [];
  const d = {
    nodeVersion: 'v24.3.0',
    cwd: 'C:\\Asistenta',
    env: {},
    write: (s: string) => out.push(s),
    run: vi.fn(async () => 0),
    exists: () => false,
    copy: vi.fn(),
    readEnv: () => '',
    cli: vi.fn(async () => 1),
    vaultList: async () => null,
    vaultSet: vi.fn(async () => 0),
    ask: vi.fn(async () => ''),
    fetch: vi.fn(),
    ...over,
  };
  return { d, text: () => out.join('') };
}

describe('primera instalación en Windows', () => {
  it('si la compilación falla, explica EPERM/EBUSY (antivirus u otra ventana) antes de mandar a descargar', async () => {
    const run = vi.fn(async (_c: string, a: string[]) => (a[0] === 'run' ? 1 : 0));
    const { d, text } = deps({ run });
    expect(await instalar(d)).toBe(1);
    expect(text()).toContain('EPERM o EBUSY');
    expect(text()).toContain('el antivirus');
    expect(text().indexOf('EPERM')).toBeLessThan(text().indexOf('descarga Asistenta otra vez'));
  });

  it('el README dice qué hacer sin git y con el aviso de SmartScreen', () => {
    for (const f of ['README.md', 'README.es.md']) {
      const readme = readFileSync(join(import.meta.dirname, '..', f), 'utf8');
      expect(readme, f).toContain('https://git-scm.com');
    }
    // El aviso se nombra solo dentro de una prohibición con una salida segura
    // (instalador .exe verificado por huella); la instrucción vieja de
    // saltarse SmartScreen no puede reaparecer.
    const es = readFileSync(join(import.meta.dirname, '..', 'README.es.md'), 'utf8');
    expect(es).toContain('no pulses «Ejecutar de todas formas»');
    expect(es).not.toContain('pulsa «Más información» y luego «Ejecutar de todas formas»');
    // El instalador .exe solo se presenta de forma condicional: misma versión
    // oficial con .exe y huella, huella coincidente y Windows sin avisar; si
    // falta algo o Windows bloquea, la orden es parar, nunca continuar.
    expect(es).toContain('la huella coincide');
    expect(es).toContain('si falta alguno o Windows bloquea, no instales');
    const en = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8');
    expect(en).toContain('do not click "Run anyway"');
    expect(en).not.toContain('click "More info" and then "Run anyway"');
    expect(en).toContain('the hash matches');
    expect(en).toContain('if any is missing or Windows blocks it, do not install');
  });
});
