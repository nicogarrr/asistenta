/**
 * Repintado adaptativo en la verificación del LOTE (batch): igual que la acción
 * suelta, el lote sondea cada ~60 ms hasta PA_VERIFY_SETTLE_MS y sale en cuanto
 * el veredicto es ESTABLE (mismo done+nº de huellas dos sondeos seguidos).
 *
 * Tres propiedades, con marcos PNG sintéticos (grises, vía zlib: el comparador
 * rápido los procesa en proceso, sin PowerShell):
 *  1. cambio que asienta rápido → sale ANTES del presupuesto (antes: siempre lo
 *     pagaba entero);
 *  2. pantalla inerte → "NO ha cambiado" solo tras el presupuesto completo
 *     (declarar ausencia de cambio antes de tiempo sería mentira);
 *  3. cambio que aterriza TARDE se cuenta: sin firma estable no hay salida.
 */
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import type { ActionGate, ScreenBackend, ScreenShot } from '../src/tools/computer.js';
import { createComputerTool } from '../src/tools/computer.js';

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    webMaxCostEur: 0,
    voiceWake: { engine: 'whisper', owwModel: '', owwThreshold: 0.5 },
    provider: 'test',
    model: 'test',
    baseUrl: 'http://localhost',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 32_000,
    dailyBudgetEur: 0,
    toolTimeoutMs: 5_000,
    runTimeoutMs: 5_000,
    idleTimeoutMs: 5_000,
    screenshotMaxEdge: 1280,
    screenshotQuality: 80,
    verifyActions: true,
    verifySettleMs: 600,
    cron: [],
    retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
    maxToolCalls: 10,
    downloadCookiesBrowser: '',
    curlImpersonatePath: '',
    browserChannel: 'chrome',
    ...overrides,
  };
}

// --- PNG en grises sintético (misma técnica que scripts/cua-bench.mjs) -------
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const b of buf) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

const W = 64;
const H = 64;

function grayPng(paint: (x: number, y: number) => number): Buffer {
  const raw = Buffer.alloc(H * (W + 1));
  for (let y = 0; y < H; y++) {
    const row = y * (W + 1);
    raw[row] = 0;
    for (let x = 0; x < W; x++) raw[row + 1 + x] = paint(x, y);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const INERTE = grayPng(() => 30);
// Bloque de 16x16 cambiado: 6,25% del marco, muy por encima del umbral (0,06%).
const CAMBIADO = grayPng((x, y) => (x >= 24 && x < 40 && y >= 24 && y < 40 ? 220 : 30));

function shot(image: Buffer): ScreenShot {
  return { image, mimeType: 'image/png', width: W, height: H, nativeWidth: W, nativeHeight: H };
}

/**
 * Backend que sirve los marcos en orden: el primero es la captura `before` y
 * los siguientes los sondeos posteriores; agotada la lista repite el último.
 */
function scriptedBackend(frames: Buffer[]): { backend: ScreenBackend; captures: () => number } {
  let i = 0;
  const backend: ScreenBackend = {
    screenshot: async () => {
      const frame = frames[Math.min(i, frames.length - 1)] ?? INERTE;
      i += 1;
      return shot(frame);
    },
    click: async () => {},
    move: async () => {},
    drag: async () => {},
    type: async () => {},
    key: async () => {},
    screenSize: async () => ({ width: W, height: H }),
  };
  return { backend, captures: () => i };
}

const allowAll: ActionGate = () => ({ verdict: 'allow', reason: '' });

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0];
  return first && first.type === 'text' ? (first.text ?? '') : '';
}

const LOTE: { action: 'batch'; actions: Array<Record<string, unknown>> } = {
  action: 'batch',
  actions: [
    { action: 'key', key: 'a' },
    { action: 'key', key: 'b' },
  ],
};

describe('verificación adaptativa del lote', () => {
  it('cambio que asienta rápido: sale antes del presupuesto y declara el efecto', async () => {
    const { backend, captures } = scriptedBackend([INERTE, CAMBIADO]);
    const tool = createComputerTool(makeConfig({ verifySettleMs: 600 }), backend, allowAll);
    const t0 = Date.now();
    const result = await tool.execute('t1', LOTE);
    const elapsed = Date.now() - t0;
    // Antes: sleep(600) + 1 captura, >=600 ms siempre. Ahora: sondeo a ~60 ms
    // (firma nueva) + sondeo a ~120 ms (firma estable) → sale. 3 capturas:
    // before + 2 sondeos. El margen (450) absorbe máquinas cargadas sin admitir
    // el comportamiento viejo.
    expect(elapsed).toBeLessThan(450);
    expect(captures()).toBe(3);
    expect(textOf(result)).toMatch(/VERIFICACION: el lote ha tenido efecto/);
  }, 30_000);

  it('pantalla inerte: NO cambiado solo tras agotar el presupuesto', async () => {
    const { backend, captures } = scriptedBackend([INERTE]);
    const tool = createComputerTool(makeConfig({ verifySettleMs: 300 }), backend, allowAll);
    const t0 = Date.now();
    const result = await tool.execute('t1', LOTE);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(280);
    expect(captures()).toBeGreaterThanOrEqual(4); // before + sondeos de 60 ms
    expect(textOf(result)).toMatch(/NO ha cambiado tras el lote/);
  }, 30_000);

  it('cambio que aterriza tarde se cuenta: no hay salida con firma inestable', async () => {
    const { backend, captures } = scriptedBackend([
      INERTE, // before
      INERTE, // sondeo 1: nada
      INERTE, // sondeo 2: nada
      CAMBIADO, // sondeo 3: cambio (firma nueva, sigue)
      CAMBIADO, // sondeo 4: misma firma → sale
    ]);
    const tool = createComputerTool(makeConfig({ verifySettleMs: 600 }), backend, allowAll);
    const result = await tool.execute('t1', LOTE);
    expect(captures()).toBe(5);
    expect(textOf(result)).toMatch(/VERIFICACION: el lote ha tenido efecto/);
  }, 30_000);
});
