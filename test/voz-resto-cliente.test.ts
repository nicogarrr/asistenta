import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { renderVozPage } from '../src/webui/voz-page.js';
import { SIGO_PENSANDO } from '../src/webui/voz-turno.js';

const tick = () => new Promise<void>((ok) => setImmediate(ok));
const advertencia = /comprueba .*antes de repetir/i;
type Modo = 'JSON' | 'NDJSON PC' | 'NDJSON móvil';

// Cliente real con transporte y dispositivos simulados. Al cancelar Web Speech,
// el navegador no siempre emite onend: la cola no debe depender de ello.
function pagina(modo: Modo, leer: boolean) {
  const { document } = parseHTML(renderVozPage());
  const script = Array.from(document.querySelectorAll('script')).find((s) =>
    s.textContent?.includes('function mandar('),
  )?.textContent;
  if (!script) throw new Error('Falta el cliente de /voz');
  class MediaRecorder {
    state = 'inactive';
    ondataavailable?: (e: { data: Blob }) => void;
    onstop?: () => void;
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['nota']) });
      this.onstop?.();
    }
  }
  const voces: string[] = [];
  const finales: (() => void)[] = [];
  const speechSynthesis = {
    cancel: vi.fn(),
    speak(u: { text: string; onend(): void }) {
      voces.push(u.text);
      finales.push(u.onend);
    },
  };
  class Audio {
    onended?: () => void;
    play() {
      if (this.onended) {
        voces.push('audio PC');
        finales.push(this.onended);
      }
    }
    pause() {}
    removeAttribute() {}
    load() {}
  }
  const parte = Promise.withResolvers<Response>();
  const peticiones = vi.fn<typeof fetch>(async (url) => {
    if (String(url).startsWith('/api/voz/resto')) return parte.promise;
    if (peticiones.mock.calls.length > 1) return Response.json({ text: 'Turno nuevo.' });
    const fin = { tipo: 'fin', pendiente: 'local', fallo: 'tarde', text: SIGO_PENSANDO };
    if (modo === 'JSON') return Response.json(fin);
    const audio = modo === 'NDJSON PC' ? { data: 'YQ==', mime: 'audio/mpeg' } : undefined;
    const frase = { tipo: 'frase', texto: SIGO_PENSANDO, audio };
    return new Response(`${[frase, fin].map((e) => JSON.stringify(e)).join('\n')}\n`, {
      headers: { 'content-type': 'application/x-ndjson' },
    });
  });
  const micro = vi.fn(async () => ({ getTracks: () => [] }));
  runInNewContext(script, {
    document,
    window: { MediaRecorder, TextDecoder, speechSynthesis, addEventListener() {} },
    MediaRecorder,
    Audio,
    speechSynthesis,
    TextDecoder,
    AbortController,
    URLSearchParams,
    Blob,
    atob,
    URL: { createObjectURL: () => 'blob:local', revokeObjectURL() {} },
    SpeechSynthesisUtterance: class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    },
    location: { hash: '' },
    localStorage: {
      getItem: (k: string) =>
        k.endsWith('token') ? 'prueba' : k.endsWith('leer') && leer ? '1' : '0',
    },
    navigator: { mediaDevices: { getUserMedia: micro } },
    fetch: peticiones,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  });
  const click = async () => {
    document.getElementById('boton')?.click();
    await tick();
  };
  const texto = (id: string) => document.getElementById(id)?.textContent;
  const nota = async () => {
    await click();
    await click();
  };
  return { document, voces, finales, micro, peticiones, parte, nota, texto, click };
}

describe.each<Modo>(['JSON', 'NDJSON PC', 'NDJSON móvil'])(
  '/voz: si falla el GET del turno pendiente (%s)',
  (modo) => {
    it('no vuelve a escuchar tras perderse el resultado en manos libres', async () => {
      const p = pagina(modo, true);
      (p.document.getElementById('manos') as HTMLInputElement).checked = true;
      await p.nota();
      p.parte.resolve(new Response(null, { status: 404 }));
      await tick();
      if (modo !== 'JSON') {
        expect(p.texto('boton')).toContain('Interrumpir');
        (p.document.getElementById('leer') as HTMLInputElement).checked = false;
      }
      p.finales.shift()?.();
      await tick();
      expect(p.voces).toHaveLength(1);
      expect(p.micro).toHaveBeenCalledOnce();
      expect(p.texto('boton')).toContain('Hablar');
      expect(p.texto('estado')).toMatch(advertencia);
    });

    it('interrumpir el aviso pendiente no revive la cola ni cambia la nueva grabación', async () => {
      const p = pagina(modo, true);
      await p.nota();
      p.parte.reject(new Error('sin conexión'));
      await tick();
      expect(p.texto('boton')).toContain('Interrumpir');
      await p.click();
      p.finales.shift()?.();
      expect(p.texto('boton')).toContain('Enviar');
      expect(p.voces).toHaveLength(1);
      expect(p.peticiones).toHaveBeenCalledTimes(2);
      expect(p.micro).toHaveBeenCalledTimes(2);
    });

    it('las respuestas válidas siguen su orden y solo se dicen una vez', async () => {
      const p = pagina(modo, true);
      await p.nota();
      p.parte.resolve(Response.json({ text: 'Respuesta pendiente.' }));
      await tick();
      if (modo !== 'JSON') {
        expect(p.texto('boton')).toContain('Interrumpir');
        expect(p.voces).toHaveLength(1);
        p.finales.shift()?.();
      }
      expect(p.voces.at(-1)).toBe('Respuesta pendiente.');
      p.finales.shift()?.();
      expect(p.texto('estado')).not.toMatch(advertencia);
      expect(p.texto('boton')).toContain('Hablar');
      expect(p.peticiones).toHaveBeenCalledTimes(2);
    });
    for (const leer of [false, true]) {
      it.each(['404', 'red', 'json incompleto', 'sin texto', 'solo espacios'])(
        `respeta la cola y no reenvía: %s, leer=${leer}`,
        async (fallo) => {
          const p = pagina(modo, leer);
          await p.nota();
          const avisoInicial = leer && modo !== 'JSON';
          expect(p.voces).toHaveLength(avisoInicial ? 1 : 0);
          if (fallo === 'red') p.parte.reject(new Error('sin conexión'));
          else if (fallo === '404') p.parte.resolve(new Response(null, { status: 404 }));
          else if (fallo === 'json incompleto') p.parte.resolve(new Response('{"text":'));
          else p.parte.resolve(Response.json(fallo === 'sin texto' ? {} : { text: '   ' }));
          await tick();
          if (avisoInicial) {
            expect(p.voces).toHaveLength(1);
            expect(p.texto('boton')).toContain('Interrumpir');
            p.finales.shift()?.();
          }
          if (leer) {
            expect(p.voces.at(-1)).toMatch(advertencia);
            p.finales.shift()?.();
          } else expect(p.voces).toEqual([]);
          expect(p.texto('estado')).toMatch(advertencia);
          expect(p.texto('chat')).toMatch(advertencia);
          expect(p.texto('boton')).toContain('Hablar');
          expect(p.document.getElementById('reintentar')?.hidden).toBe(true);
          expect(p.micro).toHaveBeenCalledOnce();
          expect(p.peticiones.mock.calls.map(([url]) => url)).toEqual([
            '/api/voz',
            '/api/voz/resto?id=local',
          ]);
          await p.nota();
          expect(p.texto('chat')).toContain('Turno nuevo.');
          expect(p.peticiones).toHaveBeenCalledTimes(3);
          if (leer) expect(p.voces.at(-1)).toBe('Turno nuevo.');
        },
      );
    }
  },
);
