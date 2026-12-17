import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import { arrancaAvisosCompromisos, enviarAvisosCompromisos } from '../src/seguimiento/avisos.js';
import { CompromisoStore } from '../src/seguimiento/compromisos.js';
import { createCompromisosTool } from '../src/tools/compromisos.js';

const START = Date.UTC(2026, 11, 17, 11);
const MIN = 60_000;
const HOUR = 60 * MIN;
const SCOPE = 'telegram:ficticio:7#main';
const ENV = { PA_COMPROMISOS_AVISOS: '1' };
const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const close of cleanup.splice(0)) close();
});

function entorno() {
  const dir = mkdtempSync(join(tmpdir(), 'compromiso-acuse-'));
  const file = join(dir, 'fixture.db');
  let db = new DatabaseSync(file);
  let now = START;
  const time = () => (vi.isFakeTimers() ? Date.now() : now);
  let store = new CompromisoStore({ db });
  const nuevoArbitro = () =>
    new ArbitroAvisos({
      db,
      now: time,
      quiet: () => ({ startHour: 0, endHour: 0 }),
      pace: () => 'normal',
      timeZone: () => 'Europe/Madrid',
    });
  let arbitro = nuevoArbitro();
  cleanup.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    add(titulo: string) {
      return store.apuntar({
        scope: SCOPE,
        tipo: 'entrega',
        titulo,
        venceAt: new Date(START - HOUR).toISOString(),
      }).compromiso;
    },
    restart() {
      db.close();
      db = new DatabaseSync(file);
      store = new CompromisoStore({ db });
      arbitro = nuevoArbitro();
    },
    at(ms: number) {
      now = START + ms;
    },
    run(send: (text: string) => Promise<boolean | null>) {
      return enviarAvisosCompromisos({
        store,
        scope: SCOPE,
        now: new Date(time()),
        env: ENV,
        arbitro,
        send,
      });
    },
    get store() {
      return store;
    },
    get arbitro() {
      return arbitro;
    },
    get db() {
      return db;
    },
  };
}

function barrier() {
  let release: () => void = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  return { wait, release };
}

describe('compromisos: el acuse no se inventa ni se repite a ciegas', () => {
  it('un fallo definitivo no consume el aviso ni el presupuesto; luego se puede confirmar', async () => {
    const h = entorno();
    const A = h.add('Entrega A');
    const send = vi
      .fn<(text: string) => Promise<boolean | null>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    expect(await h.run(send)).toEqual({ enviados: 0, motivo: 'envio-fallido' });
    expect(h.store.read(A.id)?.avisos).toBe(0);
    expect(h.arbitro.resumen24h().usados).toBe(0);
    expect(await h.run(send)).toEqual({ enviados: 1, motivo: 'enviado' });
    expect(h.store.read(A.id)?.avisos).toBe(1);
    expect(h.arbitro.resumen24h().usados).toBe(1);
  });

  it('la siguiente escalada confirmada sigue siendo válida aunque la lista tenga los mismos IDs', async () => {
    const h = entorno();
    const A = h.add('Entrega A');
    const send = vi.fn(async () => true);
    expect(await h.run(send)).toEqual({ enviados: 1, motivo: 'enviado' });
    h.at(24 * HOUR + 1);
    expect(await h.run(send)).toEqual({ enviados: 1, motivo: 'enviado' });
    expect(h.store.read(A.id)?.avisos).toBe(2);
  });

  it('retorno ambiguo: conserva la duda tras reiniciar y no reenvía en la siguiente pasada', async () => {
    const h = entorno();
    const A = h.add('Entrega A');
    const send = vi.fn(async () => null);
    expect(await h.run(send)).toEqual({ enviados: 0, motivo: 'envio-incierto' });
    expect(h.store.read(A.id)?.avisos).toBe(0);
    h.restart();
    h.at(30 * MIN);
    expect(await h.run(send)).toEqual({ enviados: 0, motivo: 'nada-debido' });
    expect(send).toHaveBeenCalledOnce();
    expect(h.arbitro.resumen24h().usados).toBe(1);
    const tool = createCompromisosTool({ db: h.db, scopeOf: () => SCOPE });
    const antes = h.store.read(A.id);
    const vista = await tool.execute('consulta-falsa', { action: 'avisos' });
    expect(JSON.stringify(vista.content)).toContain('sin confirmación');
    const ajeno = createCompromisosTool({ db: h.db, scopeOf: () => 'telegram:ficticio:8#main' });
    const vistaAjena = await ajeno.execute('consulta-de-otro-chat', { action: 'avisos' });
    expect(JSON.stringify(vistaAjena.content)).not.toContain('Entrega A');
    expect(send).toHaveBeenCalledOnce();
    expect(h.store.read(A.id)).toEqual(antes);
    expect(h.store.avisosDebidos(SCOPE, new Date(START + 30 * MIN))).toEqual([]);
  });

  it('un compromiso nuevo no se pierde ni arrastra otra vez al que quedó incierto', async () => {
    const h = entorno();
    const A = h.add('Entrega A');
    const send = vi
      .fn<(text: string) => Promise<boolean | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(true);
    await h.run(send);
    h.at(31 * MIN);
    const B = h.add('Entrega B');
    expect(await h.run(send)).toEqual({ enviados: 1, motivo: 'enviado' });
    expect(send.mock.calls[1]?.[0]).toContain('Entrega B');
    expect(send.mock.calls[1]?.[0]).not.toContain('Entrega A');
    expect(h.store.read(A.id)?.avisos).toBe(0);
    expect(h.store.read(B.id)?.avisos).toBe(1);
  });

  it('dos pasadas solapadas no reenvían la parte del digest en curso', async () => {
    const h = entorno();
    const A = h.add('Entrega A');
    const entered = barrier();
    const answer = barrier();
    const first = h.run(async () => {
      entered.release();
      await answer.wait;
      return true;
    });
    try {
      await entered.wait;
      h.at(11 * MIN);
      const B = h.add('Entrega B');
      const second = vi.fn(async (_text: string) => true);
      expect(await h.run(second)).toEqual({ enviados: 1, motivo: 'enviado' });
      expect(second.mock.calls[0]?.[0]).toContain('Entrega B');
      expect(second.mock.calls[0]?.[0]).not.toContain('Entrega A');
      expect(h.store.read(B.id)?.avisos).toBe(1);
    } finally {
      answer.release();
      await first;
    }
    expect(h.store.read(A.id)?.avisos).toBe(1);
  });

  it('si el proceso desaparece tras iniciar el envío, SQLite conserva la cautela', async () => {
    const h = entorno();
    const A = h.add('Entrega A');
    const entered = barrier();
    // Simula un proceso desaparecido: no llega callback y se cierra/reabre SQLite.
    void h.run(async () => {
      entered.release();
      return new Promise<boolean>(() => {});
    });
    await entered.wait;
    h.restart();
    h.at(30 * MIN);
    const replay = vi.fn(async () => true);
    expect(await h.run(replay)).toEqual({ enviados: 0, motivo: 'nada-debido' });
    expect(replay).not.toHaveBeenCalled();
    expect(h.store.read(A.id)?.avisos).toBe(0);
  });

  it('un primer fragmento confirmado y un segundo rechazado no reenvían el digest', async () => {
    vi.useFakeTimers({ now: START });
    vi.stubEnv('PA_COMPROMISOS_AVISOS', '1');
    const h = entorno();
    const A = h.add('Entrega A');
    const telegram = {
      account: 'ficticio',
      send: vi.fn(async (_out: unknown, onSent?: (id: string) => void) => {
        onSent?.('50');
        throw Object.assign(new Error('fallo DNS en segundo fragmento simulado'), {
          code: 'ENOTFOUND',
        });
      }),
    };
    const timer = arrancaAvisosCompromisos({
      store: h.store,
      arbitro: h.arbitro,
      targetOf: () => ({ chatKey: 'telegram:ficticio:7', chatId: '7' }),
      telegram,
      messageThread: new Map(),
      onError: vi.fn(),
    });
    try {
      await vi.advanceTimersByTimeAsync(30 * MIN);
      expect(telegram.send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30 * MIN);
      expect(telegram.send).toHaveBeenCalledTimes(1);
      expect(h.store.read(A.id)?.avisos).toBe(0);
    } finally {
      clearInterval(timer);
    }
  });
  it('tras una duda, deja pasar un crítico global y la siguiente escalada prevista', async () => {
    const h = entorno();
    const A = h.add('Entrega A');
    await h.run(async () => null);
    const critico = h.arbitro.intentar({
      carril: 'plazo',
      prioridad: 'critica',
      clave: 'pago ficticio',
    });
    expect(critico.permitido).toBe(true);
    if (critico.permitido) critico.reserva.confirmar();

    const send = vi.fn(async (_text: string) => true);
    h.at(24 * HOUR - 1);
    expect(await h.run(send)).toEqual({ enviados: 0, motivo: 'nada-debido' });
    h.at(24 * HOUR);
    expect(await h.run(send)).toEqual({ enviados: 1, motivo: 'enviado' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(h.store.read(A.id)?.avisos).toBe(1);
  });

  it('cuatro acuses perdidos también respetan el tope, sin fingir cuatro entregas', async () => {
    const h = entorno();
    const A = h.add('Entrega A');
    const send = vi.fn(async () => null);
    for (const hours of [0, 25, 99, 269]) {
      h.at(hours * HOUR);
      expect(await h.run(send)).toEqual({ enviados: 0, motivo: 'envio-incierto' });
    }
    h.at(600 * HOUR);
    expect(await h.run(send)).toEqual({ enviados: 0, motivo: 'nada-debido' });
    expect(send).toHaveBeenCalledTimes(4);
    expect(h.store.read(A.id)?.avisos).toBe(0);
    expect(h.store.avisosEnDuda(SCOPE).map((c) => c.id)).toEqual([A.id]);
  });

  it('abrir una base legacy conserva el historial y añade solo la tabla de cautela', () => {
    const dir = mkdtempSync(join(tmpdir(), 'compromiso-legacy-'));
    const file = join(dir, 'legacy.db');
    const legacy = new DatabaseSync(file);
    legacy.exec(`CREATE TABLE compromisos (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, clave TEXT NOT NULL,
      tipo TEXT NOT NULL, titulo TEXT NOT NULL, detalle TEXT, vence_at TEXT,
      estado TEXT NOT NULL, cierre TEXT, avisos INTEGER NOT NULL,
      ultimo_aviso_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(scope, clave)
    );`);
    const ayer = new Date(START - 25 * HOUR).toISOString();
    legacy
      .prepare(
        "INSERT INTO compromisos VALUES (?, ?, ?, 'entrega', ?, NULL, ?, 'abierto', NULL, 1, ?, ?, ?)",
      )
      .run('legacy-1', SCOPE, 'k', 'Ya existente', ayer, ayer, ayer, ayer);
    legacy.close();

    const db = new DatabaseSync(file);
    try {
      const store = new CompromisoStore({ db });
      expect(store.read('legacy-1')).toMatchObject({
        titulo: 'Ya existente',
        avisos: 1,
        ultimoAvisoAt: ayer,
      });
      expect(store.avisosEnDuda(SCOPE)).toEqual([]);
      expect(store.propuestasAviso(SCOPE, new Date(START))).toMatchObject([
        { compromiso: { id: 'legacy-1' }, nivel: 1 },
      ]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('un id confirmado cuenta aunque el índice local del hilo no se pueda guardar', async () => {
    vi.useFakeTimers({ now: START });
    vi.stubEnv('PA_COMPROMISOS_AVISOS', '1');
    const h = entorno();
    const A = h.add('Entrega A');
    const onError = vi.fn();
    const telegram = { account: 'ficticio', send: vi.fn(async () => '51') };
    const timer = arrancaAvisosCompromisos({
      store: h.store,
      arbitro: h.arbitro,
      targetOf: () => ({ chatKey: 'telegram:ficticio:7', chatId: '7' }),
      telegram,
      messageThread: {
        set: () => {
          throw new Error('índice no disponible');
        },
      },
      onError,
    });
    try {
      await vi.advanceTimersByTimeAsync(30 * MIN);
      expect(onError).toHaveBeenCalledOnce();
      expect(h.store.read(A.id)?.avisos).toBe(1);
      expect(h.store.avisosEnDuda(SCOPE)).toEqual([]);
    } finally {
      clearInterval(timer);
    }
  });
});
