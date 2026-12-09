import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SenueloHandle } from '../src/senuelo/index.js';
import { arrancaSenuelo, SENUELO_AVISO_FILE } from '../src/senuelo-arranque.js';

const CANARIO = '/x?k=pa-canary-0123456789ab';
const dirs: string[] = [];
let h: SenueloHandle | null = null;
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'senuelo-arr-'));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  await h?.close();
  h = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function montaje(env: Record<string, string | undefined>, owner: number | null = 777) {
  const dir = tmp();
  const enviados: { chat: string; texto: string }[] = [];
  const logs: { nivel: string; msg: string; campos?: Record<string, unknown> }[] = [];
  const marcaPath = join(dir, SENUELO_AVISO_FILE);
  const arranca = () =>
    arrancaSenuelo({
      env,
      marcaPath,
      ownerChatId: owner,
      enviar: async (chat, texto) => {
        enviados.push({ chat, texto });
      },
      log: (nivel, msg, campos) => logs.push({ nivel, msg, ...(campos ? { campos } : {}) }),
    });
  return { arranca, enviados, logs, marcaPath };
}

const espera = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe('arranque del señuelo en el daemon', () => {
  it('sin PA_SENUELO=1 (o con otro valor) no abre nada', async () => {
    for (const v of [undefined, '', '0', 'true', 'yes']) {
      const m = montaje({ PA_SENUELO: v, PA_SENUELO_PORT: '0' });
      expect(await m.arranca()).toBeNull();
      expect(m.logs).toEqual([]);
    }
  });

  it('con PA_SENUELO=1 escucha solo en loopback y responde', async () => {
    const m = montaje({ PA_SENUELO: '1' });
    h = await m.arranca();
    expect(h?.host).toBe('127.0.0.1');
    const r = await fetch(`http://127.0.0.1:${h?.port}/admin`);
    expect(r.status).toBeLessThan(500);
    expect(m.logs.some((l) => l.msg === 'senuelo listening')).toBe(true);
  });

  it('un canario avisa al chat del dueño, una sola vez por hora, y escribe la marca', async () => {
    const m = montaje({ PA_SENUELO: '1' }, 777);
    h = await m.arranca();
    await fetch(`http://127.0.0.1:${h?.port}${CANARIO}`);
    await espera(() => m.enviados.length > 0);
    expect(m.enviados).toHaveLength(1);
    expect(m.enviados[0]?.chat).toBe('777');
    expect(m.enviados[0]?.texto).toContain('Señuelo tocado');
    const marca = JSON.parse(readFileSync(m.marcaPath, 'utf8')) as { ultimoAviso: number };
    expect(Number.isFinite(marca.ultimoAviso)).toBe(true);
    await fetch(`http://127.0.0.1:${h?.port}${CANARIO}`);
    await new Promise((r) => setTimeout(r, 100));
    expect(m.enviados).toHaveLength(1);
  });

  it('una marca reciente de un arranque anterior también frena el aviso', async () => {
    const m = montaje({ PA_SENUELO: '1' });
    writeFileSync(m.marcaPath, JSON.stringify({ ultimoAviso: Date.now() }));
    h = await m.arranca();
    await fetch(`http://127.0.0.1:${h?.port}${CANARIO}`);
    await new Promise((r) => setTimeout(r, 150));
    expect(m.enviados).toHaveLength(0);
  });

  it('sin dueño conocido no avisa a nadie, pero sigue registrando', async () => {
    const m = montaje({ PA_SENUELO: '1' }, null);
    h = await m.arranca();
    await fetch(`http://127.0.0.1:${h?.port}${CANARIO}`);
    await new Promise((r) => setTimeout(r, 100));
    expect(m.enviados).toEqual([]);
    expect(h?.registro().length).toBe(1);
  });

  it('un envío que falla no tumba el señuelo', async () => {
    const dir = tmp();
    h = await arrancaSenuelo({
      env: { PA_SENUELO: '1' },
      marcaPath: join(dir, SENUELO_AVISO_FILE),
      ownerChatId: 1,
      enviar: async () => {
        throw new Error('canal caído');
      },
      log: () => {},
    });
    const r = await fetch(`http://127.0.0.1:${h?.port}${CANARIO}`);
    expect(r.status).toBeLessThan(500);
  });

  it('PA_SENUELO_PORT fija el puerto; uno que no vale no arranca y lo dice', async () => {
    const libre = montaje({ PA_SENUELO: '1' });
    const tanteo = await libre.arranca();
    const port = tanteo?.port ?? 0;
    await tanteo?.close();
    const m = montaje({ PA_SENUELO: '1', PA_SENUELO_PORT: String(port) });
    h = await m.arranca();
    expect(h?.port).toBe(port);
    for (const malo of ['abc', '0', '70000', '-1', '80;rm']) {
      const mm = montaje({ PA_SENUELO: '1', PA_SENUELO_PORT: malo });
      expect(await mm.arranca()).toBeNull();
      expect(mm.logs[0]?.nivel).toBe('warn');
    }
  });

  it('PA_SENUELO_HOST fuera de loopback se rechaza: no se abre y el daemon sigue', async () => {
    for (const host of ['0.0.0.0', '192.168.1.5', '::']) {
      const m = montaje({ PA_SENUELO: '1', PA_SENUELO_HOST: host });
      expect(await m.arranca()).toBeNull();
      expect(m.logs.some((l) => l.nivel === 'warn' && l.msg === 'senuelo not started')).toBe(true);
    }
  });

  it('el daemon (cli.ts) lo arranca con el entorno del proceso y el dueño', () => {
    const cli = readFileSync(join(import.meta.dirname, '..', 'src', 'cli.ts'), 'utf8');
    const i = cli.indexOf('await arrancaSenuelo({');
    expect(i).toBeGreaterThan(0);
    const bloque = cli.slice(i, i + 900);
    expect(bloque).toContain('env: process.env');
    expect(bloque).toContain('ownerChatId: vigilanteOwnerId');
    expect(bloque).toContain('SENUELO_AVISO_FILE');
  });
});
