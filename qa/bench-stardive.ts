/**
 * node --import tsx qa/bench-stardive.ts (Node 24+, Python 3.10+).
 * Solo mide el contrato local: NO toca teléfonos ni usa el puente configurado.
 * Sin Gate, espera humana, cuenta atrás real, voz, modelo ni red externa.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PuenteMovil } from '../src/movil/puente.js';
import { GuardiaRunMovil, TTL_CLAVE_FINAL_MS } from '../src/movil/run-guard.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

const calentamiento = 20;
const muestras = 120;
const leer = { plataforma: 'iphone', action: 'leer' } as const;
const tocar = {
  plataforma: 'iphone',
  action: 'tocar',
  x: 100,
  y: 200,
  etiqueta: 'Aceptar',
  finalidad: 'confirmar',
  look: true,
} as const;

function resumen(ms: number[]) {
  const orden = ms.slice().sort((a, b) => a - b);
  const percentil = (q: number) => {
    const valor = orden[Math.ceil(q * ms.length) - 1];
    assert(valor !== undefined && Number.isFinite(valor));
    return Number(valor.toFixed(3));
  };
  return { n: ms.length, p50: percentil(0.5), p95: percentil(0.95) };
}

const rpc: number[] = [];
const ciclos: number[] = [];
let gestos = 0;
let perderRespuesta = false;

// Puerto aleatorio, URL del hijo, token efímero y sin redirecciones. Ni siquiera
// si el entorno apunta a un dispositivo se le pasa esa configuración al hijo.
async function conPuenteMock(probar: (cliente: PuenteMovil) => Promise<void>) {
  const token = randomUUID();
  const archivo = fileURLToPath(new URL('../deploy/stardive/windows/puente.py', import.meta.url));
  const proc = spawn(
    process.platform === 'win32' ? 'python' : 'python3',
    [
      '-I',
      '-B',
      '-X',
      'utf8',
      archivo,
      '--mock',
      '--host',
      '127.0.0.1',
      '--puerto',
      '0',
      '--adb',
      'mock',
    ],
    {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        PA_MOVIL_PUENTE_TOKEN: token,
      },
    },
  );
  const lineas = createInterface({ input: proc.stdout });
  try {
    await once(proc, 'spawn');
    const [linea] = await once(lineas, 'line', { signal: AbortSignal.timeout(10000) });
    const url = String(linea).match(/^Puente Stardive en (http:\/\/127\.0\.0\.1:\d+) /)?.[1];
    assert(url, 'El puente simulado no publicó una URL de loopback');
    const cliente = new PuenteMovil(url, token, async (input, init) => {
      assert.equal(input, `${url}/rpc`);
      const accion = JSON.parse(init?.body ?? '{}').accion;
      const comienzo = performance.now();
      const r = await fetch(input, { ...init, redirect: 'error' });
      const cuerpo = await r.text();
      rpc.push(performance.now() - comienzo);
      if (accion === 'tocar' && r.ok && JSON.parse(cuerpo).ok === true) {
        gestos++;
        if (perderRespuesta) {
          perderRespuesta = false;
          throw new Error('Prueba: se pierde la respuesta tras el gesto simulado');
        }
      }
      return { ok: r.ok, status: r.status, text: async () => cuerpo };
    });
    await probar(cliente);
  } finally {
    lineas.close();
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
      const salida = once(proc, 'exit', { signal: AbortSignal.timeout(5000) });
      proc.kill();
      await salida;
    }
  }
}

function herramienta(cliente: PuenteMovil, guardia: GuardiaRunMovil) {
  return createMovilControlTool(() => cliente, { guardia, cuentaAtrasMs: 0 });
}

async function medir(cliente: PuenteMovil) {
  const tool = herramienta(cliente, new GuardiaRunMovil());
  for (let i = -calentamiento; i < muestras; i++) {
    if (i === 0) rpc.length = 0;
    const run_id = `prueba-${i}`;
    const inicio = performance.now();
    const lectura = await tool.execute('leer', leer);
    const { vista } = lectura.details as { vista: string };
    assert.match(vista, /^[a-f0-9]{20}$/);
    const gesto = await tool.execute('gesto', { ...tocar, objetivo: run_id, run_id, vista });
    assert.partialDeepStrictEqual(gesto.details, { entrega: 'hecho', estado_run: 'needs', vista });
    // Declaración sintética: el mock es estático; no mide comprensión visual.
    const ver = await tool.execute('ver', { ...leer, verificacion: 'cambio', run_id });
    assert.partialDeepStrictEqual(ver.details, { verificado: run_id });
    if (i >= 0) ciclos.push(performance.now() - inicio);
  }
  assert.equal(ciclos.length, muestras);
  assert.equal(rpc.length, muestras * 5);
  assert.equal(gestos, calentamiento + muestras);
}

async function comprobarPerdida() {
  let ahora = 0;
  const guardia = new GuardiaRunMovil({ ahora: () => ahora });
  const gesto = { ...tocar, objetivo: 'prueba de respuesta perdida' };
  gestos = 0;
  perderRespuesta = true;
  await conPuenteMock(async (cliente) => {
    const tool = herramienta(cliente, guardia);
    const r = await tool.execute('perdida', { ...gesto, run_id: 'primero' });
    assert.partialDeepStrictEqual(r.details, { entrega: 'desconocido', estado_run: 'needs' });
    assert.equal(gestos, 1);
  });
  await conPuenteMock(async (cliente) => {
    const tool = herramienta(cliente, guardia);
    ahora = TTL_CLAVE_FINAL_MS - 1;
    const duplicada = await tool.execute('duplicada', { ...gesto, run_id: 'segundo' });
    assert.partialDeepStrictEqual(duplicada.details, { duplicada: true, entrega: 'no-enviado' });
    const trasReiniciarPuente = gestos;
    assert.equal(trasReiniciarPuente, 1);
    // Observaciones de límites, no exigir que vuelva a tocar: si en el futuro
    // la protección se hace persistente, este resultado puede pasar a cero.
    async function observar(otra: ReturnType<typeof herramienta>, id: string) {
      const antes = gestos;
      const r = await otra.execute(id, { ...gesto, run_id: id });
      const extra = gestos - antes;
      // Un fallo del transporte no equivale a una duplicación bloqueada.
      if (extra === 0) {
        assert.partialDeepStrictEqual(r.details, { duplicada: true, entrega: 'no-enviado' });
      } else {
        assert.equal(extra, 1);
        assert.partialDeepStrictEqual(r.details, { entrega: 'hecho', estado_run: 'needs' });
      }
      return extra;
    }
    const nueva = herramienta(cliente, new GuardiaRunMovil());
    const conGuardiaNueva = await observar(nueva, 'tercero');
    ahora++;
    const trasVencer = await observar(tool, 'cuarto');
    console.log(
      JSON.stringify({
        prueba:
          'pérdida tras un gesto simulado; nuevos intentos explícitos, no reintentos automáticos',
        ttl_ms: TTL_CLAVE_FINAL_MS,
        gestos_extra: {
          puente_reiniciado_antes_ttl: trasReiniciarPuente - 1,
          guardia_nueva: conGuardiaNueva,
          guardia_original_al_vencer_ttl: trasVencer,
        },
      }),
    );
  });
}

await conPuenteMock(medir);
console.log(
  JSON.stringify({
    entorno: `Node ${process.version}, Python --mock en 127.0.0.1; sin humano ni teléfono`,
    calentamiento,
    rpc_ms: resumen(rpc),
    ciclo_5_rpc_ms: resumen(ciclos),
  }),
);
await comprobarPerdida();
