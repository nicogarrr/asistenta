/**
 * El fakellm guarda el índice del guion en <script>.idx (disco) para que
 * qa-harness.setScript pueda reiniciarlo. Regresión del bug latente: si el daemon
 * ya había hecho llamadas LLM antes del setScript, el guion nuevo se leía desde el
 * índice viejo y sus primeras entradas se saltaban.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const FAKELLM = join(__dirname, '..', 'scripts', 'qa-daemon', 'fakellm.mjs');

let hijo: ChildProcess | null = null;
afterEach(() => {
  hijo?.kill('SIGKILL');
  hijo = null;
});

async function arrancaFakellm(dir: string): Promise<{ port: number; scriptFile: string }> {
  const scriptFile = join(dir, 'script.json');
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  hijo = spawn(process.execPath, [FAKELLM, String(port), scriptFile, join(dir, 'req.jsonl')], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  // Espera al listen: fakellm anuncia el puerto por stderr.
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('fakellm no arrancó en 10 s')), 10_000);
    hijo?.stderr?.on('data', () => {
      clearTimeout(t);
      resolve();
    });
  });
  return { port, scriptFile };
}

/** Una petición de chat completions; devuelve el primer delta de contenido. */
async function pide(port: number): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'test', messages: [] }),
  });
  const sse = await res.text();
  const m = sse.match(/"content":"([^"]*)"/);
  return m?.[1] ?? '';
}

describe('fakellm: índice del guion en disco', () => {
  it('reescribir guion + índice a 0 sirve el guion nuevo desde su PRIMERA entrada', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-fakellm-idx-'));
    writeFileSync(join(dir, 'script.json'), JSON.stringify([{ text: 'A1' }, { text: 'A2' }]));
    const { port, scriptFile } = await arrancaFakellm(dir);
    expect(await pide(port)).toBe('A1'); // el daemon "ya llamó" antes del setScript
    // Equivalente a qa.setScript(guionNuevo): guion nuevo + índice reiniciado.
    writeFileSync(scriptFile, JSON.stringify([{ text: 'B1' }, { text: 'B2' }]));
    writeFileSync(`${scriptFile}.idx`, '0');
    expect(await pide(port)).toBe('B1'); // antes del fix saldría B2 (índice viejo = 1)
    expect(await pide(port)).toBe('B2');
  });

  it('sin reinicio el índice continúa (comportamiento base intacto)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-fakellm-idx-'));
    writeFileSync(join(dir, 'script.json'), JSON.stringify([{ text: 'A1' }, { text: 'A2' }]));
    const { port } = await arrancaFakellm(dir);
    expect(await pide(port)).toBe('A1');
    expect(await pide(port)).toBe('A2');
    expect(await pide(port)).toBe('FIN_GUION');
  });

  it('sin fichero .idx (arranque limpio) empieza en 0 y lo persiste', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-fakellm-idx-'));
    const scriptFile = join(dir, 'script.json');
    writeFileSync(scriptFile, JSON.stringify([{ text: 'U1' }, { text: 'U2' }]));
    const { port } = await arrancaFakellm(dir);
    expect(await pide(port)).toBe('U1');
    expect(readFileSync(`${scriptFile}.idx`, 'utf8')).toBe('1');
    expect(await pide(port)).toBe('U2');
  });
});
