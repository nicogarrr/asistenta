import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { runBattery, validateBattery } from '../scripts/e2e/runner.mjs';

const dir = () => mkdtempSync(join(tmpdir(), 'e2e-runner-'));

async function bateria(
  cuerpo: string,
): Promise<{ file: string; cases: Array<Record<string, unknown>> }> {
  const file = join(dir(), 'bateria.mjs');
  writeFileSync(file, cuerpo);
  const mod = (await import(pathToFileURL(file).href)) as { cases: Array<Record<string, unknown>> };
  return { file, cases: mod.cases };
}

describe('validateBattery', () => {
  it('una batería bien armada no tiene problemas', () => {
    expect(validateBattery([{ flow: 'a', id: 'uno', run: () => {} }])).toEqual([]);
  });

  it('vacía, sin run, sin flujo, duplicados o timeoutMs inválido lo dice', () => {
    expect(validateBattery([])).toEqual(['la batería está vacía']);
    expect(validateBattery([{ flow: 'a', id: 'uno' }])).toEqual(['caso uno sin run()']);
    expect(validateBattery([{ id: 'uno', run: () => {} }])).toEqual(['caso uno sin flujo']);
    const dup = validateBattery([
      { flow: 'a', id: 'uno', run: () => {} },
      { flow: 'a', id: 'uno', run: () => {} },
    ]);
    expect(dup).toEqual(['caso duplicado a::uno']);
    expect(validateBattery([{ flow: 'a', id: 'uno', run: () => {}, timeoutMs: -5 }])).toEqual([
      'caso uno con timeoutMs inválido',
    ]);
  });
});

describe('runBattery (cada repetición en su proceso hijo)', () => {
  it('repite cada caso y pasa solo si run() no lanza', async () => {
    const { file, cases } = await bateria(`export const cases = [
      { id: 'bien', flow: 'a', run: async () => {} },
      { id: 'mal', flow: 'a', run: async () => { throw new Error('kaput'); } },
    ];
    `);
    const results = await runBattery(file, cases, { repeats: 3 });
    expect(results).toHaveLength(6);
    expect(
      results
        .filter((r: { caseId: string }) => r.caseId === 'bien')
        .every((r: { ok: boolean }) => r.ok),
    ).toBe(true);
    expect(
      results
        .filter((r: { caseId: string }) => r.caseId === 'mal')
        .every((r: { ok: boolean; error: string }) => !r.ok && r.error === 'kaput'),
    ).toBe(true);
    expect(results.map((r: { run: number }) => r.run)).toEqual([1, 2, 3, 1, 2, 3]);
  });

  it('el timeout mata el proceso: no sigue vivo ni se solapa con la siguiente repetición', async () => {
    const marks = dir();
    process.env.E2E_MARK_DIR = marks;
    const { file, cases } = await bateria(`import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      export const cases = [{
        id: 'lento', flow: 'a', timeoutMs: 50,
        run: async ({ run }) => {
          writeFileSync(join(process.env.E2E_MARK_DIR, 'start-' + run), '');
          await new Promise((r) => setTimeout(r, 5000));
          writeFileSync(join(process.env.E2E_MARK_DIR, 'end-' + run), '');
        },
      }];
    `);
    const t0 = Date.now();
    const results = await runBattery(file, cases, { repeats: 2 });
    const elapsed = Date.now() - t0;
    expect(results).toHaveLength(2);
    expect(
      results.every(
        (r: { ok: boolean; error: string }) => !r.ok && r.error === 'el caso superó 50 ms',
      ),
    ).toBe(true);
    // Ni esperó los 5 s de cada repetición...
    expect(elapsed).toBeLessThan(4_000);
    // ...y tras declararse timeout, ningún hijo siguió vivo hasta escribir su marca final.
    await new Promise((r) => setTimeout(r, 300));
    expect(readdirSync(marks).filter((f) => f.startsWith('end-'))).toEqual([]);
    expect(readdirSync(marks).filter((f) => f.startsWith('start-'))).toEqual([
      'start-1',
      'start-2',
    ]);
  });

  it('SIGTERM da opción a recoger antes de morir', async () => {
    const marks = dir();
    process.env.E2E_MARK_DIR = marks;
    const { file, cases } = await bateria(`import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      export const cases = [{
        id: 'colgado', flow: 'a', timeoutMs: 50,
        run: async () => {
          process.on('SIGTERM', () => { writeFileSync(join(process.env.E2E_MARK_DIR, 'recogido'), ''); process.exit(0); });
          await new Promise((r) => setTimeout(r, 10000));
        },
      }];
    `);
    const results = await runBattery(file, cases, { repeats: 1 });
    expect(results[0].ok).toBe(false);
    expect(existsSync(join(marks, 'recogido'))).toBe(true);
  });

  it('un caso roto no para a los demás', async () => {
    const marks = dir();
    process.env.E2E_MARK_DIR = marks;
    const { file, cases } = await bateria(`import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      export const cases = [
        { id: 'mal', flow: 'a', run: async () => { throw new Error('x'); } },
        { id: 'después', flow: 'a', run: async () => { writeFileSync(join(process.env.E2E_MARK_DIR, 'llegó'), ''); } },
      ];
    `);
    const results = await runBattery(file, cases, { repeats: 1 });
    expect(existsSync(join(marks, 'llegó'))).toBe(true);
    expect(results).toHaveLength(2);
  });

  it('un nieto que ignora SIGTERM no sobrevive al timeout (repro del auditor)', async () => {
    const marks = dir();
    process.env.E2E_MARK_DIR = marks;
    const { file, cases } = await bateria(`export const cases = [{
      id: 'nieto', flow: 'a', timeoutMs: 100,
      run: async () => {
        const { spawn } = await import('node:child_process');
        const g = spawn(process.execPath, ['-e',
          "process.on('SIGTERM',()=>{});setTimeout(()=>{require('fs').writeFileSync(process.env.E2E_MARK_DIR+'/nieto-fin','');},1000);setInterval(()=>{},1000);"],
          { stdio: 'ignore', env: process.env });
        g.unref();
        await new Promise((r) => setTimeout(r, 10000));
      },
    }];
    `);
    const results = await runBattery(file, cases, { repeats: 1, killGraceMs: 500 });
    expect(results[0].ok).toBe(false);
    expect(results[0].error).toBe('el caso superó 100 ms');
    // El nieto escribiría al segundo: si el runner hubiera seguido al cerrar el hijo, existiría.
    await new Promise((r) => setTimeout(r, 1200));
    expect(existsSync(join(marks, 'nieto-fin'))).toBe(false);
  });

  it('un hijo que imprime la marca y sale 7 NO es un éxito (repro del auditor)', async () => {
    const { file, cases } = await bateria(`export const cases = [
      { id: 'farsante', flow: 'a', run: () => { console.log('@@E2E_RESULT@@{"ok":true,"ms":1}'); process.exit(7); } },
    ];
    `);
    const results = await runBattery(file, cases, { repeats: 1 });
    expect(results[0].ok).toBe(false);
    expect(results[0].error).toContain('exit 7');
  });

  it('un caso que deja procesos vivos al terminar no pasa: es una fuga y se mata', async () => {
    const marks = dir();
    process.env.E2E_MARK_DIR = marks;
    const { file, cases } = await bateria(`export const cases = [{
      id: 'fuga', flow: 'a',
      run: async () => {
        const { spawn } = await import('node:child_process');
        const g = spawn(process.execPath, ['-e',
          "setTimeout(()=>{require('fs').writeFileSync(process.env.E2E_MARK_DIR+'/fuga-fin','');},5000);setInterval(()=>{},1000);"],
          { detached: process.platform === 'win32', stdio: 'ignore', env: process.env });
        g.unref();
      },
    }];
    `);
    const results = await runBattery(file, cases, { repeats: 1, leakGraceMs: 400 });
    expect(results[0].ok).toBe(false);
    expect(results[0].error).toContain('dejó procesos vivos al terminar');
    await new Promise((r) => setTimeout(r, 800));
    expect(existsSync(join(marks, 'fuga-fin'))).toBe(false);
  });

  it('un hijo que muere sin resultado se declara con su exit', async () => {
    const { file, cases } = await bateria(`export const cases = [
      { id: 'exitea', flow: 'a', run: () => { process.exit(7); } },
    ];
    `);
    const results = await runBattery(file, cases, { repeats: 1 });
    expect(results[0].ok).toBe(false);
    expect(results[0].error).toContain('exit 7');
  });

  it('respeta el filtro only, avisa por onResult y mide milisegundos reales', async () => {
    const { file, cases } = await bateria(`export const cases = [
      { id: 'canal', flow: 'tv', run: async () => { await new Promise((r) => setTimeout(r, 30)); } },
      { id: 'leer', flow: 'ocr', run: async () => {} },
    ];
    `);
    const vistos: string[] = [];
    const results = await runBattery(file, cases, {
      repeats: 1,
      only: (c: { flow: string }) => c.flow === 'tv',
      onResult: (r: { caseId: string }) => vistos.push(r.caseId),
    });
    expect(results.map((r: { caseId: string }) => r.caseId)).toEqual(['canal']);
    expect(results[0].ms).toBeGreaterThanOrEqual(20);
    expect(vistos).toEqual(['canal']);
  });
});
