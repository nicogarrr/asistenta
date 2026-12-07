/**
 * Pruebas de propiedades hechas a mano (generador con semilla fija, sin dependencias):
 * la puerta de aprobaciones del daemon (createDaemonGate) con llamadas y respuestas al azar.
 *
 *  A. Sin permisos reutilizables, un `allow` solo existe si el canal se preguntó en esa
 *     llamada y el humano dijo que sí. Denegar o que la pregunta reviente (falla cerrado)
 *     nunca ejecuta.
 *  B. Dinero y shell arriesgado NUNCA se aprueban por un permiso anterior:
 *     aunque antes se diera «Siempre» o «Sesión», cada llamada vuelve a preguntar.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalChoice } from '../src/channels/telegram.js';
import { approvalsDbPath, createDaemonGate } from '../src/cli.js';
import { THREAD_ALLOW_TOOLS } from '../src/core/toolset.js';

const MAIN = 'telegram:main:42#main';
const SEMILLA = 0x5eed1234;

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const elige = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;

type Llamada = { tool: string; args: Record<string, unknown> };

/** Llamadas que NO están en la lista libre: siempre exigen pregunta. */
const arriesgadas = (r: () => number): Llamada =>
  elige<Llamada>(r, [
    { tool: 'shell', args: { command: `rm -rf ./x${Math.floor(r() * 1000)}` } },
    { tool: 'shell', args: { command: `npm install paquete${Math.floor(r() * 1000)}` } },
    {
      tool: 'checkout',
      args: {
        action: 'search',
        url: 'https://tienda.invalid/pagar',
        query: `zapatillas ${Math.floor(r() * 100)}`,
      },
    },
  ]);

/** Las que nunca admiten un permiso reutilizable (dinero, shell arriesgado). */
const nuncaReutilizables = arriesgadas;

type Respuesta = 'deny' | 'once' | 'session' | 'always' | 'throw';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-prop-aprob-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function montaGate(respuestas: () => Respuesta) {
  const log: { respuesta: Respuesta }[] = [];
  const gate = createDaemonGate({
    threadKey: MAIN,
    dbPath: approvalsDbPath(dir),
    ask: async (): Promise<ApprovalChoice> => {
      const respuesta = respuestas();
      log.push({ respuesta });
      if (respuesta === 'throw') throw new Error('el canal se cayó');
      if (respuesta === 'deny') return { approved: false, scope: 'once' };
      return { approved: true, scope: respuesta };
    },
  });
  return { gate, log };
}

describe('propiedades de la puerta de aprobaciones', () => {
  it('el generador toca de verdad herramientas fuera de la lista libre (control)', () => {
    const r = mulberry32(SEMILLA);
    for (let i = 0; i < 50; i++) {
      expect(THREAD_ALLOW_TOOLS.includes(arriesgadas(r).tool)).toBe(false);
    }
  });

  it('A: sin permisos reutilizables, allow ⇔ se preguntó en esa llamada y se dijo que sí', async () => {
    const r = mulberry32(SEMILLA);
    let casos = 0;
    let allows = 0;
    for (let i = 0; i < 150; i++) {
      const { gate, log } = montaGate(() => elige<Respuesta>(r, ['deny', 'once', 'throw']));
      const n = 1 + Math.floor(r() * 5);
      for (let k = 0; k < n; k++) {
        const call = arriesgadas(r);
        const antes = log.length;
        const v = await gate.check(MAIN, { ...call, actor: 'asistenta' });
        const preguntas = log.length - antes;
        casos++;
        const dijoSi = preguntas > 0 && log[log.length - 1]?.respuesta === 'once';
        expect(
          v.verdict === 'allow',
          `${JSON.stringify(call)} -> ${v.verdict} (${v.reason}), preguntas=${preguntas}`,
        ).toBe(dijoSi);
        if (v.verdict === 'allow') allows++;
      }
    }
    expect(casos).toBeGreaterThan(300);
    expect(allows).toBeGreaterThan(20); // el test no pasa por vacío: sí hubo aprobaciones
    expect(allows).toBeLessThan(casos);
  });

  it('B: tras «Siempre»/«Sesión», dinero y shell arriesgado vuelven a preguntar siempre', async () => {
    const r = mulberry32(SEMILLA ^ 0xb);
    let llamadas = 0;
    for (let i = 0; i < 100; i++) {
      const { gate, log } = montaGate(() =>
        elige<Respuesta>(r, ['always', 'session', 'once', 'deny']),
      );
      const n = 2 + Math.floor(r() * 5);
      for (let k = 0; k < n; k++) {
        const call = nuncaReutilizables(r);
        const antes = log.length;
        await gate.check(MAIN, { ...call, actor: 'asistenta' });
        llamadas++;
        expect(log.length - antes, `sin pregunta: ${JSON.stringify(call)} (llamada ${k})`).toBe(1);
      }
    }
    expect(llamadas).toBeGreaterThan(200);
  });

  it('C: ratón/teclado solo se libera sin preguntar dentro de la ventana de una aprobación previa de esa misma sesión', async () => {
    const r = mulberry32(SEMILLA ^ 0xc);
    let libres = 0;
    let primeras = 0;
    for (let i = 0; i < 100; i++) {
      const { gate, log } = montaGate(() => elige<Respuesta>(r, ['deny', 'once', 'throw']));
      let aprobadaAntes = false;
      const n = 2 + Math.floor(r() * 5);
      for (let k = 0; k < n; k++) {
        const call: Llamada =
          r() < 0.5
            ? { tool: 'computer', args: { action: 'click', x: Math.floor(r() * 900), y: 7 } }
            : { tool: 'computer', args: { action: 'type', text: `t${Math.floor(r() * 99)}` } };
        const antes = log.length;
        const v = await gate.check(MAIN, { ...call, actor: 'asistenta' });
        const pregunto = log.length - antes > 0;
        if (v.verdict === 'allow' && !pregunto) {
          libres++;
          expect(aprobadaAntes, `liberada sin aprobación previa: ${JSON.stringify(call)}`).toBe(
            true,
          );
        }
        if (v.verdict === 'allow' && pregunto) {
          expect(log[log.length - 1]?.respuesta).toBe('once');
          aprobadaAntes = true;
        }
        if (k === 0) {
          primeras++;
          expect(
            pregunto || v.verdict === 'deny',
            'la primera llamada de ratón no pasa sin pregunta',
          ).toBe(true);
        }
      }
    }
    expect(primeras).toBe(100);
    expect(libres).toBeGreaterThan(5);
  });
});
