import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { renderVozLiveClientScript } from '../src/webui/voz-live-client.js';
import { renderVozPage } from '../src/webui/voz-page.js';

describe('voz-live-client: seguridad, CSP y sintaxis', () => {
  it('renderVozLiveClientScript() tiene sintaxis JS válida', () => {
    const script = renderVozLiveClientScript();
    expect(() => new Function(script)).not.toThrow();
  });

  it('prohíbe innerHTML, outerHTML, insertAdjacentHTML, document.write, eval, CDN y query ?token=', () => {
    const script = renderVozLiveClientScript();
    expect(script).not.toContain('innerHTML');
    expect(script).not.toContain('outerHTML');
    expect(script).not.toContain('insertAdjacentHTML');
    expect(script).not.toContain('document.write');
    expect(script).not.toMatch(/\beval\s*\(/);
    expect(script).not.toContain('?token=');
    expect(script).not.toMatch(/https?:\/\//);
    expect(script).toContain('asistenta.webui.token');
    expect(script).toContain('#paToken=');
  });
});

describe('voz-page: HUD de llamada en vivo y convivencia intacta', () => {
  it('incluye el HUD discreto de llamada en vivo y sin llaves CSS sueltas en cabecera', () => {
    const html = renderVozPage();
    expect(html).toContain('id="voz-live-hud"');
    expect(html).toContain('id="voz-live-llamar"');
    expect(html).toContain('id="voz-live-colgar"');
    expect(html).toContain('id="voz-live-interrumpir"');
    expect(html).toContain('id="voz-live-silenciar"');
    expect(html).toContain('id="voz-live-estado"');
    expect(html).toContain('id="voz-live-parcial"');
    expect(html).toContain('id="voz-live-aprobacion"');
    expect(html).toContain('data-decision="once"');
    expect(html).toContain('data-decision="session"');
    expect(html).toContain('data-decision="always"');
    expect(html).toContain('data-decision="deny"');

    // Comprueba que no queda la llave suelta tras .cabecera-voz a
    expect(html).not.toMatch(/\.cabecera-voz a\s*\{[^}]*\}\s*\n\s*\}/);
    // Llaves CSS balanceadas en <style>.
    const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
    expect(styleMatch).toBeTruthy();
    const css = styleMatch?.[1] ?? '';
    const opens = (css.match(/\{/g) ?? []).length;
    const closes = (css.match(/\}/g) ?? []).length;
    expect(opens).toBe(closes);
  });

  it('conserva intactos #paToken=, ?llamar=1, share_target, tgWebAppData y entorno-llamada', () => {
    const html = renderVozPage();
    expect(html).toContain("ancla.indexOf('#paToken=') === 0");
    expect(html).toContain("q.get('llamar') === '1'");
    expect(html).toContain("q.get('titulo')");
    expect(html).toContain("q.get('texto')");
    expect(html).toContain("q.get('enlace')");
    expect(html).toContain("get('tgWebAppData')");
    expect(html).toContain('id="aviso-entorno"');
    expect(html).toContain('id="orbe-caja"');
    expect(html).toContain('id="boton"');
    expect(html).toContain('id="dictado"');
  });

  it('enfoca #voz-live-llamar con ?llamar=1, conecta WebSocket con #paToken= y gestiona estados y aprobación', async () => {
    const { document } = parseHTML(renderVozPage());
    const script = renderVozLiveClientScript();

    let focusedId = '';
    const btnLlamar = document.getElementById('voz-live-llamar') as HTMLElement;
    btnLlamar.focus = () => {
      focusedId = btnLlamar.id;
    };

    const sentJson: Array<Record<string, unknown>> = [];
    const createdSockets: Array<{
      url: string;
      protocols: unknown;
      readyState: number;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number }) => void;
      send: (d: unknown) => void;
      close: (code?: number) => void;
    }> = [];

    class MockWebSocket {
      url: string;
      protocols: unknown;
      readyState = 0;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number }) => void;
      constructor(url: string, protocols?: unknown) {
        this.url = url;
        this.protocols = protocols;
        createdSockets.push(this);
      }
      send(data: unknown) {
        if (typeof data === 'string') sentJson.push(JSON.parse(data) as Record<string, unknown>);
      }
      close(code = 1000) {
        this.readyState = 3;
        this.onclose?.({ code });
      }
    }

    const windowCtx: Record<string, unknown> = {
      AudioContext: class {
        state = 'running';
        sampleRate = 16000;
        destination = {};
        createMediaStreamSource() {
          return { connect() {} };
        }
        createScriptProcessor() {
          return { connect() {}, disconnect() {}, onaudioprocess: null };
        }
        createGain() {
          return { gain: { value: 1 }, connect() {}, disconnect() {} };
        }
        close() {
          return Promise.resolve();
        }
      },
      speechSynthesis: { cancel() {}, speak() {} },
    };

    runInNewContext(script, {
      window: windowCtx,
      document,
      location: {
        protocol: 'https:',
        host: 'mi-pc.ts.net',
        search: '?llamar=1',
        hash: '#paToken=secreto-del-lanzador-1234',
      },
      localStorage: { getItem: () => null, setItem: () => {} },
      navigator: {
        mediaDevices: {
          getUserMedia: async () => ({
            getTracks: () => [{ stop() {} }],
            getAudioTracks: () => [{ enabled: true, stop() {} }],
          }),
        },
      },
      WebSocket: MockWebSocket,
      Audio: class {
        play() {
          return Promise.resolve();
        }
        pause() {}
        removeAttribute() {}
        load() {}
      },
      SpeechSynthesisUtterance: class {
        lang = '';
      },
      URLSearchParams,
      URL,
      Blob,
      Int16Array,
      Uint8Array,
      atob,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    });

    expect(focusedId).toBe('voz-live-llamar');

    btnLlamar.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(createdSockets).toHaveLength(1);
    const sock = createdSockets[0];
    if (!sock) throw new Error('Expected WebSocket instance');
    expect(sock.url).toBe('wss://mi-pc.ts.net/api/voz/live');
    expect(sock.protocols).toBe('asistenta.voz-live.v1');
    expect(document.getElementById('voz-live-estado')?.textContent).toBe('Conectando');

    sock.readyState = 1;
    sock.onopen?.();
    expect(sentJson[0]).toEqual({ type: 'auth', token: 'secreto-del-lanzador-1234' });

    sock.onmessage?.({
      data: JSON.stringify({ type: 'ready', sttEngine: 'soniox', ttsEngine: 'local' }),
    });
    expect(document.getElementById('voz-live-estado')?.textContent).toBe('Escuchando');

    sock.onmessage?.({ data: JSON.stringify({ type: 'partial', text: 'abre el correo' }) });
    const parcialEl = document.getElementById('voz-live-parcial') as HTMLElement;
    expect(parcialEl.hidden).toBe(false);
    expect(parcialEl.textContent).toBe('abre el correo');

    sock.onmessage?.({ data: JSON.stringify({ type: 'state', state: 'thinking' }) });
    expect(document.getElementById('voz-live-estado')?.textContent).toBe('Pensando');

    sock.onmessage?.({
      data: JSON.stringify({ type: 'approval', id: 'apr-99', summary: 'Ejecutar comando' }),
    });
    const aprobEl = document.getElementById('voz-live-aprobacion') as HTMLElement;
    expect(aprobEl.hidden).toBe(false);
    expect(document.getElementById('voz-live-aprobacion-texto')?.textContent).toBe(
      'Ejecutar comando',
    );
    (document.getElementById('voz-live-aprobar-session') as HTMLElement).click();
    expect(sentJson).toContainEqual({
      type: 'approval_reply',
      id: 'apr-99',
      decision: 'session',
    });
    expect(aprobEl.hidden).toBe(true);

    (document.getElementById('voz-live-interrumpir') as HTMLElement).click();
    expect(sentJson).toContainEqual({ type: 'interrupt' });

    (document.getElementById('voz-live-colgar') as HTMLElement).click();
    expect(sentJson).toContainEqual({ type: 'hangup' });
  });

  it('hace fallback limpio a #boton (/api/voz) si WebSocket falla al conectar', async () => {
    const { document } = parseHTML(renderVozPage());
    const script = renderVozLiveClientScript();
    let botonClasicoPulsado = 0;
    const boton = document.getElementById('boton') as HTMLElement;
    boton.addEventListener('click', () => {
      botonClasicoPulsado++;
    });

    class FailingWebSocket {
      readyState = 0;
      onerror?: () => void;
      onclose?: (ev: { code: number }) => void;
      constructor() {
        setTimeout(() => {
          this.onerror?.();
        }, 0);
      }
      send() {}
      close() {}
    }

    runInNewContext(script, {
      window: {
        AudioContext: class {
          state = 'running';
          sampleRate = 16000;
          destination = {};
          createMediaStreamSource() {
            return { connect() {} };
          }
          createScriptProcessor() {
            return { connect() {}, disconnect() {}, onaudioprocess: null };
          }
          createGain() {
            return { gain: { value: 1 }, connect() {}, disconnect() {} };
          }
          close() {
            return Promise.resolve();
          }
        },
      },
      document,
      location: { protocol: 'http:', host: '127.0.0.1:8787', search: '', hash: '' },
      localStorage: { getItem: () => 'token-guardado-123456' },
      navigator: {
        mediaDevices: {
          getUserMedia: async () => ({
            getTracks: () => [],
            getAudioTracks: () => [],
          }),
        },
      },
      WebSocket: FailingWebSocket,
      Audio: class {
        play() {
          return Promise.resolve();
        }
        pause() {}
        removeAttribute() {}
        load() {}
      },
      URLSearchParams,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    });

    (document.getElementById('voz-live-llamar') as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(botonClasicoPulsado).toBe(1);
  });
});
