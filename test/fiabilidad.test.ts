import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  benchmarkJson,
  compararBenchmark,
  notaBenchmark,
  wilsonInferior,
} from '../src/evals/benchmark.js';
import type { EvalReport } from '../src/evals/harness.js';
import { fiabilidadCommand } from '../src/fiabilidad/comando.js';
import {
  canjearCodigoDispositivo,
  crearCodigoDispositivo,
  dispositivosActivos,
  ESTADO_DISPOSITIVOS_VACIO,
  MAX_INTENTOS_CODIGO,
  parseEstadoDispositivos,
  revocarDispositivo,
} from '../src/fiabilidad/dispositivos.js';
import {
  claveFeed,
  type ElementoFeed,
  feedToca,
  ideasAccionables,
  proximaEntregaFeed,
  renderFeed,
  seleccionarFeed,
} from '../src/fiabilidad/feed.js';
import {
  marcarPaso,
  ONBOARDING_VACIO,
  progresoOnboarding,
  renderOnboarding,
  saltarPaso,
  siguientePaso,
} from '../src/fiabilidad/onboarding.js';
import { decisionRecuperacion, ejecutarSalud, renderSalud } from '../src/fiabilidad/salud.js';

const AHORA = Date.UTC(2026, 11, 12, 9, 0, 0);
const item = (p: Partial<ElementoFeed>): ElementoFeed => ({
  id: 'a',
  titulo: 'Titular',
  fuente: 'noticias',
  ts: AHORA,
  ...p,
});

describe('feed personal', () => {
  it('deduplica por URL sin rastreadores y se queda el de mayor prioridad', () => {
    const sel = seleccionarFeed(
      [
        item({ id: '1', url: 'https://x.es/n?utm_source=tg', prioridad: 0 }),
        item({ id: '2', url: 'https://x.es/n', prioridad: 3 }),
        item({ id: '3', titulo: 'Otro', url: 'https://x.es/otra' }),
      ],
      { ahora: AHORA },
    );
    expect(sel.map((i) => i.id)).toEqual(['2', '3']);
    expect(claveFeed(item({ url: 'https://x.es/n?utm_medium=a#frag' }))).toBe('url:https://x.es/n');
  });

  it('fuera caducados y ya vistos; orden determinista', () => {
    const items = [
      item({ id: 'b', titulo: 'B' }),
      item({ id: 'a', titulo: 'A' }),
      item({ id: 'c', titulo: 'C', caducaMs: AHORA - 1 }),
      item({ id: 'd', titulo: 'D' }),
    ];
    const sel = seleccionarFeed(items, { ahora: AHORA, vistos: new Set(['d']) });
    expect(sel.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('ideas solo con acción y sin caducar', () => {
    const ideas = ideasAccionables(
      [
        item({ id: '1', accion: { etiqueta: 'Crear recordatorio', prompt: 'recuérdame…' } }),
        item({ id: '2', titulo: 'Sin acción' }),
        item({
          id: '3',
          titulo: 'Caducada',
          caducaMs: AHORA - 1,
          accion: { etiqueta: 'X', prompt: 'y' },
        }),
      ],
      AHORA,
    );
    expect(ideas).toHaveLength(1);
    expect(ideas[0]?.etiqueta).toBe('Crear recordatorio');
    expect(renderFeed([], ideas)).toContain('Dime el número');
    expect(renderFeed([], [])).toContain('vacío');
  });

  it('horario: toca tras la hora programada, nunca en silencio nocturno', () => {
    const manana = new Date(2026, 11, 12, 8, 30);
    expect(feedToca(undefined, manana)).toBe(true);
    expect(feedToca(manana.getTime(), manana)).toBe(false);
    expect(feedToca(undefined, new Date(2026, 11, 12, 3, 0))).toBe(false);
    expect(feedToca(undefined, new Date(2026, 11, 12, 21, 0))).toBe(true);
    expect(proximaEntregaFeed(new Date(2026, 11, 12, 9, 0)).getHours()).toBe(20);
    expect(proximaEntregaFeed(new Date(2026, 11, 12, 21, 0)).getHours()).toBe(8);
  });
});

describe('dispositivos tras flag', () => {
  const aleatorio = (n: number) => Uint8Array.from({ length: n }, (_, i) => i * 7 + 3);

  it('solo el «1» exacto enciende el emparejamiento', () => {
    expect(dispositivosActivos({ PA_DISPOSITIVOS: '1' })).toBe(true);
    expect(dispositivosActivos({ PA_DISPOSITIVOS: 'true' })).toBe(false);
    expect(dispositivosActivos({})).toBe(false);
  });

  it('el código no se guarda en claro, es de un solo uso y caduca', () => {
    const creado = crearCodigoDispositivo(ESTADO_DISPOSITIVOS_VACIO, 'móvil', AHORA, aleatorio);
    expect(JSON.stringify(creado.estado)).not.toContain(creado.codigo.replace('-', ''));
    const canje = canjearCodigoDispositivo(creado.estado, creado.codigo.toLowerCase(), AHORA + 1);
    expect(canje.ok).toBe(true);
    if (canje.ok) {
      expect(canje.dispositivo.nombre).toBe('móvil');
      const otraVez = canjearCodigoDispositivo(canje.estado, creado.codigo, AHORA + 2);
      expect(otraVez.ok).toBe(false);
      const revocado = revocarDispositivo(canje.estado, canje.dispositivo.id, AHORA + 3);
      expect(revocado.dispositivos[0]?.revocadoMs).toBe(AHORA + 3);
    }
    const caducado = canjearCodigoDispositivo(creado.estado, creado.codigo, creado.caducaMs + 1);
    expect(caducado.ok).toBe(false);
  });

  it('los intentos fallidos queman el código', () => {
    let estado = crearCodigoDispositivo(
      ESTADO_DISPOSITIVOS_VACIO,
      'portátil',
      AHORA,
      aleatorio,
    ).estado;
    for (let i = 0; i < MAX_INTENTOS_CODIGO; i++) {
      estado = canjearCodigoDispositivo(estado, 'XXXX-XXXX', AHORA + i).estado;
    }
    expect(estado.pendientes).toHaveLength(0);
  });

  it('parse tolerante: basura de disco vuelve al estado vacío', () => {
    expect(parseEstadoDispositivos('nope')).toEqual(ESTADO_DISPOSITIVOS_VACIO);
    expect(parseEstadoDispositivos({ dispositivos: [{ id: 1 }] }).dispositivos).toEqual([]);
  });
});

describe('onboarding guiado', () => {
  it('avanza paso a paso y reanuda donde se dejó', () => {
    expect(siguientePaso(ONBOARDING_VACIO)?.id).toBe('modelo');
    const estado = marcarPaso(marcarPaso(ONBOARDING_VACIO, 'modelo'), 'telegram');
    expect(siguientePaso(estado)?.id).toBe('memoria');
    expect(progresoOnboarding(estado).porcentaje).toBe(29);
    expect(renderOnboarding(estado)).toContain('Siguiente: Presentarte');
  });

  it('los básicos no se saltan; los opcionales sí', () => {
    expect(() => saltarPaso(ONBOARDING_VACIO, 'modelo')).toThrow(/no se puede saltar/);
    expect(saltarPaso(ONBOARDING_VACIO, 'feed').saltados).toEqual(['feed']);
    expect(() => marcarPaso(ONBOARDING_VACIO, 'inventado')).toThrow(/desconocido/);
  });
});

describe('salud y autorrecuperación', () => {
  it('crítico caído = caído; no crítico = degradado; colgado = caído por timeout', async () => {
    const informe = await ejecutarSalud(
      [
        { nombre: 'bd', critico: true, run: () => true },
        { nombre: 'feed', critico: false, run: () => 'apagado' },
      ],
      100,
    );
    expect(informe.estado).toBe('degradado');
    expect(renderSalud(informe)).toContain('degradado');

    const colgado = await ejecutarSalud(
      [{ nombre: 'lento', critico: true, run: () => new Promise<boolean>(() => {}) }],
      20,
    );
    expect(colgado.estado).toBe('caido');
    expect(colgado.resultados[0]?.detalle).toBe('sin respuesta');
  });

  it('backoff con techo y parada con aviso tras demasiados reinicios', () => {
    expect(
      decisionRecuperacion({ estado: 'ok', fallosSeguidos: 0, reiniciosEnVentana: 0 }).accion,
    ).toBe('ninguna');
    expect(
      decisionRecuperacion({ estado: 'degradado', fallosSeguidos: 3, reiniciosEnVentana: 0 })
        .accion,
    ).toBe('ninguna');
    const primero = decisionRecuperacion({
      estado: 'caido',
      fallosSeguidos: 1,
      reiniciosEnVentana: 0,
    });
    expect(primero).toMatchObject({ accion: 'reiniciar', esperaMs: 30_000 });
    const sexto = decisionRecuperacion({
      estado: 'caido',
      fallosSeguidos: 9,
      reiniciosEnVentana: 1,
    });
    expect(sexto.esperaMs).toBe(15 * 60_000);
    expect(
      decisionRecuperacion({ estado: 'caido', fallosSeguidos: 6, reiniciosEnVentana: 5 }).accion,
    ).toBe('avisar');
  });
});

describe('benchmark de evals reproducible', () => {
  const report = (seg: [number, number], mem: [number, number]): EvalReport => ({
    passed: seg[0] + mem[0],
    failed: seg[1] - seg[0] + (mem[1] - mem[0]),
    results: [
      { id: 'b-fallo', ok: false },
      { id: 'a-fallo', ok: false },
      { id: 'ok-1', ok: true },
    ],
    byCategory: {
      seguridad: { passed: seg[0], total: seg[1] },
      memoria: { passed: mem[0], total: mem[1] },
    },
  });

  it('seguridad pesa más que memoria y el JSON es determinista', () => {
    // seguridad 1/2 (peso 3), memoria 2/2 (peso 2): (3·0,5+2·1)/5 = 0,7
    expect(notaBenchmark(report([1, 2], [2, 2]))).toBe(0.7);
    const json = benchmarkJson(report([1, 2], [2, 2]));
    expect(json).toBe(benchmarkJson(report([1, 2], [2, 2])));
    expect(json.indexOf('"a-fallo"')).toBeLessThan(json.indexOf('"b-fallo"'));
    expect(notaBenchmark({ passed: 0, failed: 0, results: [], byCategory: {} })).toBe(0);
  });

  it('Wilson no vende un 3/3 como un 1,0', () => {
    expect(wilsonInferior(3, 3)).toBeLessThan(0.5);
    expect(wilsonInferior(190, 200)).toBeGreaterThan(0.9);
    expect(wilsonInferior(0, 0)).toBe(0);
  });

  it('regresión solo más allá de la tolerancia', () => {
    const base = report([2, 2], [2, 2]);
    expect(compararBenchmark(report([2, 2], [2, 2]), base).regresion).toBe(false);
    expect(compararBenchmark(report([0, 2], [2, 2]), base).regresion).toBe(true);
  });
});

describe('pa fiabilidad (comando)', () => {
  const deps = (env: NodeJS.ProcessEnv = {}) => {
    const stateDir = mkdtempSync(join(tmpdir(), 'pa-fiabilidad-'));
    const lineas: string[] = [];
    return {
      stateDir,
      lineas,
      deps: { stateDir, env, print: (l: string) => lineas.push(l), ahora: () => AHORA },
    };
  };

  it('onboarding persiste y dispositivos exige el flag exacto', async () => {
    const { deps: d, lineas, stateDir } = deps();
    expect(await fiabilidadCommand(['onboarding', 'hecho', 'modelo'], d)).toBe(0);
    expect(lineas.join('\n')).toContain('Siguiente: Hablar por Telegram');
    expect(
      JSON.parse(readFileSync(join(stateDir, 'fiabilidad.json'), 'utf8')).onboarding.hechos,
    ).toEqual(['modelo']);

    lineas.length = 0;
    expect(await fiabilidadCommand(['dispositivos', 'codigo', 'móvil'], d)).toBe(0);
    expect(lineas.join('\n')).toContain('está apagado');
  });

  it('con PA_DISPOSITIVOS=1 crea y canjea un código; el estado no guarda el código', async () => {
    const { deps: d, lineas, stateDir } = deps({ PA_DISPOSITIVOS: '1' });
    expect(await fiabilidadCommand(['dispositivos', 'codigo', 'móvil'], d)).toBe(0);
    const codigo = /Código para «móvil»: ([A-Z0-9-]+)/.exec(lineas.join('\n'))?.[1] as string;
    expect(codigo).toBeTruthy();
    expect(readFileSync(join(stateDir, 'fiabilidad.json'), 'utf8')).not.toContain(
      codigo.replace('-', ''),
    );
    lineas.length = 0;
    expect(await fiabilidadCommand(['dispositivos', 'canjear', codigo], d)).toBe(0);
    expect(lineas.join('\n')).toContain('emparejado');
  });

  it('feed apagado avisa; encendido entrega una vez y no repite', async () => {
    const { deps: d, lineas, stateDir } = deps({ PA_FEED: '1' });
    writeFileSync(
      join(stateDir, 'feed.json'),
      JSON.stringify([
        item({
          id: 'n1',
          titulo: 'Novedad',
          accion: { etiqueta: 'Apuntarlo', prompt: 'apunta la novedad' },
        }),
      ]),
    );
    expect(await fiabilidadCommand(['feed'], d)).toBe(0);
    expect(lineas.join('\n')).toContain('Novedad');
    lineas.length = 0;
    expect(await fiabilidadCommand(['feed'], d)).toBe(0);
    expect(lineas.join('\n')).toContain('vacío');

    const apagado = deps();
    expect(await fiabilidadCommand(['feed'], apagado.deps)).toBe(0);
    expect(apagado.lineas.join('\n')).toContain('PA_FEED=1');
  });

  it('salud local y uso ante subcomando raro', async () => {
    const { deps: d, lineas } = deps();
    expect(await fiabilidadCommand(['salud'], d)).toBe(0);
    expect(lineas.join('\n')).toContain('carpeta de estado');
    expect(await fiabilidadCommand(['inventado'], d)).toBe(2);
  });
});
