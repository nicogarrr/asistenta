/**
 * Casos sintéticos no usados en las baterías de diciembre. Misma expectativa en
 * los dos formatos de disco: no se cuentan dos veces como intenciones distintas.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMemoryContext } from '../src/memory/context.js';
import { LEARNED_TAG, learnedRules } from '../src/memory/learned-rules.js';
import { clearEmbedCache, type Embedder } from '../src/memory/semantic.js';
import { ownerReadScopes } from '../src/memory/superficies.js';
import { MemoryStore } from '../src/memory.js';
import { createMemoryTool } from '../src/tools/memory.js';

const DM = 'telegram:prueba:71#main';
const THREAD = 'telegram:prueba:71#viaje';
const PANEL = 'telegram:dm:71#main';
const GROUP = 'telegram:group:-715#main';
const OTHER = 'telegram:prueba:712#main';
const TODAY = '2032-03-01';
const EXPIRED = '2032-02-29';

let dir: string;
let memory: MemoryStore;

function client(scope = DM, owner: number | null = 71, embedder?: Embedder) {
  const tool = createMemoryTool(memory, () => scope, undefined, embedder, undefined, undefined, {
    ownerRead: () => ownerReadScopes(scope, memory.scopes(), owner),
    ownerId: () => owner,
  });
  return async (args: Parameters<typeof tool.execute>[1]) => {
    const response = await tool.execute('test', args);
    return response.content.map((c) => ('text' in c ? c.text : '')).join('\n');
  };
}

describe.each([false, true])('vigencia y procedencia (porTema=%s)', (porTema) => {
  beforeEach(() => {
    clearEmbedCache();
    vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2032-03-01T22:59:59Z'));
    dir = mkdtempSync(join(tmpdir(), 'pa-mem-vig-'));
    memory = new MemoryStore(dir, { porTema });
  });

  afterEach(() => {
    clearEmbedCache();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it.each([
    [DM, 71, ['breves', 'narrados']],
    ['local', 71, ['narrados', 'breves']],
    [GROUP, 71, ['bilingües']],
    [OTHER, 71, ['mensuales']],
    [DM, null, ['breves']],
  ] as const)('respeta las preferencias de %s con dueño %s', async (scope, owner, expected) => {
    for (const [where, pref] of [
      [DM, 'breves'],
      ['local', 'narrados'],
      [GROUP, 'bilingües'],
      [OTHER, 'mensuales'],
    ] as const) {
      memory.remember(where, `Prefiero informes ${pref}`);
    }
    const result = await client(scope, owner)({ action: 'recall', query: 'informes' });
    expect(result.match(/breves|narrados|bilingües|mensuales/g)).toEqual(expected);
  });

  it.each([
    ['¿Qué portátil?', 'turquesa'],
    ['¿Qué calendario?', 'aulas'],
    ['¿Qué televisor?', 'ámbar'],
    ['¿Qué móvil?', 'violeta'],
    ['¿Cuál es mi número de dorsal?', null],
    ['¿Qué tarifa de estacionamiento tengo?', null],
    ['¿Qué gafas prefiero?', null],
    ['¿En qué aula guardo la trompeta?', null],
  ] as const)('paráfrasis o abstención: %s', async (query, expected) => {
    memory.remember(DM, 'Prefiero el ordenador turquesa');
    memory.remember(DM, 'La agenda incluye las aulas');
    memory.remember(DM, 'La televisión del salón es de color ámbar');
    memory.remember(DM, 'El teléfono con funda violeta');
    const result = await client()({ action: 'recall', query });
    if (expected) expect(result.split('\n')[0]).toContain(expected);
    else expect(result).toContain('No hay nada guardado que coincida');
  });

  it('no atribuye al ámbito principal un dato del hilo con el mismo id', async () => {
    memory.remember(DM, 'Prisma gris', { id: 'm771' });
    memory.remember(THREAD, 'Prisma coral', { id: 'm771' });
    const text = await client(THREAD)({ action: 'recall', query: 'prisma' });
    expect(text.split('\n').find((l) => l.includes('gris'))).toContain(DM);
    expect(text.split('\n').find((l) => l.includes('coral'))).not.toContain(DM);
  });

  it('identifica la superficie real de dos preferencias con el mismo id', async () => {
    memory.remember(PANEL, 'Libreta gris', { id: 'm772' });
    memory.remember('local', 'Libreta coral', { id: 'm772' });
    const text = await client()({ action: 'recall', query: 'libreta' });
    expect(text.split('\n').find((l) => l.includes('gris'))).toContain(PANEL);
    expect(text.split('\n').find((l) => l.includes('coral'))).toContain('local');
  });

  it('respeta el último segundo local válido y la medianoche de Madrid', async () => {
    memory.remember(PANEL, 'La portada es morada', { caduca: TODAY });
    const ask = () => client()({ action: 'recall', query: 'portada' });
    expect(await ask()).toContain('morada');
    vi.setSystemTime(new Date('2032-03-01T23:00:00Z'));
    expect(await ask()).not.toContain('morada');
  });

  it('actualizar un texto no convierte lo de hoy en una preferencia permanente', async () => {
    const old = memory.remember(DM, 'Prefiero esquemas en azul', { caduca: TODAY });
    const run = client();
    await run({ action: 'update', id: old.id, text: 'Prefiero esquemas en verde' });
    const active = await run({ action: 'recall', query: 'esquemas' });
    expect(active).toContain('verde');
    expect(active).not.toContain('azul');
    vi.setSystemTime(new Date('2032-03-01T23:00:00Z'));
    expect(await run({ action: 'recall', query: 'esquemas' })).not.toMatch(/verde|azul/);
    expect(renderMemoryContext(memory.all(DM))?.active).toBe(0);
  });

  it('una fecha nueva explícita sí puede prorrogar la corrección', async () => {
    const old = memory.remember(DM, 'Usa marcos dorados', { caduca: EXPIRED });
    await client()({ action: 'update', id: old.id, text: 'Usa marcos ocres', caduca: TODAY });
    expect(memory.recall(DM, 'marcos').map((e) => e.text)).toEqual(['Usa marcos ocres']);
  });

  it('no guarda un límite imposible ni sustituye el dato bueno', async () => {
    const old = memory.remember(DM, 'Carteles salmón', { caduca: TODAY });
    const reply = await client()({
      action: 'update',
      id: old.id,
      text: 'Carteles índigo',
      caduca: '2032-02-30',
    });
    expect(reply).toContain('fecha');
    expect(memory.all(DM)).toEqual([
      expect.objectContaining({ text: old.text, supersededBy: null }),
    ]);
  });

  it('recall vacío no reintroduce preferencias caducadas', async () => {
    memory.remember(DM, 'Prefiero los subtítulos al doblaje', { caduca: EXPIRED });
    const answer = await client()({ action: 'recall', query: '  ' });
    expect(answer).not.toContain('subtítulos');
    expect(answer).toMatch(/caduca/i);
    expect(answer).not.toContain('todo está sustituido');
  });

  it('el último día también se ve al recuperar una preferencia vigente', async () => {
    memory.remember(DM, 'Pon la cabecera en negrita', { caduca: TODAY });
    expect(await client()({ action: 'recall', query: 'cabecera' })).toContain(`hasta ${TODAY}`);
  });

  it.each(['list', 'get', 'timeline', 'explicar'] as const)(
    '%s conserva el histórico sin presentarlo como vigente',
    async (action) => {
      const old = memory.remember(DM, 'Letra blanca en los subtítulos', { caduca: EXPIRED });
      const reply = await client()({ action, id: old.id });
      expect(reply).toContain('subtítulos');
      expect(reply).toContain(EXPIRED);
      expect(reply).toMatch(/caducad|caducó/i);
      expect(reply).not.toContain('Sigue vigente');
    },
  );

  it('las reglas activas tampoco reutilizan lo temporal de ayer', () => {
    memory.remember(DM, 'Evita las siglas', { tags: [LEARNED_TAG], caduca: EXPIRED });
    memory.remember(PANEL, 'Usa títulos cortos', { tags: [LEARNED_TAG], caduca: TODAY });
    expect(learnedRules(memory, [DM, PANEL]).map((e) => e.text)).toEqual(['Usa títulos cortos']);
  });

  it('no devuelve un dato corregido mientras se ordenaban los candidatos', async () => {
    const old = memory.remember(DM, 'Madera de arce para el caballete');
    const embedder: Embedder = {
      async embed(rows) {
        memory.supersede(DM, old.id, 'Madera de nogal para el caballete');
        return rows.map(() => [1, 0]);
      },
    };
    const text = await client(DM, 71, embedder)({ action: 'recall', query: 'caballete' });
    expect(memory.get(DM, old.id)?.supersededBy).toBeTruthy();
    expect(text).not.toContain('arce');
  });

  it('no envía la nota de otra superficie si pierde visibilidad durante la consulta', async () => {
    memory.remember(PANEL, 'El salvapantallas es de acuarelas');
    let allowed = true;
    const tool = createMemoryTool(
      memory,
      () => DM,
      undefined,
      {
        async embed(rows) {
          allowed = false;
          return rows.map(() => [1, 0]);
        },
      },
      undefined,
      undefined,
      { ownerRead: () => (allowed ? [PANEL] : []) },
    );
    const result = await tool.execute('test', { action: 'recall', query: 'salvapantallas' });
    expect(allowed).toBe(false);
    expect(JSON.stringify(result)).not.toContain('acuarelas');
    expect(result.details).toMatchObject({ count: 0 });
  });
});
