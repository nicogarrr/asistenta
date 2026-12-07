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
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalChoice } from '../src/channels/telegram.js';
import { approvalsDbPath, createDaemonGate } from '../src/cli.js';
import { THREAD_ALLOW_TOOLS } from '../src/core/toolset.js';
import { ofreceAlcance } from '../src/daemon/gate.js';
import { DENIED_AGAIN_REASON } from '../src/permissions.js';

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
  const log: { respuesta: Respuesta; conAlcance?: boolean }[] = [];
  const gate = createDaemonGate({
    threadKey: MAIN,
    dbPath: approvalsDbPath(dir),
    ask: async (_k, _t, _r, _q, extra): Promise<ApprovalChoice> => {
      const respuesta = respuestas();
      log.push({ respuesta, conAlcance: extra?.conAlcance });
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
      const negadas = new Set<string>();
      const n = 2 + Math.floor(r() * 5);
      for (let k = 0; k < n; k++) {
        const call = nuncaReutilizables(r);
        const clave = JSON.stringify(call);
        const antes = log.length;
        const v = await gate.check(MAIN, { ...call, actor: 'asistenta' });
        llamadas++;
        if (negadas.has(clave)) {
          // Lo que el dueño ya negó en este mensaje no se le vuelve a preguntar: se deniega
          // sin pregunta (falla cerrado). Nunca puede salir un allow sin preguntar.
          expect(v.verdict, `repetida y negada salió: ${clave}`).toBe('deny');
          expect(log.length - antes).toBeLessThanOrEqual(1);
        } else {
          expect(log.length - antes, `sin pregunta: ${clave} (llamada ${k})`).toBe(1);
        }
        if (v.verdict === 'deny') negadas.add(clave);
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

  const shellSeguro = (r: () => number): Llamada => ({
    tool: 'shell',
    args: {
      command: elige(r, ['mkdir nuevo', 'touch a.txt', 'npm run build', 'git commit -m listo']),
    },
  });
  const shellRiesgoso = (r: () => number): Llamada => ({
    tool: 'shell',
    args: { command: `rm -rf ./y${Math.floor(r() * 1000)}` },
  });

  it('D: un shell arriesgado no ofrece «Siempre»/«Por ahora»; el seguro y el resto sí', async () => {
    const r = mulberry32(SEMILLA ^ 0xd);
    for (let i = 0; i < 60; i++) {
      const riesgo = shellRiesgoso(r);
      const seguro = shellSeguro(r);
      expect(ofreceAlcance(riesgo), JSON.stringify(riesgo)).toBe(false);
      expect(ofreceAlcance(seguro), JSON.stringify(seguro)).toBe(true);
      // una puerta nueva por llamada: la ventana de 90 s de una aprobación previa no tapa la pregunta
      const a = montaGate(() => 'once');
      await a.gate.check(MAIN, { ...riesgo, actor: 'asistenta' });
      expect(a.log.at(-1)?.conAlcance, 'la pregunta del arriesgado ofreció alcance').toBe(false);
      const b = montaGate(() => 'once');
      await b.gate.check(MAIN, { ...seguro, actor: 'asistenta' });
      expect(b.log.at(-1)?.conAlcance, 'la del seguro no ofreció alcance').toBe(true);
    }
  });

  it('E: el «Siempre» de un shell arriesgado no guarda clave alguna (ni la del shell seguro); el del seguro no cubre al arriesgado', async () => {
    const r = mulberry32(SEMILLA ^ 0xe);
    let cubiertos = 0;
    for (let i = 0; i < 40; i++) {
      // Dos puertas sobre la MISMA base de «Siempre» (como dos arranques del daemon): así la
      // ventana de 90 s de la primera no cubre nada en la segunda y solo cuenta lo guardado.
      const monta = (d: string, res: () => Respuesta) => {
        mkdirSync(d, { recursive: true });
        const log: Respuesta[] = [];
        const gate = createDaemonGate({
          threadKey: MAIN,
          dbPath: approvalsDbPath(d),
          ask: async (): Promise<ApprovalChoice> => {
            const x = res();
            log.push(x);
            return { approved: true, scope: x as 'always' };
          },
        });
        return { gate, log };
      };
      const d1 = join(dir, `r${i}`);
      const arriesgado1 = monta(d1, () => 'always');
      await arriesgado1.gate.check(MAIN, { ...shellRiesgoso(r), actor: 'asistenta' });
      const segunda = monta(d1, () => 'once');
      await segunda.gate.check(MAIN, { ...shellSeguro(r), actor: 'asistenta' });
      expect(segunda.log, 'el «Siempre» del arriesgado cubrió un shell seguro').toHaveLength(1);

      const d2 = join(dir, `s${i}`);
      const seguro1 = monta(d2, () => 'always');
      await seguro1.gate.check(MAIN, { ...shellSeguro(r), actor: 'asistenta' });
      const otra = monta(d2, () => 'once');
      await otra.gate.check(MAIN, { ...shellSeguro(r), actor: 'asistenta' });
      if (otra.log.length === 0) cubiertos++;
      const ries = monta(d2, () => 'once');
      await ries.gate.check(MAIN, { ...shellRiesgoso(r), actor: 'asistenta' });
      expect(ries.log, 'el «Siempre» del seguro cubrió un arriesgado').toHaveLength(1);
    }
    expect(cubiertos, 'control: el «Siempre» del shell seguro cubre otros seguros').toBeGreaterThan(
      30,
    );
  });

  it('F: una acción demasiado larga para mostrarla entera se deniega SIN preguntar', async () => {
    const r = mulberry32(SEMILLA ^ 0xf);
    for (let i = 0; i < 40; i++) {
      const larga = 3600 + Math.floor(r() * 3000);
      const call: Llamada = { tool: 'herramienta_nueva', args: { task: 'x'.repeat(larga) } };
      const { gate, log } = montaGate(() => 'once');
      const v = await gate.check(MAIN, { ...call, actor: 'asistenta' });
      expect(v.verdict, `larga=${larga}`).toBe('deny');
      expect(log, 'se preguntó por algo que no cabe entero').toHaveLength(0);
      // control: la misma herramienta con un texto corto sí pregunta y se aprueba
      const corta = montaGate(() => 'once');
      const w = await corta.gate.check(MAIN, {
        tool: 'herramienta_nueva',
        args: { task: 'x'.repeat(50) },
        actor: 'asistenta',
      });
      expect(corta.log).toHaveLength(1);
      expect(w.verdict).toBe('allow');
    }
  });

  it('G: tras leer contenido externo, ni un «Siempre» ni lo ya aprobado cubre guardar una habilidad', async () => {
    const r = mulberry32(SEMILLA ^ 0x6);
    let sinMarca = 0;
    for (let i = 0; i < 40; i++) {
      const call: Llamada = {
        tool: 'skills',
        args: {
          action: elige(r, ['save', 'improve']),
          name: `s${Math.floor(r() * 99)}`,
          content: 'x',
        },
      };
      const { gate, log } = montaGate(() => 'always');
      await gate.check(MAIN, { ...call, actor: 'asistenta' }); // da el «Siempre»
      const n0 = log.length;
      await gate.check(MAIN, { ...call, actor: 'asistenta' });
      if (log.length === n0) sinMarca++; // control: sin marca no vuelve a preguntar
      gate.markTainted(MAIN, 'web');
      const n1 = log.length;
      await gate.check(MAIN, { ...call, actor: 'asistenta' });
      expect(log.length - n1, 'tras la marca de contenido externo no preguntó').toBe(1);
    }
    expect(sinMarca, 'control: sin marca el «Siempre» sí cubre').toBeGreaterThan(30);
  });

  it('H: dentro de la ventana de 90 s tras aprobar un clic, un teclazo con pinta de tarjeta o de clave vuelve a preguntar', async () => {
    const r = mulberry32(SEMILLA ^ 0x1);
    let libres = 0;
    for (let i = 0; i < 40; i++) {
      const { gate, log } = montaGate(() => 'once');
      await gate.check(MAIN, {
        tool: 'computer',
        args: { action: 'click', x: Math.floor(r() * 900), y: 5 },
        actor: 'asistenta',
      });
      const n0 = log.length;
      const normal = await gate.check(MAIN, {
        tool: 'computer',
        args: { action: 'type', text: `hola${Math.floor(r() * 99)}` },
        actor: 'asistenta',
      });
      if (normal.verdict === 'allow' && log.length === n0) libres++; // control: la ventana sí funciona
      for (const texto of [
        `4111 1111 1111 ${1000 + Math.floor(r() * 8999)}`,
        `4242424242424242`,
        `cat C:/Users/nico/.ssh/id_rsa`,
      ]) {
        const antes = log.length;
        await gate.check(MAIN, {
          tool: 'computer',
          args: { action: 'type', text: texto },
          actor: 'asistenta',
        });
        expect(log.length - antes, `la ventana cubrió: ${texto}`).toBe(1);
      }
    }
    expect(libres, 'control: sin pinta de dinero la ventana cubre').toBeGreaterThan(30);
  });

  it('I: lo que el dueño negó en este mensaje no se le vuelve a preguntar (deny sin pregunta); un fallo del canal no cuenta como «no»', async () => {
    const r = mulberry32(SEMILLA ^ 0x1d);
    // Pocas llamadas fijas para que se repitan de verdad.
    const POOL: Llamada[] = [
      { tool: 'shell', args: { command: 'rm -rf ./a' } },
      { tool: 'shell', args: { command: 'rm -rf ./b' } },
      { tool: 'shell', args: { command: 'npm install c' } },
      {
        tool: 'checkout',
        args: { action: 'search', url: 'https://tienda.invalid/pagar', query: 'zapatillas' },
      },
    ];
    let repetidasNegadas = 0;
    let repetidasTrasFallo = 0;
    for (let i = 0; i < 150; i++) {
      const { gate, log } = montaGate(() =>
        elige<Respuesta>(r, ['deny', 'once', 'throw', 'session', 'deny']),
      );
      const negadas = new Set<number>();
      const fallidas = new Set<number>();
      const n = 4 + Math.floor(r() * 6);
      for (let k = 0; k < n; k++) {
        const idx = Math.floor(r() * POOL.length);
        const call = POOL[idx] as Llamada;
        const antes = log.length;
        const v = await gate.check(MAIN, { ...call, actor: 'asistenta' });
        const preguntas = log.length - antes;
        if (negadas.has(idx)) {
          repetidasNegadas++;
          expect(v.verdict, `repetida y negada: ${JSON.stringify(call)}`).toBe('deny');
          expect(v.reason).toBe(DENIED_AGAIN_REASON);
          expect(preguntas, 'se volvió a preguntar algo ya negado').toBe(0);
          continue;
        }
        if (fallidas.has(idx)) repetidasTrasFallo++;
        expect(preguntas, `debía preguntar: ${JSON.stringify(call)}`).toBe(1);
        const resp = log[log.length - 1]?.respuesta;
        if (resp === 'deny') {
          negadas.add(idx);
          expect(v.verdict).toBe('deny');
        } else if (resp === 'throw') {
          fallidas.add(idx); // el canal cayó: no es un «no», se vuelve a preguntar
          expect(v.verdict).toBe('deny');
          expect(v.reason).not.toBe(DENIED_AGAIN_REASON);
        } else {
          expect(v.verdict).toBe('allow');
        }
      }
    }
    expect(repetidasNegadas, 'la rama «repetida y negada» se ejecutó').toBeGreaterThan(50);
    expect(repetidasTrasFallo, 'se probó repetir tras un fallo del canal').toBeGreaterThan(10);
  });
});
