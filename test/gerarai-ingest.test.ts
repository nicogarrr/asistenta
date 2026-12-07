import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GerarAiAlerta } from '../src/gerarai/client.js';
import {
  alertasToMarkdown,
  alertNoteLine,
  carteraToMarkdown,
  GERARAI_ALERTS_WORKSTREAM_TITLE,
  recordIncomingAlert,
  syncGerarAiDocs,
  tesisToMarkdown,
} from '../src/gerarai/ingest.js';
import { DocMemory } from '../src/memory/docs.js';

const SCOPE = 'telegram:dm:111#main';
const NOW = 1_800_000_000_000; // 2027-01-15

function memoryStub() {
  const notes: Array<{ scope: string; text: string; tema: string }> = [];
  return {
    notes,
    memory: {
      remember(scope: string, text: string, opts: { tema: string }) {
        if (/[\r\n]/.test(text)) throw new Error('a memory must be a single line');
        notes.push({ scope, text, tema: opts.tema });
        return { id: `n${notes.length}` };
      },
    },
  };
}

function workstreamsStub() {
  const rows: Array<{ id: string; title: string; observations: string | null }> = [];
  return {
    rows,
    workstreams: {
      active(scope: string) {
        return rows.filter((r) => r.id.startsWith(scope));
      },
      create(scope: string, title: string, _goal: string) {
        const id = `${scope}:ws${rows.length + 1}`;
        rows.push({ id, title, observations: null });
        return id;
      },
      update(id: string, fields: { observations?: string | null }) {
        const row = rows.find((r) => r.id === id);
        if (!row) throw new Error('no existe');
        if (fields.observations !== undefined) row.observations = fields.observations;
      },
    },
  };
}

describe('ingesta GerarAI: texto', () => {
  it('la tesis lleva título, estado y resumen sin inventar nada', () => {
    const md = tesisToMarkdown({
      id: 't1',
      titulo: 'Comprar SAN',
      ticker: 'SAN',
      estado: 'publicada',
      resumen: 'Barata por libros.',
    });
    expect(md).toContain('# Comprar SAN');
    expect(md).toContain('Ticker: SAN.');
    expect(md).toContain('Estado: publicada.');
    expect(md).toContain('Barata por libros.');
  });

  it('la cartera lista posiciones con valor y peso, y el total', () => {
    const md = carteraToMarkdown({
      valorTotalEur: 1000,
      posiciones: [
        { ticker: 'SAN', nombre: 'Banco Santander', cantidad: 10, valorEur: 50, pesoPct: 5 },
      ],
    });
    expect(md).toContain('Valor total: 1000,00\u00A0€.');
    expect(md).toContain('SAN · Banco Santander · 10 uds. · 50,00\u00A0€ · 5 %');
  });

  it('las alertas van las más recientes primero en un solo documento', () => {
    const md = alertasToMarkdown([
      { id: 'a1', titulo: 'Caída', severidad: 'critical', texto: 'detalle' },
    ]);
    expect(md).toContain('## [critical] Caída');
    expect(md).toContain('detalle');
  });

  it('la línea de nota es una sola línea en el tema gerarai', () => {
    const line = alertNoteLine({
      id: 'a1',
      titulo: 'Postgres caído',
      severidad: 'critical',
      texto: 'detalle\ncon saltos',
    });
    expect(line).toBe('GerarAI [crítica]: Postgres caído — detalle con saltos');
    expect(line).not.toMatch(/[\r\n]/);
  });
});

describe('ingesta GerarAI: sync a documentos', () => {
  let dir: string;
  let mem: DocMemory;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'gerarai-sync-'));
    mem = new DocMemory({ dbPath: join(dir, 'd.sqlite'), directory: join(dir, 'm') });
  });
  afterAll(() => {
    mem.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('indexa tesis, cartera y alertas, y se buscan por el título', async () => {
    const res = await syncGerarAiDocs(mem, SCOPE, {
      tesis: [{ id: 't1', titulo: 'Comprar SAN barata', ticker: 'SAN', resumen: 'Por libros.' }],
      cartera: { posiciones: [{ ticker: 'SAN', valorEur: 50 }] },
      alertas: [{ id: 'a1', titulo: 'Precio objetivo alcanzado', severidad: 'info' }],
    });
    expect(res).toEqual({ tesis: 1, cartera: true, alertas: 1 });
    const hits = mem.search(SCOPE, 'Comprar SAN barata');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.title).toContain('Comprar SAN barata');
    expect(mem.search(SCOPE, 'Precio objetivo alcanzado').length).toBeGreaterThan(0);
  });

  it('releer actualiza la ficha en vez de duplicarla', async () => {
    await syncGerarAiDocs(mem, SCOPE, {
      tesis: [
        {
          id: 't1',
          titulo: 'Comprar SAN barata',
          ticker: 'SAN',
          resumen: 'Ahora por libros y por dividendo.',
        },
      ],
    });
    expect(mem.list(SCOPE).filter((d) => d.title.includes('Comprar SAN barata'))).toHaveLength(1);
    expect(mem.search(SCOPE, 'dividendo').length).toBeGreaterThan(0);
  });
});

describe('ingesta GerarAI: alerta entrante a memoria/workstream', () => {
  const critical: GerarAiAlerta = {
    id: 'a1',
    titulo: 'Postgres caído',
    severidad: 'critical',
    texto: 'la base de datos no responde',
  };
  const info: GerarAiAlerta = { id: 'a2', titulo: 'Resumen semanal listo', severidad: 'info' };

  it('toda alerta deja nota en el tema gerarai', () => {
    const m = memoryStub();
    const w = workstreamsStub();
    const out = recordIncomingAlert(
      { memory: m.memory, workstreams: w.workstreams, scope: SCOPE, now: () => NOW },
      info,
    );
    expect(out).toEqual({ noted: true, workstream: false });
    expect(m.notes).toEqual([
      { scope: SCOPE, text: 'GerarAI [info]: Resumen semanal listo', tema: 'gerarai' },
    ]);
    expect(w.rows).toHaveLength(0);
  });

  it('una crítica crea el frente de trabajo con la alerta en observaciones', () => {
    const m = memoryStub();
    const w = workstreamsStub();
    const out = recordIncomingAlert(
      { memory: m.memory, workstreams: w.workstreams, scope: SCOPE, now: () => NOW },
      critical,
    );
    expect(out).toEqual({ noted: true, workstream: true });
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]?.title).toBe(GERARAI_ALERTS_WORKSTREAM_TITLE);
    expect(w.rows[0]?.observations).toContain('2027-01-15 [crítica] Postgres caído');
  });

  it('la segunda crítica se añade encima sin crear otro frente', () => {
    const m = memoryStub();
    const w = workstreamsStub();
    const deps = { memory: m.memory, workstreams: w.workstreams, scope: SCOPE, now: () => NOW };
    recordIncomingAlert(deps, critical);
    recordIncomingAlert(deps, { ...critical, id: 'a3', titulo: 'Disco lleno' });
    expect(w.rows).toHaveLength(1);
    const obs = w.rows[0]?.observations ?? '';
    expect(obs.split('\n')).toHaveLength(2);
    expect(obs.startsWith('2027-01-15 [crítica] Disco lleno')).toBe(true);
  });

  it('nunca lanza aunque la memoria o el frente fallen', () => {
    const badMemory = {
      remember: () => {
        throw new Error('disco lleno');
      },
    };
    const badWs = {
      active: () => {
        throw new Error('sin base');
      },
      create: () => {
        throw new Error('sin base');
      },
      update: () => {
        throw new Error('sin base');
      },
    };
    expect(() =>
      recordIncomingAlert({ memory: badMemory, workstreams: badWs, scope: SCOPE }, critical),
    ).not.toThrow();
    const out = recordIncomingAlert(
      { memory: badMemory, workstreams: badWs, scope: SCOPE },
      critical,
    );
    expect(out).toEqual({ noted: false, workstream: false });
  });
});
