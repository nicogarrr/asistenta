import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GerarAiFetch } from '../src/gerarai/client.js';
import { DocMemory } from '../src/memory/docs.js';
import { createGerarAiTool } from '../src/tools/gerarai.js';

const SECRET = 's'.repeat(40);
const SCOPE = 'telegram:dm:111#main';

function textOf(result: unknown): string {
  const r = result as { content: Array<{ type: string; text?: string }> };
  return r.content.map((c) => c.text ?? '').join('\n');
}

function detailsOf(result: unknown): Record<string, unknown> {
  return (result as { details?: Record<string, unknown> }).details ?? {};
}

function stubFetch(body: unknown, status = 200) {
  const seen: string[] = [];
  const f: GerarAiFetch = async (url) => {
    seen.push(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    };
  };
  return { seen, fetch: f };
}

describe('herramienta gerarai', () => {
  let dir: string;
  let mem: DocMemory;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'gerarai-tool-'));
    mem = new DocMemory({ dbPath: join(dir, 'd.sqlite'), directory: join(dir, 'm') });
  });
  afterAll(() => {
    mem.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const toolWith = (fetch: GerarAiFetch, allowed = true) =>
    createGerarAiTool({
      docMemory: mem,
      scopeOf: () => SCOPE,
      allowed: () => allowed,
      getConfig: async () => ({ baseUrl: 'https://gerar.example.com', secret: SECRET }),
      fetch,
    });

  it('lista tesis y filtra por ticker', async () => {
    const { fetch } = stubFetch({
      version: 1,
      tesis: [
        { id: 't1', titulo: 'Comprar SAN', ticker: 'SAN', estado: 'publicada', resumen: 'Barata.' },
        { id: 't2', titulo: 'Vender XYZ', ticker: 'XYZ', estado: 'borrador' },
      ],
    });
    const tool = toolWith(fetch);
    const all = await tool.execute('t1', { action: 'tesis' });
    expect(textOf(all)).toContain('Comprar SAN (SAN) — publicada');
    expect(textOf(all)).toContain('Vender XYZ (XYZ)');
    expect(detailsOf(all).count).toBe(2);
    const one = await tool.execute('t2', { action: 'tesis', ticker: 'san' });
    expect(textOf(one)).toContain('Comprar SAN');
    expect(textOf(one)).not.toContain('Vender XYZ');
    const none = await tool.execute('t3', { action: 'tesis', ticker: 'XXX' });
    expect(textOf(none)).toMatch(/ninguna tesis de XXX/);
  });

  it('muestra la cartera con total y posiciones', async () => {
    const { fetch } = stubFetch({
      version: 1,
      valor_total_eur: 1000,
      posiciones: [{ ticker: 'SAN', cantidad: 10, valor_eur: 50, peso_pct: 5 }],
    });
    const tool = toolWith(fetch);
    const res = await tool.execute('c1', { action: 'cartera' });
    expect(textOf(res)).toContain('Valor total: 1000,00\u00A0€.');
    expect(textOf(res)).toContain('SAN · 10 uds. · 50,00\u00A0€ · 5 %');
  });

  it('muestra alertas con severidad', async () => {
    const { fetch } = stubFetch({
      version: 1,
      alertas: [{ id: 'a1', titulo: 'Caída', severidad: 'critical', texto: 'detalle' }],
    });
    const tool = toolWith(fetch);
    const res = await tool.execute('a1', { action: 'alertas' });
    expect(textOf(res)).toContain('🚨 [critical] Caída');
    expect(textOf(res)).toContain('detalle');
  });

  it('sync guarda tesis, cartera y alertas en documentos y se buscan', async () => {
    const { fetch } = stubFetch({
      version: 1,
      tesis: [{ id: 't9', titulo: 'Tesis sincronizada SAN', ticker: 'SAN' }],
      posiciones: [{ ticker: 'SAN' }],
      alertas: [{ id: 'a9', titulo: 'Alerta sincronizada', severidad: 'info' }],
      valor_total_eur: 10,
    });
    // El stub devuelve el mismo cuerpo para los tres endpoints: los parsers
    // leen cada uno su campo, así que basta un cuerpo combinado.
    const tool = toolWith(fetch);
    const res = await tool.execute('s1', { action: 'sync' });
    expect(textOf(res)).toMatch(
      /Guardado de GerarAI en tus documentos: 1 tesis, la cartera, 1 alerta/,
    );
    expect(mem.search(SCOPE, 'Tesis sincronizada SAN').length).toBeGreaterThan(0);
    expect(mem.search(SCOPE, 'Alerta sincronizada').length).toBeGreaterThan(0);
  });

  it('sync parcial: lo que falla se dice y lo demás se guarda', async () => {
    const f: GerarAiFetch = async (url) => {
      if (url.endsWith('/tesis')) return { ok: false, status: 404, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          version: 1,
          posiciones: [{ ticker: 'SAN' }],
          alertas: [],
        }),
      };
    };
    const tool = toolWith(f);
    const res = await tool.execute('s2', { action: 'sync' });
    expect(textOf(res)).toMatch(/aún no expone este endpoint/);
    expect(textOf(res)).toMatch(/la cartera/);
  });

  it('estado dice si está configurado sin enseñar valores', async () => {
    const { fetch } = stubFetch({});
    const tool = toolWith(fetch);
    const res = await tool.execute('e1', { action: 'estado' });
    expect(textOf(res)).toMatch(/GerarAI está configurado/);
    expect(textOf(res)).not.toContain(SECRET);
    expect(textOf(res)).not.toContain('gerar.example.com');
    const unconfigured = createGerarAiTool({
      docMemory: mem,
      scopeOf: () => SCOPE,
      allowed: () => true,
      getConfig: async () => ({ baseUrl: undefined, secret: undefined }),
      fetch,
    });
    const res2 = await unconfigured.execute('e2', { action: 'estado' });
    expect(textOf(res2)).toMatch(/no está configurado/);
    expect(textOf(res2)).toMatch(/gerarai:url/);
  });

  it('sin vínculo no lee nada: solo el dueño en su chat privado', async () => {
    const { seen, fetch } = stubFetch({ tesis: [] });
    const tool = toolWith(fetch, false);
    const res = await tool.execute('x1', { action: 'tesis' });
    expect(textOf(res)).toMatch(/solo se puede desde el chat privado del dueño/);
    expect(seen).toHaveLength(0);
    expect(detailsOf(res).allowed).toBe(false);
  });

  it('sin configurar no llama a la red y lo dice', async () => {
    const { seen, fetch } = stubFetch({ tesis: [] });
    const tool = createGerarAiTool({
      docMemory: mem,
      scopeOf: () => SCOPE,
      allowed: () => true,
      getConfig: async () => ({ baseUrl: 'https://gerar.example.com', secret: 'corto' }),
      fetch,
    });
    const res = await tool.execute('x2', { action: 'tesis' });
    expect(textOf(res)).toMatch(/no está configurado/);
    expect(seen).toHaveLength(0);
  });
});
