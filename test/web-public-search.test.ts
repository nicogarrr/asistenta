import { describe, expect, it, vi } from 'vitest';
import { createWebTool } from '../src/tools/web.js';
import type { PublicSearchQuery, PublicSearchReferences } from '../src/web/public-search.js';

const referencias: PublicSearchReferences = {
  kind: 'fuentes-publicas',
  untrusted: true,
  references: [
    {
      title: 'Archivo cartográfico',
      url: 'https://ejemplo.es/mapa',
      snippet: 'Resumen público',
    },
  ],
};

function toolConPublicSearch() {
  const publicSearch = vi.fn(
    async (_query: PublicSearchQuery, _signal: AbortSignal) => referencias,
  );
  const buildBackends = vi.fn(async () => {
    throw new Error('public_search no debe construir los backends del enrutador');
  });
  const tool = createWebTool({ webMaxCostEur: 0 }, { buildBackends, publicSearch });
  return { tool, publicSearch, buildBackends };
}

describe('tool web: public_search cableado a public-search', () => {
  it('public_search pasa solo términos acotados y devuelve referencias valladas como no fiables', async () => {
    const { tool, publicSearch, buildBackends } = toolConPublicSearch();
    const res = await tool.execute('1', {
      action: 'public_search',
      query: 'cartografía lunar española',
    });
    expect(publicSearch).toHaveBeenCalledTimes(1);
    expect(publicSearch.mock.calls[0]?.[0]).toEqual({
      kind: 'fuentes-publicas',
      terms: 'cartografía lunar española',
    });
    expect(buildBackends).not.toHaveBeenCalled();
    const body = res.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
    expect(body).toContain('Busqueda publica: cartografía lunar española');
    expect(body).toContain('backend="fuentes-publicas" untrusted="true"');
    expect(body).toContain('1. Archivo cartográfico');
    expect(body).toContain('https://ejemplo.es/mapa');
    expect(res.details).toMatchObject({ via: 'fuentes-publicas', items: 1, untrusted: true });
    expect(tool.description).toContain('public_search');
  });

  it('search con publicOnly usa el mismo transporte acotado', async () => {
    const { tool, publicSearch, buildBackends } = toolConPublicSearch();
    const res = await tool.execute('2', {
      action: 'search',
      query: 'horarios renfe',
      publicOnly: true,
    });
    expect(publicSearch).toHaveBeenCalledTimes(1);
    expect(buildBackends).not.toHaveBeenCalled();
    expect(res.details).toMatchObject({ via: 'fuentes-publicas', untrusted: true });
  });

  it('public_search sin query falla en claro sin llamar al transporte', async () => {
    const { tool, publicSearch } = toolConPublicSearch();
    await expect(tool.execute('3', { action: 'public_search' })).rejects.toThrow(/query/);
    expect(publicSearch).not.toHaveBeenCalled();
  });
});
