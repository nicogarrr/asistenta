/**
 * Telemetría de recall en producción (#2459), recall semántico de documentos
 * y sesiones, y recall transversal al dueño con tope (P1-13). El embedder es
 * siempre falso aquí — el modelo local se verifica en el PC, no en CI.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DocMemory } from '../src/memory/docs.js';
import {
  CROSS_SCOPE_MAX,
  type RecallEvent,
  summarizeRecallEvents,
} from '../src/memory/recall-metrics.js';
import { isoWeekOf, localDayString, RecallTelemetry } from '../src/memory/recall-telemetry.js';
import { clearEmbedCache, type Embedder, sharedTokens } from '../src/memory/semantic.js';
import { SessionStore } from '../src/memory/sessions.js';
import { MemoryStore } from '../src/memory.js';
import { createDocsTool } from '../src/tools/docs.js';
import { createMemoryTool } from '../src/tools/memory.js';

/** Vectores elegidos a mano: `near` apunta como la consulta, `far` no. */
function fakeEmbedder(map: Record<string, number[]>): Embedder {
  return {
    embed: async (texts) =>
      texts.map((t) => {
        const v = map[t];
        if (!v) throw new Error(`texto inesperado: ${t}`);
        return v;
      }),
  };
}

function throwingEmbedder(): Embedder {
  return {
    embed: async () => {
      throw new Error('modelo sin descargar');
    },
  };
}

function textOf(result: unknown): string {
  const r = result as { content: Array<{ type: string; text?: string }> };
  return r.content.map((c) => c.text ?? '').join('\n');
}

function detailsOf(result: unknown): Record<string, unknown> {
  return (result as { details?: Record<string, unknown> }).details ?? {};
}

beforeEach(() => clearEmbedCache());

describe('summarizeRecallEvents', () => {
  it('agrega por fuente: latencia, cobertura, caídas al léxico y transversal', () => {
    const events: RecallEvent[] = [
      {
        ts: '2026-12-07T10:00:00.000Z',
        source: 'memory',
        mode: 'hybrid',
        ms: 100,
        returned: 2,
        fallback: false,
        crossScope: 0,
      },
      {
        ts: '2026-12-07T10:01:00.000Z',
        source: 'memory',
        mode: 'hybrid',
        ms: 300,
        returned: 0,
        fallback: true,
        crossScope: 0,
      },
      {
        ts: '2026-12-07T10:02:00.000Z',
        source: 'documents',
        mode: 'lexical',
        ms: 50,
        returned: 1,
        fallback: false,
        crossScope: 1,
      },
    ];
    const s = summarizeRecallEvents(events);
    expect(s.total).toBe(3);
    expect(s.from).toBe('2026-12-07T10:00:00.000Z');
    expect(s.to).toBe('2026-12-07T10:02:00.000Z');
    expect(s.bySource.memory).toMatchObject({
      n: 2,
      meanMs: 200,
      meanReturned: 1,
      shareWithAny: 0.5,
      fallbackShare: 0.5,
    });
    expect(s.bySource.documents).toMatchObject({ n: 1, meanCrossScope: 1, fallbackShare: 0 });
    expect(s.bySource.sessions).toBeUndefined();
  });

  it('sin eventos devuelve un resumen vacío, no NaN', () => {
    const s = summarizeRecallEvents([]);
    expect(s).toEqual({ from: '', to: '', total: 0, bySource: {} });
  });
});

describe('isoWeekOf', () => {
  it('el lunes 2026-12-07 es la W50 y el domingo anterior la W49', () => {
    expect(isoWeekOf(new Date(2026, 11, 7))).toBe('2026-W50');
    expect(isoWeekOf(new Date(2026, 11, 6))).toBe('2026-W49');
    expect(isoWeekOf(new Date(2026, 0, 1))).toBe('2026-W01');
  });
});

describe('sharedTokens', () => {
  it('cuenta tokens distintos de la consulta presentes en el texto', () => {
    expect(sharedTokens('el AVE a Madrid sale a las 9', 'cuando sale tren')).toBe(1);
    expect(sharedTokens('nada que ver', 'cuando sale el tren')).toBe(0);
    expect(sharedTokens('tren tren tren', 'tren')).toBe(1);
  });
});

describe('RecallTelemetry', () => {
  let dir: string;
  let telemetry: RecallTelemetry;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'recall-tel-'));
    telemetry = new RecallTelemetry(dir);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('registra eventos sin guardar la consulta ni el contenido', () => {
    telemetry.record({
      ts: '2026-12-07T12:00:00.000Z',
      source: 'memory',
      mode: 'hybrid',
      ms: 123,
      returned: 2,
      fallback: false,
      crossScope: 0,
    });
    const file = join(dir, `recall-${localDayString(new Date('2026-12-07T12:00:00.000Z'))}.jsonl`);
    expect(existsSync(file)).toBe(true);
    const raw = readFileSync(file, 'utf8');
    expect(raw).toContain('"source":"memory"');
    expect(raw).not.toContain('Gijón');
    const events = telemetry.readEvents(Date.parse('2026-12-07T00:00:00.000Z'));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'memory', mode: 'hybrid', returned: 2 });
  });

  it('el volcado semanal agrega 7 días y poda los ficheros viejos', () => {
    telemetry.record({
      ts: '2026-12-06T12:00:00.000Z',
      source: 'documents',
      mode: 'lexical',
      ms: 40,
      returned: 1,
      fallback: false,
      crossScope: 0,
    });
    // Un fichero viejo (más de 90 días) con un evento aún más viejo.
    const oldDay = '2026-01-01';
    writeFileSync(
      join(dir, `recall-${oldDay}.jsonl`),
      `${JSON.stringify({ ts: '2026-01-01T12:00:00.000Z', source: 'memory', mode: 'lexical', ms: 10, returned: 0, fallback: false, crossScope: 0 })}\n`,
    );
    const dump = telemetry.weeklyDump(new Date('2026-12-07T12:00:00Z'));
    expect(dump).not.toBeNull();
    expect(dump?.week).toBe('2026-W50');
    expect(dump?.summary.total).toBe(2);
    expect(existsSync(dump?.file as string)).toBe(true);
    const saved = JSON.parse(readFileSync(dump?.file as string, 'utf8')) as {
      week: string;
      total: number;
    };
    expect(saved).toMatchObject({ week: '2026-W50', total: 2 });
    expect(dump?.pruned).toBe(1);
    expect(existsSync(join(dir, `recall-${oldDay}.jsonl`))).toBe(false);
  });

  it('sin eventos en la semana no escribe volcado', () => {
    const empty = new RecallTelemetry(mkdtempSync(join(tmpdir(), 'recall-vacio-')));
    expect(empty.weeklyDump(new Date('2026-12-07T12:00:00Z'))).toBeNull();
  });
});

describe('recall semántico de documentos', () => {
  let dir: string;
  let mem: DocMemory;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'recall-docs-'));
    mem = new DocMemory({
      dbPath: join(dir, 'd.sqlite'),
      directory: join(dir, 'm'),
      now: () => 1_800_000_000_000,
    });
    await mem.index(
      'telegram:main:111#main',
      { fileId: 'd1', name: 'contrato.pdf', mimeType: 'text/plain' },
      Buffer.from('el contrato de alquiler del piso en Gijón'),
    );
    await mem.index(
      'telegram:main:111#main',
      { fileId: 'd2', name: 'factura.txt', mimeType: 'text/plain' },
      Buffer.from('la factura de la luz de marzo'),
    );
    await mem.index(
      'telegram:main:222#main',
      { fileId: 'd3', name: 'seguro.txt', mimeType: 'text/plain' },
      Buffer.from('el seguro del coche vence en junio'),
    );
  });
  afterAll(() => {
    mem.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('rescata una paráfrasis que el AND léxico no ve', async () => {
    const emb = fakeEmbedder({
      'vivienda arrendada en Asturias': [1, 0],
      'el contrato de alquiler del piso en Gijón': [1, 0],
      'la factura de la luz de marzo': [0, 1],
    });
    expect(mem.searchIn(['telegram:main:111#main'], 'vivienda arrendada en Asturias')).toEqual([]);
    const r = await mem.searchHybrid(
      ['telegram:main:111#main'],
      'vivienda arrendada en Asturias',
      emb,
    );
    expect(r.fallback).toBe(false);
    expect(r.hits[0]?.title).toBe('contrato.pdf');
  });

  it('si el embedder falla, contesta el léxico y marca fallback', async () => {
    const r = await mem.searchHybrid(
      ['telegram:main:111#main'],
      'contrato alquiler',
      throwingEmbedder(),
    );
    expect(r.fallback).toBe(true);
    expect(r.hits[0]?.title).toBe('contrato.pdf');
  });

  it('scopes() enumera los ámbitos con documentos', () => {
    expect(mem.scopes()).toEqual(['telegram:main:111#main', 'telegram:main:222#main']);
  });
});

describe('recall semántico de sesiones', () => {
  function sessions(): SessionStore {
    const s = new SessionStore({ db: new DatabaseSync(':memory:') });
    const a = s.begin('chat', 'Gimnasio');
    s.addTurn(a, 'user', 'hago sentadillas y press de banca');
    s.end(a, 'Rutina de pesas');
    const b = s.begin('chat', 'Compra');
    s.addTurn(b, 'user', 'comprar leche y pan');
    s.end(b, 'Lista del supermercado');
    return s;
  }

  it('rescata una paráfrasis sobre lo hablado', async () => {
    const s = sessions();
    expect(s.search('entrenamiento con barras', 'chat')).toEqual([]);
    const emb = fakeEmbedder({
      'entrenamiento con barras': [1, 0],
      'Gimnasio Rutina de pesas Rutina de pesas': [1, 0],
      'Compra Lista del supermercado Lista del supermercado': [0, 1],
    });
    const r = await s.searchHybrid('entrenamiento con barras', 'chat', emb);
    expect(r.fallback).toBe(false);
    expect(r.hits[0]?.title).toBe('Gimnasio');
  });

  it('si el embedder falla, contesta el léxico y marca fallback', async () => {
    const s = sessions();
    const r = await s.searchHybrid('Gimnasio', 'chat', throwingEmbedder());
    expect(r.fallback).toBe(true);
    expect(r.hits[0]?.title).toBe('Gimnasio');
  });

  it('scopes() enumera los ámbitos con sesiones', () => {
    expect(sessions().scopes()).toEqual(['chat']);
  });
});

describe('herramienta memory: telemetría y transversal al dueño', () => {
  const OWNER_DM = 'telegram:dm:111#main';
  const GROUP = 'telegram:main:222#main';
  let dir: string;
  let store: MemoryStore;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'recall-mem-'));
    store = new MemoryStore(dir);
    store.remember(GROUP, 'el taller de Gijón abre los sábados');
    store.remember(GROUP, 'el taller cierra en agosto');
    store.remember(GROUP, 'el taller tiene cita previa');
    store.remember(GROUP, 'el taller está en la calle Uría');
    store.remember(OWNER_DM, 'mi coche es un Seat León');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('en el DM del dueño el recall llega a otros chats, con tope y marcado', async () => {
    const events: Array<Omit<RecallEvent, 'ts'>> = [];
    const tool = createMemoryTool(
      store,
      () => OWNER_DM,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        onRecall: (e) => events.push(e),
        ownerRead: () => [GROUP],
      },
    );
    const res = await tool.execute('t1', { action: 'recall', query: 'taller' });
    const text = textOf(res);
    // Desempate a más reciente: el tope corta el hecho más viejo, no uno nuevo.
    expect(text).toContain('el taller está en la calle Uría');
    expect(text).not.toContain('el taller de Gijón abre los sábados');
    expect(text).toContain(`(origen: tu `);
    expect(text).toContain(GROUP);
    expect(detailsOf(res).crossScope).toBe(CROSS_SCOPE_MAX);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: 'memory',
      mode: 'lexical',
      returned: CROSS_SCOPE_MAX,
      crossScope: CROSS_SCOPE_MAX,
    });
  });

  it('sin ownerRead, lo de otro chat no sale', async () => {
    const tool = createMemoryTool(store, () => OWNER_DM);
    const res = await tool.execute('t2', { action: 'recall', query: 'taller' });
    expect(textOf(res)).toContain('No hay nada guardado que coincida con eso.');
  });

  it('el recall sin consulta no registra telemetría', async () => {
    const events: Array<Omit<RecallEvent, 'ts'>> = [];
    const tool = createMemoryTool(
      store,
      () => OWNER_DM,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        onRecall: (e) => events.push(e),
      },
    );
    await tool.execute('t3', { action: 'recall' });
    expect(events).toEqual([]);
  });

  it('history usa el híbrido y registra el evento', async () => {
    const sessions = new SessionStore({ db: new DatabaseSync(':memory:') });
    const a = sessions.begin(OWNER_DM, 'Gimnasio');
    sessions.addTurn(a, 'user', 'hago sentadillas y press de banca');
    sessions.end(a, 'Rutina de pesas');
    const events: Array<Omit<RecallEvent, 'ts'>> = [];
    const emb = fakeEmbedder({
      'entrenamiento con barras': [1, 0],
      'Gimnasio Rutina de pesas Rutina de pesas': [1, 0],
    });
    const tool = createMemoryTool(store, () => OWNER_DM, undefined, emb, sessions, undefined, {
      onRecall: (e) => events.push(e),
    });
    const res = await tool.execute('t4', { action: 'history', query: 'entrenamiento con barras' });
    expect(textOf(res)).toContain('Gimnasio');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'sessions', mode: 'hybrid', returned: 1 });
  });
});

describe('herramienta documents: telemetría y transversal al dueño', () => {
  const SCOPE_A = 'telegram:main:111#main';
  const SCOPE_B = 'telegram:main:222#main';
  let dir: string;
  let mem: DocMemory;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'recall-doctool-'));
    mem = new DocMemory({
      dbPath: join(dir, 'd.sqlite'),
      directory: join(dir, 'm'),
      now: () => 1_800_000_000_000,
    });
    await mem.index(
      SCOPE_A,
      { fileId: 'd1', name: 'contrato.pdf', mimeType: 'text/plain' },
      Buffer.from('el contrato de alquiler del piso en Gijón'),
    );
    await mem.index(
      SCOPE_B,
      { fileId: 'd2', name: 'seguro.txt', mimeType: 'text/plain' },
      Buffer.from('el seguro del coche vence en junio'),
    );
  });
  afterAll(() => {
    mem.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('la búsqueda híbrida rescata la paráfrasis y registra el evento', async () => {
    const events: Array<Omit<RecallEvent, 'ts'>> = [];
    const emb = fakeEmbedder({
      'vivienda arrendada en Asturias': [1, 0],
      'el contrato de alquiler del piso en Gijón': [1, 0],
    });
    const tool = createDocsTool(mem, () => SCOPE_A, {
      semantic: emb,
      onRecall: (e) => events.push(e),
    });
    const res = await tool.execute('t1', {
      action: 'search',
      query: 'vivienda arrendada en Asturias',
    });
    expect(textOf(res)).toContain('contrato.pdf');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'documents', mode: 'hybrid', returned: 1 });
  });

  it('en el DM del dueño la búsqueda llega a documentos de otros chats, con tope', async () => {
    const tool = createDocsTool(mem, () => SCOPE_A, { ownerRead: () => [SCOPE_B] });
    const res = await tool.execute('t2', { action: 'search', query: 'seguro' });
    expect(textOf(res)).toContain('seguro.txt');
    expect(textOf(res)).toContain('de otro chat');
    expect(detailsOf(res).crossScope).toBe(1);
  });
});
