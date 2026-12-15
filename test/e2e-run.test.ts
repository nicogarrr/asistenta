import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { partialFileSlug } from '../scripts/e2e/run.mjs';

describe('run.mjs de punta a punta', () => {
  const script = resolve('scripts/e2e/run.mjs');
  const nuevoDir = () => mkdtempSync(join(tmpdir(), 'e2e-run-'));

  const escribeBateria = (dir: string, cuerpo: string) => {
    const file = join(dir, 'bateria.mjs');
    writeFileSync(file, cuerpo);
    return file;
  };

  it.each([
    { E2E_MODEL_BASE_URL: 'https://opencode.ai/inference/go/openai/v1' },
    { E2E_MODEL_ID: 'deepseek-v4.1-flash' },
    { E2E_MODEL_BASE_URL: '  ', E2E_MODEL_ID: '' },
  ])('rechaza configuración parcial de modelo antes de correr casos: %j', (envModel) => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    try {
      const r = spawnSync(
        process.execPath,
        [script, '--battery', resolve('scripts/e2e/bateria-modelos.mjs'), '--out', out],
        { encoding: 'utf8', env: { ...envModel } },
      );
      expect(r.status, r.stderr).toBe(2);
      expect(r.stderr).toContain('Medición incompleta');
      expect(existsSync(out)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('etiqueta el modo y no compara resultados reales ni con el mismo modelo solicitado', () => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    try {
      const modes = [
        { mode: 'scripted' },
        { mode: 'real', modelId: 'modelo-a' },
        { mode: 'real', modelId: 'modelo-b' },
        { mode: 'real', modelId: 'modelo-b' },
      ];
      const history = [];
      for (const [i, measurement] of modes.entries()) {
        const bat = escribeBateria(
          dir,
          `export const measurement = ${JSON.stringify(measurement)};
           export const cases = [{ id: 'uno', flow: 'a', run: async () => {} }];`,
        );
        const r = spawnSync(
          process.execPath,
          [script, '--battery', bat, '--out', out, '--repeats', '1'],
          {
            encoding: 'utf8',
          },
        );
        expect(r.status, r.stderr).toBe(0);
        const md = readFileSync(join(out, 'latest.md'), 'utf8');
        expect(md).toContain(i === 0 ? 'Modo: guionizado' : 'Modo: modelo real solicitado');
        expect(md).not.toContain('Respecto al informe anterior:');
        history.push(JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8')).meta.measurement);
      }
      expect(history).toEqual(modes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('batería verde: exit 0 y escribe latest.json, latest.md e history.jsonl', () => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    const bat = escribeBateria(
      dir,
      `export const cases = [
        { id: 'crear', flow: 'recordatorios', run: async () => {} },
        { id: 'leer', flow: 'ocr', run: async () => {} },
      ];
      `,
    );
    const r = spawnSync(
      process.execPath,
      [script, '--battery', bat, '--out', out, '--repeats', '2', '--label', 'prueba'],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('CUMPLE');
    expect(r.stdout).not.toContain('PARCIAL');
    const report = JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'));
    expect(report.summary.global.runs).toBe(4);
    expect(report.summary.global.passes).toBe(4);
    expect(report.verdict.ok).toBe(true);
    expect(readFileSync(join(out, 'latest.md'), 'utf8')).toContain('# Batería E2E: prueba');
    expect(readFileSync(join(out, 'history.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('con un caso roto: exit 1 y el informe lo nombra', () => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    const bat = escribeBateria(
      dir,
      `export const cases = [
        { id: 'bien', flow: 'web', run: async () => {} },
        { id: 'mal', flow: 'web', run: async () => { throw new Error('no va'); } },
      ];
      `,
    );
    const r = spawnSync(
      process.execPath,
      [script, '--battery', bat, '--out', out, '--repeats', '1', '--min-global', '0.95'],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(1);
    expect(r.stdout).toContain('NO CUMPLE');
    const report = JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'));
    expect(report.summary.broken).toEqual(['web/mal']);
    expect(report.summary.cases.find((c: { caseId: string }) => c.caseId === 'mal').lastError).toBe(
      'no va',
    );
  });

  it('batería mal armada: exit 2 sin escribir informe', () => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    const bat = escribeBateria(dir, 'export const cases = [];\n');
    const r = spawnSync(process.execPath, [script, '--battery', bat, '--out', out], {
      encoding: 'utf8',
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('la batería está vacía');
    expect(existsSync(join(out, 'latest.json'))).toBe(false);
  });

  it('la segunda ejecución compara con el informe anterior', () => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    const bat = escribeBateria(
      dir,
      `export const cases = [{ id: 'uno', flow: 'a', run: async () => {} }];\n`,
    );
    const args = [script, '--battery', bat, '--out', out, '--repeats', '1'];
    expect(spawnSync(process.execPath, args, { encoding: 'utf8' }).status).toBe(0);
    expect(spawnSync(process.execPath, args, { encoding: 'utf8' }).status).toBe(0);
    expect(readFileSync(join(out, 'latest.md'), 'utf8')).toContain('Respecto al informe anterior:');
    expect(readFileSync(join(out, 'history.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('--only es parcial: no toca latest ni history, lo dice y nombra la cobertura no ejecutada', () => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    const bat = escribeBateria(
      dir,
      `export const cases = [
        { id: 'uno', flow: 'tv', run: async () => {} },
        { id: 'dos', flow: 'ocr', run: async () => {} },
        { id: 'pagar', flow: 'dinero', run: async () => { throw new Error('crítico roto'); } },
      ];
      `,
    );
    // Pasada global primero: deja latest.json e history.jsonl.
    const completa = spawnSync(
      process.execPath,
      [script, '--battery', bat, '--out', out, '--repeats', '1'],
      { encoding: 'utf8' },
    );
    expect(completa.status).toBe(1);
    const latestAntes = readFileSync(join(out, 'latest.json'), 'utf8');
    // Pasada parcial: el caso crítico roto NO está en el alcance y aun así no puede esconderse.
    const r = spawnSync(
      process.execPath,
      [script, '--battery', bat, '--out', out, '--repeats', '1', '--only', 'ocr'],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('CUMPLE PARCIAL (solo: ocr)');
    expect(r.stdout).toContain('no sustituye al informe global');
    expect(r.stdout).toContain('Cobertura no ejecutada: dinero, tv');
    // latest.json intacto (sigue mostrando el fallo crítico) y la historia no crece.
    expect(readFileSync(join(out, 'latest.json'), 'utf8')).toBe(latestAntes);
    expect(JSON.parse(latestAntes).summary.broken).toEqual(['dinero/pagar']);
    expect(readFileSync(join(out, 'history.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    // El informe parcial vive aparte y marca la cobertura que falta.
    const parcial = JSON.parse(
      readFileSync(join(out, `partial-${partialFileSlug('ocr')}.json`), 'utf8'),
    );
    expect(parcial.meta.partialOnly).toBe('ocr');
    expect(parcial.meta.skippedFlows).toEqual(['dinero', 'tv']);
    const parcialMd = readFileSync(join(out, `partial-${partialFileSlug('ocr')}.md`), 'utf8');
    expect(parcialMd).toContain('Ejecución parcial: solo el flujo «ocr»');
    expect(parcialMd).toContain('## Cobertura no ejecutada en esta pasada');
    expect(parcialMd).toContain('- dinero');
  });

  it('pasada parcial sin global previa: no crea latest.json', () => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    const bat = escribeBateria(
      dir,
      `export const cases = [{ id: 'uno', flow: 'tv', run: async () => {} }];\n`,
    );
    const r = spawnSync(
      process.execPath,
      [script, '--battery', bat, '--out', out, '--repeats', '1', '--only', 'tv'],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(out, 'latest.json'))).toBe(false);
    expect(existsSync(join(out, 'history.jsonl'))).toBe(false);
    expect(existsSync(join(out, `partial-${partialFileSlug('tv')}.json`))).toBe(true);
  });

  it('--only con «../» no escribe fuera de --out (repro del auditor)', () => {
    const dir = nuevoDir();
    const out = join(dir, 'out');
    const bat = escribeBateria(
      dir,
      `export const cases = [{ id: 'uno', flow: 'tv', run: async () => {} }];\n`,
    );
    const r = spawnSync(
      process.execPath,
      [script, '--battery', bat, '--out', out, '--repeats', '1', '--only', 'x/../../escape'],
      { encoding: 'utf8' },
    );
    expect(r.status).toBe(1);
    // Nada en el padre de --out: ni escape.json ni escape.md.
    expect(existsSync(join(dir, 'escape.json'))).toBe(false);
    expect(existsSync(join(dir, 'escape.md'))).toBe(false);
    // El informe parcial queda dentro de --out con nombre saneado.
    expect(existsSync(join(out, `partial-${partialFileSlug('x/../../escape')}.json`))).toBe(true);
    expect(partialFileSlug('x/../../escape')).toMatch(/^[a-z0-9._-]+$/);
  });

  it('flujos que solo difieren en separadores no comparten fichero parcial', () => {
    expect(partialFileSlug('a/b')).not.toBe(partialFileSlug('a_b'));
  });
});
