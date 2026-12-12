import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

import type { Config } from '../src/config.js';
import { olvidarRecuerdoPanel } from '../src/memoria-panel.js';
import { linkEntitiesInScopes, runConsolidation } from '../src/memory/consolidate.js';
import type { ExtractedEntity } from '../src/memory/entity-extract.js';
import {
  createLlmEntityExtractor,
  EXTRACT_BATCH,
  entityExtractFreeRoute,
  parseExtractResponse,
} from '../src/memory/entity-extract.js';
import { EntityGraphStore } from '../src/memory/entity-graph.js';
import { MemorySnapshot } from '../src/memory/snapshot.js';
import { MemoryStore } from '../src/memory.js';
import { createMemoryTool } from '../src/tools/memory.js';

const dbs: DatabaseSync[] = [];
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-egraph-'));
});
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function graph(): EntityGraphStore {
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  return new EntityGraphStore(db);
}

describe('EntityGraphStore', () => {
  it('upsert es idempotente por canónico (tildes y mayúsculas fuera) y cuenta menciones', () => {
    const g = graph();
    const a = g.upsert('persona', 'María García', 1000);
    const b = g.upsert('persona', 'maria garcia', 2000);
    const c = g.upsert('persona', 'Máría García', 3000);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(g.stats().entities).toBe(1);
    expect(g.findInText('¿qué sé de María García?')[0]?.mentions).toBe(3);
  });

  it('rechaza tipos desconocidos y nombres que no dan canónico usable', () => {
    const g = graph();
    expect(g.upsert('lugar', 'Madrid', 1)).toBeNull();
    expect(g.upsert('persona', 'al', 1)).toBeNull();
    expect(g.upsert('persona', '   ', 1)).toBeNull();
    expect(g.stats().entities).toBe(0);
  });

  it('findInText exige borde de palabra: «ana» no casa dentro de «banana»', () => {
    const g = graph();
    g.upsert('persona', 'Ana', 1);
    g.upsert('proyecto', 'CavaAI', 1);
    expect(g.findInText('me como una banana')).toEqual([]);
    expect(g.findInText('llamé a Ana por lo de CavaAI').map((e) => e.name)).toEqual([
      'Ana',
      'CavaAI',
    ]);
  });

  it('merge mueve los enlaces al ganador, sin duplicar, y borra al perdedor', () => {
    const g = graph();
    const win = g.upsert('persona', 'Nico Iglesias', 1) as number;
    const lose = g.upsert('persona', 'Nico', 1) as number;
    g.link(win, 'fact', 'chat:1:a', 10);
    g.link(lose, 'fact', 'chat:1:b', 20);
    g.link(lose, 'fact', 'chat:1:a', 30); // misma tripleta que el ganador: choca
    expect(g.merge(win, lose)).toBe(1);
    expect(g.stats().entities).toBe(1);
    const links = g.linksFor([win]);
    expect(links.map((l) => l.sourceId).sort()).toEqual(['chat:1:a', 'chat:1:b']);
    // Y «Nico» suelto ya no casa con nada: su entidad se fusionó (v1 no hace
    // matching parcial: «Nico» no es «Nico Iglesias»).
    expect(g.findInText('hola Nico')).toEqual([]);
  });
});

describe('parseExtractResponse', () => {
  it('parsea JSON limpio y con ruido alrededor; lo roto devuelve vacío', () => {
    const ok = parseExtractResponse(
      '[{"i":1,"entities":[{"kind":"persona","name":"María"}]},{"i":2,"entities":[]}]',
      2,
    );
    expect(ok[0]).toEqual([{ kind: 'persona', name: 'María' }]);
    expect(ok[1]).toEqual([]);
    const conRuido = parseExtractResponse('Claro, aquí va: [{"i":1,"entities":[]}] Fin.', 1);
    expect(conRuido).toEqual([[]]);
    expect(parseExtractResponse('no json', 2)).toEqual([[], []]);
    expect(parseExtractResponse('[{"i":1,"entities":', 2)).toEqual([[], []]);
  });

  it('defiende los límites: índice fuera de rango, tipo raro, nombre corto y tope por hecho', () => {
    const out = parseExtractResponse(
      JSON.stringify([
        { i: 99, entities: [{ kind: 'persona', name: 'Fuera De Rango' }] },
        { i: 1, entities: [{ kind: 'lugar', name: 'Madrid' }] },
        { i: 1, entities: [{ kind: 'persona', name: 'al' }] },
        {
          i: 2,
          entities: Array.from({ length: 8 }, (_, n) => ({ kind: 'persona', name: `Per${n}sona` })),
        },
      ]),
      2,
    );
    expect(out[0]).toEqual([]); // tipo raro y nombre corto fuera
    expect(out[1]).toHaveLength(5); // tope por hecho
  });
});

describe('createLlmEntityExtractor', () => {
  it('un fallo del modelo deja el lote sin entidades, nunca rompe', async () => {
    const extract = createLlmEntityExtractor(async () => {
      throw new Error('modelo caído');
    });
    expect(await extract(['María viene el lunes'])).toEqual([[]]);
  });

  it('trocea en lotes de EXTRACT_BATCH', async () => {
    let llamadas = 0;
    const extract = createLlmEntityExtractor(async () => {
      llamadas++;
      return '[]';
    });
    const facts = Array.from({ length: EXTRACT_BATCH + 1 }, (_, n) => `hecho ${n}`);
    const out = await extract(facts);
    expect(llamadas).toBe(2);
    expect(out).toHaveLength(EXTRACT_BATCH + 1);
  });
});

describe('entityExtractFreeRoute (auditoría R1: precio Y destino verificados)', () => {
  const cfg = (over: Partial<Config>): Config =>
    ({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'deepseek-v4:free',
      fallbackModel: undefined,
      ...over,
    }) as Config;

  it('la ruta gratuita de verdad pasa; endpoint o proveedor raros, no', () => {
    expect(entityExtractFreeRoute(cfg({}), 'deepseek-v4:free')).toBe(true);
    // Endpoint personalizado con modelo ':free': el texto iría a un servidor desconocido.
    expect(
      entityExtractFreeRoute(cfg({ baseUrl: 'https://mi-proxy.example/v1' }), 'deepseek-v4:free'),
    ).toBe(false);
    // Proveedor desconocido aunque el modelo acabe en :free.
    expect(
      entityExtractFreeRoute(cfg({ provider: 'fixture' as Config['provider'] }), 'fixture:free'),
    ).toBe(false);
    // Modelo de pago en el endpoint correcto tampoco.
    expect(entityExtractFreeRoute(cfg({}), 'deepseek-v4')).toBe(false);
  });

  it('un id cualificado que re-enrutaría el modelo se rechaza', () => {
    expect(entityExtractFreeRoute(cfg({}), 'openrouter/deepseek-v4:free')).toBe(false);
    expect(entityExtractFreeRoute(cfg({}), 'a:b:free')).toBe(false);
    expect(entityExtractFreeRoute(cfg({}), '')).toBe(false);
  });

  it('opencode-local exige localhost http sin credenciales, como el ojo', () => {
    const local = cfg({
      provider: 'opencode-local',
      baseUrl: 'http://127.0.0.1:4096/v1',
      model: 'qwen-free',
    });
    expect(entityExtractFreeRoute(local, 'qwen-free')).toBe(true);
    expect(
      entityExtractFreeRoute({ ...local, baseUrl: 'http://192.168.1.10:4096/v1' }, 'qwen-free'),
    ).toBe(false);
    expect(
      entityExtractFreeRoute(
        { ...local, baseUrl: 'http://user:pass@127.0.0.1:4096/v1' },
        'qwen-free',
      ),
    ).toBe(false);
  });
});

describe('linkEntitiesInScopes (hook de consolidación)', () => {
  it('un hecho con caducidad VENCIDA no pasa por el extractor (auditoría R2)', async () => {
    const store = new MemoryStore(dir);
    const now = Date.now();
    const ayer = new Date(now - 2 * 86_400_000).toISOString().slice(0, 10);
    store.remember('chat:1', 'María estuvo en Sevilla esta semana', { caduca: ayer });
    store.remember('chat:1', 'María prefiere el tren');
    const g = graph();
    const seen: string[] = [];
    await linkEntitiesInScopes(
      store,
      ['chat:1'],
      {
        graph: g,
        extract: async (facts) => {
          seen.push(...facts);
          return facts.map(() => []);
        },
      },
      now,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('tren');
  });

  it('enlaza hechos vivos con sus entidades; los sustituidos no entran y maxFacts acota', async () => {
    const store = new MemoryStore(dir);
    store.remember('chat:1', 'María se muda a Valencia en octubre');
    store.remember('chat:1', 'el proyecto CavaAI factura por uso');
    const viejo = store.remember('chat:1', 'Nico vive en Madrid');
    store.remember('chat:1', 'Nico vive en Oviedo', { supersedes: [viejo.id] });
    const g = graph();
    const seen: string[] = [];
    const linked = await linkEntitiesInScopes(
      store,
      ['chat:1'],
      {
        graph: g,
        maxFacts: 2,
        extract: async (facts) => {
          seen.push(...facts);
          return facts.map((f) =>
            f.includes('María')
              ? [{ kind: 'persona' as const, name: 'María' }]
              : f.includes('CavaAI')
                ? [{ kind: 'proyecto' as const, name: 'CavaAI' }]
                : [],
          );
        },
      },
      Date.now(),
    );
    // maxFacts 2: solo los 2 hechos más nuevos pasan por el modelo.
    expect(seen).toHaveLength(2);
    expect(seen.some((f) => f.includes('vive en Madrid'))).toBe(false); // sustituido fuera
    const maria = g.findInText('María')[0];
    const links = g.linksFor(maria ? [maria.id] : [], 'fact');
    expect(linked).toBeGreaterThan(0);
    for (const l of links) expect(l.sourceId.startsWith('chat:1:')).toBe(true);
  });

  it('runConsolidation rellena el grafo en los scopes tocados y lo reporta', async () => {
    const store = new MemoryStore(join(dir, 'mem'));
    const snap = new MemorySnapshot({ dir: join(dir, 'snap') });
    store.remember('chat:1', 'María prefiere el tren');
    store.remember('chat:1', 'Maria prefiere el tren');
    const g = graph();
    const report = await runConsolidation({
      store,
      snapshot: snap,
      backupDir: join(dir, 'backups'),
      now: new Date(2026, 9, 19, 3, 5),
      entities: {
        graph: g,
        extract: async (facts) =>
          facts.map((f) =>
            f.includes('tren') ? [{ kind: 'persona' as const, name: 'María' }] : [],
          ),
      },
    });
    expect(report.entitiesLinked).toBe(1); // la fusión dejó UNA bala de María
    expect(g.findInText('María')).toHaveLength(1);
  });
});

describe('recall con grafo (memory action=recall)', () => {
  async function recall(
    mem: MemoryStore,
    g: EntityGraphStore,
    query: string,
  ): Promise<{ text: string; isError: boolean }> {
    const tool = createMemoryTool(
      mem,
      () => 'telegram:1',
      undefined,
      undefined,
      undefined,
      () => undefined,
      { entityGraph: g },
    );
    const r = await tool.execute(
      't',
      { action: 'recall', query } as never,
      undefined as never,
      undefined as never,
    );
    return { text: (r.content[0] as { text: string }).text, isError: !!r.isError };
  }

  it('«su hermana» sale al preguntar por María aunque el hecho no la nombre', async () => {
    const mem = new MemoryStore(join(dir, 'mem'));
    const entry = mem.remember('telegram:1', 'Su hermana se muda a Valencia en marzo');
    const g = graph();
    const id = g.upsert('persona', 'María', 1) as number;
    g.link(id, 'fact', `telegram:1:${entry.id}`, 10);
    const r = await recall(mem, g, '¿qué sé de María?');
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Valencia');
  });

  it('un hecho enlazado de OTRO chat no se anexa al recall de este', async () => {
    const mem = new MemoryStore(join(dir, 'mem'));
    const ajeno = mem.remember('telegram:999', 'Su hermana se muda a Valencia en marzo');
    const g = graph();
    const id = g.upsert('persona', 'María', 1) as number;
    g.link(id, 'fact', `telegram:999:${ajeno.id}`, 10);
    const r = await recall(mem, g, '¿qué sé de María?');
    expect(r.text).not.toContain('Valencia');
  });

  it('forget borra el hecho Y sus derivados del grafo (auditoría R3)', async () => {
    const mem = new MemoryStore(join(dir, 'mem'));
    const entry = mem.remember('telegram:1', 'Su hermana se muda a Valencia en marzo');
    const g = graph();
    mem.attachEntityGraph(g);
    const eid = g.upsert('persona', 'María', 1) as number;
    g.link(eid, 'fact', `telegram:1:${entry.id}`, 10);
    const tool = createMemoryTool(
      mem,
      () => 'telegram:1',
      undefined,
      undefined,
      undefined,
      () => undefined,
      { entityGraph: g },
    );
    const r = await tool.execute(
      'f',
      { action: 'forget', id: entry.id } as never,
      undefined as never,
      undefined as never,
    );
    expect((r.details as { removed: boolean }).removed).toBe(true);
    // No queda ni el enlace ni el nombre derivado: no se conserva nada del hecho.
    expect(g.stats()).toEqual({ entities: 0, links: 0 });
    expect(g.findInText('María')).toEqual([]);
  });

  describe('R3: todas las superficies que prometen olvidar limpian el grafo', () => {
    const SIEMBRA = 'Su hermana María se muda a Valencia en marzo';

    function sembrada(): { mem: MemoryStore; g: EntityGraphStore; id: string } {
      const mem = new MemoryStore(join(dir, `mem-${Math.random().toString(36).slice(2)}`));
      const entry = mem.remember('telegram:1', SIEMBRA);
      const g = graph();
      mem.attachEntityGraph(g);
      const eid = g.upsert('persona', 'María', 1) as number;
      g.link(eid, 'fact', `telegram:1:${entry.id}`, 10);
      return { mem, g, id: entry.id };
    }

    it('el panel: olvidarRecuerdoPanel confirma «Olvidado» y no queda nada', () => {
      const { mem, g, id } = sembrada();
      const r = olvidarRecuerdoPanel(mem, ['telegram:1'], id);
      expect(r).toEqual({ ok: true, mensaje: 'Olvidado.' });
      expect(g.stats()).toEqual({ entities: 0, links: 0 });
      expect(g.findInText('María')).toEqual([]);
    });

    it('la ruta slash: forgetIn directo limpia sin pasar por la tool', () => {
      const { mem, g, id } = sembrada();
      expect(mem.forgetIn(['telegram:1'], id)).toBe(true);
      expect(g.stats()).toEqual({ entities: 0, links: 0 });
    });

    it('el borrado por texto (forgetMatching) limpia todos los que quita', () => {
      const { mem, g } = sembrada();
      const quitados = mem.forgetMatching('telegram:1', 'maria se muda');
      expect(quitados).toHaveLength(1);
      expect(g.stats()).toEqual({ entities: 0, links: 0 });
    });

    it('clear limpia los derivados de todos los hechos del ámbito', () => {
      const { mem, g } = sembrada();
      expect(mem.clear('telegram:1')).toBe(1);
      expect(g.stats()).toEqual({ entities: 0, links: 0 });
    });

    it('corregir un hecho (mismo id) retira los nombres del texto viejo', () => {
      const { mem, g, id } = sembrada();
      mem.remember('telegram:1', 'Pedro vino ayer a comer', { id });
      // «María» ya no está en ningún hecho: ni su enlace ni su nombre sobreviven.
      expect(g.stats()).toEqual({ entities: 0, links: 0 });
      expect(g.findInText('María')).toEqual([]);
    });

    it('una entidad enlazada a OTRO hecho vivo no se poda al olvidar uno', () => {
      const { mem, g, id } = sembrada();
      const otra = mem.remember('telegram:1', 'María prefiere el tren');
      g.link(g.upsert('persona', 'María', 2) as number, 'fact', `telegram:1:${otra.id}`, 20);
      expect(mem.forgetIn(['telegram:1'], id)).toBe(true);
      // María sigue: la enlaza el otro hecho, que sigue vivo.
      expect(g.stats().entities).toBe(1);
      expect(g.stats().links).toBe(1);
      expect(g.findInText('María')).toHaveLength(1);
    });

    it('sin grafo enchufado el borrado funciona igual (fail-open)', () => {
      const mem = new MemoryStore(join(dir, 'mem-sin'));
      const entry = mem.remember('telegram:1', SIEMBRA);
      expect(mem.forgetIn(['telegram:1'], entry.id)).toBe(true);
      expect(mem.all('telegram:1')).toEqual([]);
    });

    it('un grafo que falla NUNCA impide olvidar (la privacidad manda)', () => {
      const mem = new MemoryStore(join(dir, 'mem-fallo'));
      const entry = mem.remember('telegram:1', SIEMBRA);
      mem.attachEntityGraph({
        unlinkSource: () => {
          throw new Error('sqlite roto');
        },
        pruneOrphans: () => 0,
      } as unknown as EntityGraphStore);
      expect(mem.forgetIn(['telegram:1'], entry.id)).toBe(true);
      expect(mem.all('telegram:1')).toEqual([]);
    });
  });

  it('una extracción pendiente NO resucita lo olvidado ni lo corregido durante el await', async () => {
    const mem = new MemoryStore(join(dir, 'mem-carrera'));
    const a = mem.remember('telegram:1', 'María se muda a Valencia');
    const b = mem.remember('telegram:1', 'Pedro prefiere el tren');
    mem.remember('telegram:1', 'El proyecto Faro entrega en mayo');
    const g = graph();
    mem.attachEntityGraph(g);

    // Extractor que se queda pendiente hasta que el test lo suelta.
    const soltador: { resolver: ((v: ExtractedEntity[][]) => void) | null } = { resolver: null };
    const pendiente = new Promise<ExtractedEntity[][]>((res) => {
      soltador.resolver = res;
    });
    const linking = linkEntitiesInScopes(
      mem,
      ['telegram:1'],
      { graph: g, extract: () => pendiente },
      Date.now(),
    );

    // Durante el await: se olvida A y se corrige B in place (mismo id, texto nuevo).
    expect(mem.forgetIn(['telegram:1'], a.id)).toBe(true);
    mem.remember('telegram:1', 'Pedro prefiere el AVE', { id: b.id });

    soltador.resolver?.([
      [{ kind: 'persona', name: 'María' }],
      [{ kind: 'persona', name: 'Pedro' }],
      [{ kind: 'proyecto', name: 'Faro' }],
    ]);
    const linked = await linking;

    // Solo el tercer hecho, intacto, se enlaza: ni lo olvidado ni el texto viejo resucitan.
    expect(linked).toBe(1);
    expect(g.stats()).toEqual({ entities: 1, links: 1 });
    expect(g.findInText('María')).toEqual([]);
    expect(g.findInText('Pedro')).toEqual([]);
    expect(g.findInText('Faro')).toHaveLength(1);
  });

  it('un grafo roto no rompe el recall: contesta como siempre', async () => {
    const mem = new MemoryStore(join(dir, 'mem'));
    mem.remember('telegram:1', 'María prefiere el tren');
    const roto = {
      findInText: () => {
        throw new Error('tabla rota');
      },
    } as unknown as EntityGraphStore;
    const r = await recall(mem, roto, 'María');
    expect(r.isError).toBe(false);
    expect(r.text).toContain('tren');
  });
});
