import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { buildOrbitPanelSnapshot, renderOrbitPanelPage } from '../src/webui/orbit-panel.js';
import type { SubagenteVista } from '../src/webui/subagentes.js';

function extractScripts(html: string): string[] {
  const scripts: string[] = [];
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    scripts.push(match[1] ?? '');
  }
  return scripts;
}

describe('webui/orbit-panel: buildOrbitPanelSnapshot', () => {
  it('construye un snapshot completo con datos reales y rutas esperadas', async () => {
    const subagentes: SubagenteVista[] = [
      {
        id: 'sub-1',
        label: 'Investigar logs',
        especialista: 'explorador',
        modelo: 'gpt-5',
        estado: 'en-marcha',
        iniciadoEn: 1000,
      },
      {
        id: 'sub-2',
        label: 'Tarea acabada',
        estado: 'hecho',
        iniciadoEn: 500,
        duracionMs: 400,
      },
    ];

    const snap = await buildOrbitPanelSnapshot({
      estado: async () => ({
        model: 'gpt-5',
        online: true,
        apiKey: 'super-secret-value',
        ruta: 'C:\\Users\\nicoi\\privado\\notas.txt',
      }),
      tareas: async () => [{ id: 1, titulo: 'Revisar agenda', dia: 'Hoy', estado: 'pendiente' }],
      subagentes: async () => subagentes,
      approvals: async () => [
        {
          id: 'apr-1',
          question: '¿Ejecutar limpieza?',
          tool: 'shell',
          onceOnly: true,
        },
      ],
    });

    expect(typeof snap.actualizadoEn).toBe('number');
    expect(snap.rutas).toEqual({
      panel: '/',
      voz: '/voz',
      llamar: '/voz?llamar=1',
      app: '/app',
    });
    expect(snap.estado.model).toBe('gpt-5');
    expect(snap.estado.online).toBe(true);
    expect(snap.estado.apiKey).toBe('[redacted]');
    expect(snap.estado.ruta).toBe('[ruta]');
    expect(snap.tareas).toHaveLength(1);
    expect(snap.approvals).toHaveLength(1);
    expect(snap.subagentes.totalActivos).toBe(1);
    expect(snap.subagentes.activos.map((s) => s.id)).toEqual(['sub-1']);
    expect(snap.subagentes.recientes.map((s) => s.id)).toEqual(['sub-2']);
  });

  it('tolera fallos parciales en callbacks individuales sin tumbar el snapshot', async () => {
    const snap = await buildOrbitPanelSnapshot({
      estado: async () => {
        throw new Error('fallo en estado');
      },
      tareas: () => {
        throw new Error('fallo síncrono en tareas');
      },
      subagentes: async () => [
        { id: 'sub-ok', label: 'Activo', estado: 'en-cola', iniciadoEn: 2000 },
      ],
      approvals: async () => Promise.reject(new Error('fallo en approvals')),
    });

    expect(snap.estado).toEqual({});
    expect(snap.tareas).toEqual([]);
    expect(snap.approvals).toEqual([]);
    expect(snap.subagentes.totalActivos).toBe(1);
    expect(snap.subagentes.activos[0]?.id).toBe('sub-ok');
    expect(snap.rutas.llamar).toBe('/voz?llamar=1');
  });
});

describe('webui/orbit-panel: renderOrbitPanelPage', () => {
  const html = renderOrbitPanelPage();
  const scripts = extractScripts(html);

  it('incluye doctype, enlaces de navegación y endpoints requeridos', () => {
    expect(html.toLowerCase()).toContain('<!doctype html>');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/voz?llamar=1"');
    expect(html).toContain('href="/app"');
    expect(html).toContain('/api/orbit');
    expect(html).toContain('/api/subagentes');
    expect(html).toContain('/api/chat');
    expect(html).toContain('/api/approvals/');
  });

  it('es 100% CSP-safe: sin APIs DOM peligrosas, sin CDNs externos ni lectura de ?token=', () => {
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(/i);
    expect(html).not.toMatch(
      /cdn\.jsdelivr\.net|googleapis|gstatic|unpkg\.com|cdnjs\.cloudflare\.com|https?:\/\//i,
    );
    expect(html).not.toContain('SpeechRecognition');
    expect(html).not.toContain('location.search');
    expect(html).not.toContain('?token=');
    expect(html).toContain('#paToken=');
    expect(html).toContain('asistenta.webui.token');
  });

  it('cada <script> interno pasa validación de sintaxis con new Function', () => {
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    for (const code of scripts) {
      expect(code.trim().length).toBeGreaterThan(20);
      expect(() => new Function(code)).not.toThrow();
    }
  });

  it('consume #paToken=, carga /api/orbit y /api/subagentes, corta subagentes, aprueba y chatea', async () => {
    const { document, Event } = parseHTML(html);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    const storage = new Map<string, string>();
    const replaceCalls: string[] = [];
    const fetchCalls: Array<{ url: string; method: string; auth: string; body?: string }> = [];

    const fakeFetch = (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
    ) => {
      const method = init?.method ?? 'GET';
      const auth = init?.headers?.Authorization ?? '';
      fetchCalls.push({ url, method, auth, body: init?.body });

      if (url === '/api/orbit') {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              JSON.stringify({
                actualizadoEn: 1_700_000_000_000,
                estado: { model: 'gpt-5', online: true },
                tareas: [{ titulo: 'Revisar correos', dia: 'Hoy', estado: 'pendiente' }],
                approvals: [{ id: 'apr-99', question: '¿Permitir comando?', onceOnly: true }],
                subagentes: {
                  activos: [
                    {
                      id: 'sub-99',
                      label: 'Analizar repo',
                      estado: 'en-marcha',
                      iniciadoEn: 1000,
                    },
                  ],
                  recientes: [],
                  totalActivos: 1,
                  actualizadoEn: 1_700_000_000_000,
                },
              }),
            ),
        });
      }

      if (url === '/api/subagentes') {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              JSON.stringify({
                activos: [
                  {
                    id: 'sub-99',
                    label: 'Analizar repo',
                    estado: 'en-marcha',
                    iniciadoEn: 1000,
                  },
                ],
                recientes: [],
                totalActivos: 1,
                actualizadoEn: 1_700_000_000_000,
              }),
            ),
        });
      }

      if (url === '/api/subagentes/sub-99/cortar') {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(JSON.stringify({ ok: true })),
        });
      }

      if (url === '/api/approvals/apr-99') {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(JSON.stringify({ ok: true })),
        });
      }

      if (url === '/api/chat') {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(JSON.stringify({ text: 'Todo listo en órbita.' })),
        });
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{}'),
      });
    };

    const win = {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
      },
      location: {
        href: 'http://127.0.0.1/orbit#paToken=secreto-orbit',
        pathname: '/orbit',
        hash: '#paToken=secreto-orbit',
      },
      history: {
        replaceState: (_s: unknown, _t: string, nextUrl: string) => {
          replaceCalls.push(nextUrl);
        },
      },
      crypto: globalThis.crypto,
      setInterval: () => 0,
      fetch: fakeFetch,
    };

    const mainScript = scripts[scripts.length - 1] ?? '';
    runInNewContext(mainScript, {
      document,
      window: win,
      fetch: fakeFetch,
      URLSearchParams,
      encodeURIComponent,
      Uint8Array,
    });

    // Esperar microtareas iniciales de carga
    await new Promise((r) => setTimeout(r, 20));

    expect(storage.get('asistenta.webui.token')).toBe('secreto-orbit');
    expect(replaceCalls).toEqual(['http://127.0.0.1/orbit']);
    expect(
      fetchCalls.some((c) => c.url === '/api/orbit' && c.auth === 'Bearer secreto-orbit'),
    ).toBe(true);
    expect(
      fetchCalls.some((c) => c.url === '/api/subagentes' && c.auth === 'Bearer secreto-orbit'),
    ).toBe(true);

    const cortarBtn = Array.from(document.querySelectorAll('#subagentes-lista button')).find(
      (b) => b.textContent === 'Cortar',
    );
    expect(cortarBtn).toBeDefined();
    cortarBtn?.dispatchEvent(new Event('click'));
    await new Promise((r) => setTimeout(r, 20));
    expect(
      fetchCalls.some((c) => c.url === '/api/subagentes/sub-99/cortar' && c.method === 'POST'),
    ).toBe(true);

    const aprobarBtn = Array.from(document.querySelectorAll('#panel-aprobaciones button')).find(
      (b) => b.textContent === 'Una vez',
    );
    expect(aprobarBtn).toBeDefined();
    aprobarBtn?.dispatchEvent(new Event('click'));
    await new Promise((r) => setTimeout(r, 20));
    expect(
      fetchCalls.some(
        (c) =>
          c.url === '/api/approvals/apr-99' &&
          c.method === 'POST' &&
          c.body === JSON.stringify({ decision: 'once' }),
      ),
    ).toBe(true);

    const textarea = document.getElementById('texto-chat') as HTMLTextAreaElement | null;
    const chatForm = document.getElementById('form-chat');
    expect(textarea).not.toBeNull();
    expect(chatForm).not.toBeNull();
    if (textarea) textarea.value = 'Hola órbita';
    chatForm?.dispatchEvent(new Event('submit'));
    await new Promise((r) => setTimeout(r, 20));
    expect(
      fetchCalls.some(
        (c) =>
          c.url === '/api/chat' &&
          c.method === 'POST' &&
          c.body === JSON.stringify({ text: 'Hola órbita' }),
      ),
    ).toBe(true);
    expect(document.getElementById('panel-chat')?.textContent).toContain('Todo listo en órbita.');
  });
});
