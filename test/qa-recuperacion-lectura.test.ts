import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import type { Boundary, PilotResult } from '../qa/recuperacion-lectura/pilot.js';
import { openSqlite } from '../src/sqlite.js';

const worker = fileURLToPath(new URL('../qa/recuperacion-lectura/worker.ts', import.meta.url));
const temp: string[] = [];
const expected = 'Nota A: 6; nota B: 5; total: 11.';
const allWork = ['read-a', 'read-b', 'scripted-provider'];
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pa-recovery-qa-'));
  temp.push(dir);
  writeFileSync(join(dir, '.qa-recuperacion-lectura'), 'synthetic-only\n');
  return dir;
}

afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function invoke(dir: string, mode: 'start' | 'resume'): PilotResult {
  const child = spawnSync(process.execPath, ['--import', 'tsx', worker, dir, mode], {
    encoding: 'utf8',
    env,
    timeout: 8_000,
  });
  expect(child.status, child.error?.message ?? child.stderr).toBe(0);
  return JSON.parse(child.stdout) as PilotResult;
}

function stoppedAt(dir: string, point: Boundary, onPause?: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', worker, dir, 'start', point], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env,
    });
    if (!child.stdout || !child.stderr) {
      child.kill('SIGKILL');
      reject(new Error('Expected piped QA worker output'));
      return;
    }
    let stderr = '';
    let stdout = '';
    let paused = false;
    let assertion: unknown;
    let expired = false;
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    const timeout = setTimeout(() => {
      expired = true;
      child.kill('SIGKILL');
    }, 9_000);
    child.on('message', (msg) => {
      if ((msg as { point?: unknown })?.point !== point || paused) return;
      paused = true;
      try {
        onPause?.();
      } catch (err) {
        assertion = err;
      }
      child.kill('SIGKILL'); // targets only the QA worker this test just launched
    });
    child.once('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    child.once('close', (_code, signal) => {
      clearTimeout(timeout);
      if (assertion) return reject(assertion);
      if (expired || !paused || signal !== 'SIGKILL' || stdout !== '') {
        return reject(new Error(`Did not stop at ${point}: ${String(signal)} ${stderr}`));
      }
      resolve();
    });
  });
}

function trace(dir: string): string[] {
  try {
    return readFileSync(join(dir, 'trace.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

it.each([
  ['ready', []],
  ['a-saved', ['read-a']],
  ['notes-saved', ['read-a', 'read-b']],
] as const)(
  'continues from confirmed %s after killing the first process',
  async (point, before) => {
    const dir = fixture();
    await stoppedAt(dir, point);
    expect(trace(dir)).toEqual(before);
    expect(invoke(dir, 'resume')).toEqual({ status: 'done', answer: expected, recovered: false });
    expect(trace(dir)).toEqual(allWork);
  },
  20_000,
);

it.each([
  ['a-claimed', []],
  ['a-read', ['read-a']],
  ['b-read', ['read-a', 'read-b']],
  ['answer-generated', allWork],
] as const)(
  'does not retry at an unconfirmed %s boundary',
  async (point, before) => {
    const dir = fixture();
    await stoppedAt(dir, point, () => {
      // A second live process cannot take ownership of the in-flight phase either.
      expect(invoke(dir, 'resume')).toEqual({ status: 'unverified', reason: 'in-flight' });
    });
    expect(trace(dir)).toEqual(before);
    expect(invoke(dir, 'resume')).toEqual({ status: 'unverified', reason: 'in-flight' });
    expect(trace(dir)).toEqual(before);
  },
  25_000,
);

it('recovers a finalized answer even if the first process died before printing it', async () => {
  const dir = fixture();
  await stoppedAt(dir, 'done');
  expect(trace(dir)).toEqual(allWork);
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(invoke(dir, 'resume')).toEqual({ status: 'done', answer: expected, recovered: true });
    expect(trace(dir)).toEqual(allWork);
  }
}, 20_000);

it('does not invent a missing checkpoint or continue an invalid one', () => {
  const dir = fixture();
  expect(invoke(dir, 'resume')).toEqual({ status: 'unverified', reason: 'missing' });
  expect(trace(dir)).toEqual([]);
  expect(invoke(dir, 'start')).toMatchObject({ status: 'done' });
  expect(invoke(dir, 'start')).toEqual({ status: 'unverified', reason: 'already-exists' });
  const db = openSqlite(join(dir, 'checkpoint.sqlite'));
  try {
    db.exec(
      "UPDATE recovery_pilot SET phase = 'a-saved', count_a = NULL, count_b = NULL, answer = NULL WHERE id = 1",
    );
  } finally {
    db.close();
  }
  expect(invoke(dir, 'resume')).toEqual({ status: 'unverified', reason: 'invalid-state' });
  expect(trace(dir)).toEqual(allWork);
}, 20_000);
