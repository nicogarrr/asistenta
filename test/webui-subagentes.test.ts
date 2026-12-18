import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import {
  buildSubagentesSnapshot,
  renderSubagentesCardHtml,
  renderSubagentesScript,
  type SubagenteVista,
} from '../src/webui/subagentes.js';

describe('webui/subagentes: snapshot puro', () => {
  it('separa activos y recientes, ordena activos primero y calcula totalActivos', () => {
    const entradas: SubagenteVista[] = [
      { id: 'r1', label: 'Hecho antiguo', estado: 'hecho', iniciadoEn: 1000, duracionMs: 100 },
      { id: 'a-cola', label: 'En cola', estado: 'en-cola', iniciadoEn: 3000 },
      { id: 'r2', label: 'Cancelado reciente', estado: 'cancelado', iniciadoEn: 4000 },
      {
        id: 'a-marcha',
        label: 'En marcha',
        estado: 'en-marcha',
        especialista: 'investigador',
        modelo: 'gpt-5',
        enFondo: true,
        iniciadoEn: 2000,
      },
      { id: 'r3', label: 'Fallo', estado: 'error', iniciadoEn: 5000, error: 'timeout' },
    ];

    const snap = buildSubagentesSnapshot(entradas, 9999);

    expect(snap.actualizadoEn).toBe(9999);
    expect(snap.totalActivos).toBe(2);
    expect(snap.activos.map((x) => x.id)).toEqual(['a-marcha', 'a-cola']);
    expect(snap.recientes.map((x) => x.id)).toEqual(['r3', 'r2', 'r1']);
    expect(snap.activos[0]).toMatchObject({
      id: 'a-marcha',
      especialista: 'investigador',
      modelo: 'gpt-5',
      enFondo: true,
      estado: 'en-marcha',
    });
  });

  it('acota recientes a los últimos 12 elementos', () => {
    const entradas: SubagenteVista[] = Array.from({ length: 16 }, (_, i) => ({
      id: `sub-${i}`,
      label: `Tarea ${i}`,
      estado: 'hecho' as const,
      iniciadoEn: 1000 + i * 100,
      duracionMs: 50,
    }));

    const snap = buildSubagentesSnapshot(entradas, 5000);
    expect(snap.totalActivos).toBe(0);
    expect(snap.activos).toHaveLength(0);
    expect(snap.recientes).toHaveLength(12);
    expect(snap.recientes[0]?.id).toBe('sub-15');
    expect(snap.recientes[11]?.id).toBe('sub-4');
  });

  it('sanea rutas privadas, secretos y acorta textos largos sin mutar la entrada', () => {
    const textoLargo = `${'A'.repeat(220)} fin`;
    const entrada: SubagenteVista = {
      id: 'id-1',
      especialista: 'revisor',
      label: `Revisar C:\\Users\\nicoi\\secreto\\.env con token=supersecreto123 ${textoLargo}`,
      modelo: 'claude-sonnet',
      estado: 'error',
      iniciadoEn: 1234,
      error:
        'Falló /home/nicoi/proyecto/clave.txt Bearer abcdef123456 https://user:pass@api.ejemplo.com/v1?api_key=XYZ sk-ant-secret999',
    };

    const snap = buildSubagentesSnapshot([entrada], 2000);
    const item = snap.recientes[0];
    expect(item).toBeDefined();
    expect(item?.label.length).toBeLessThanOrEqual(140);
    expect(item?.label.endsWith('…')).toBe(true);
    expect(item?.label).not.toContain('C:\\Users\\nicoi');
    expect(item?.label).not.toContain('supersecreto123');
    expect(item?.error).not.toContain('/home/nicoi');
    expect(item?.error).not.toContain('abcdef123456');
    expect(item?.error).not.toContain('api_key=XYZ');
    expect(item?.error).not.toContain('sk-ant-secret999');
    expect(item?.error).not.toContain('user:pass');
    expect(entrada.label).toContain('supersecreto123');
  });
});

describe('webui/subagentes: HTML y script CSP-safe', () => {
  it('renderSubagentesCardHtml contiene la tarjeta, contador, estado vacío y lista', () => {
    const html = renderSubagentesCardHtml();
    expect(html).toContain('<section id="subagentes-card" class="card" aria-live="polite">');
    expect(html).toContain('Subagentes en vivo');
    expect(html).toContain('id="subagentes-count"');
    expect(html).toContain('0 activos');
    expect(html).toContain('id="subagentes-vacio"');
    expect(html).toContain('<ul id="subagentes-lista"');
  });

  it('renderSubagentesScript es JS válido, sin APIs prohibidas, y referencia /api/subagentes y /cortar', () => {
    const script = renderSubagentesScript();
    expect(script).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(/,
    );
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('/api/subagentes');
    expect(script).toContain('/cortar');
    expect(script).toContain('visibilityState');
    expect(script).toContain('asistenta.webui.token');
  });

  it('no falla si #subagentes-card no está en el DOM', () => {
    const { document } = parseHTML('<!doctype html><html><body></body></html>');
    const script = renderSubagentesScript();
    expect(() =>
      runInNewContext(script, {
        document,
        window: {
          localStorage: { getItem: () => 'tok' },
          location: { search: '' },
          setInterval: () => 0,
        },
        fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
        URLSearchParams,
        encodeURIComponent,
      }),
    ).not.toThrow();
  });

  it('pinta el snapshot recibido y permite cortar un subagente activo', async () => {
    const { document, Event } = parseHTML(
      `<!doctype html><html><body>${renderSubagentesCardHtml()}</body></html>`,
    );
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    const llamadas: { url: string; method: string; auth: string }[] = [];
    let estadoActivo = true;

    const fakeFetch = (
      url: string,
      init?: { method?: string; headers?: Record<string, string> },
    ) => {
      const method = init?.method ?? 'GET';
      const auth = init?.headers?.Authorization ?? '';
      llamadas.push({ url, method, auth });
      if (url.endsWith('/cortar')) {
        estadoActivo = false;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ ok: true }),
        });
      }
      const payload = estadoActivo
        ? {
            activos: [
              {
                id: 'sub/1',
                especialista: 'explorador',
                label: 'Analizar logs',
                modelo: 'gpt-5',
                estado: 'en-marcha',
                iniciadoEn: 1000,
              },
            ],
            recientes: [
              {
                id: 'sub-2',
                label: 'Resumen previo',
                estado: 'cancelado',
                iniciadoEn: 500,
                duracionMs: 1200,
              },
            ],
            totalActivos: 1,
            actualizadoEn: 2000,
          }
        : {
            activos: [],
            recientes: [
              {
                id: 'sub/1',
                especialista: 'explorador',
                label: 'Analizar logs',
                modelo: 'gpt-5',
                estado: 'cancelado',
                iniciadoEn: 1000,
                duracionMs: 1500,
              },
            ],
            totalActivos: 0,
            actualizadoEn: 3000,
          };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) });
    };

    const intervalHandlers: Array<() => void> = [];
    runInNewContext(renderSubagentesScript(), {
      document,
      window: {
        localStorage: {
          getItem: (k: string) => (k === 'asistenta.webui.token' ? 'mi-token' : null),
        },
        location: { search: '' },
        setInterval: (fn: () => void) => {
          intervalHandlers.push(fn);
          return 1;
        },
      },
      fetch: fakeFetch,
      URLSearchParams,
      encodeURIComponent,
    });

    await new Promise((r) => setTimeout(r, 20));

    expect(llamadas[0]).toEqual({
      url: '/api/subagentes',
      method: 'GET',
      auth: 'Bearer mi-token',
    });
    expect(document.getElementById('subagentes-count')?.textContent).toBe('1 activo');
    const lista = document.getElementById('subagentes-lista');
    expect(lista?.textContent).toContain('Analizar logs');
    expect(lista?.textContent).toContain('En marcha');
    expect(lista?.textContent).toContain('explorador');
    expect(lista?.textContent).toContain('gpt-5');
    expect(lista?.textContent).toContain('Cortado');

    const botonCortar = lista?.querySelector('button.subagentes-cortar');
    expect(botonCortar).not.toBeNull();
    botonCortar?.dispatchEvent(new Event('click'));

    await new Promise((r) => setTimeout(r, 20));

    expect(
      llamadas.some((c) => c.url === '/api/subagentes/sub%2F1/cortar' && c.method === 'POST'),
    ).toBe(true);
    expect(document.getElementById('subagentes-count')?.textContent).toBe('0 activos');

    // Con la pestaña oculta el intervalo no lanza nuevas peticiones.
    const conteoAntes = llamadas.length;
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    for (const fn of intervalHandlers) fn();
    expect(llamadas.length).toBe(conteoAntes);
  });
});
