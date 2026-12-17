import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { renderVozPage } from '../src/webui/voz-page.js';
import { type EventoVoz, turnoVoz } from '../src/webui/voz-turno.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const mp3 = { data: 'YQ==', mime: 'audio/mpeg' };
function flujo(eventos: unknown[], corte = false) {
  const cuerpo =
    eventos.map((e) => `${JSON.stringify(e)}\n`).join('') + (corte ? '{"tipo":"fin","te' : '');
  return new Response(cuerpo, { headers: { 'content-type': 'application/x-ndjson' } });
}
const sigue = (audio?: typeof mp3) =>
  flujo([
    { tipo: 'frase', texto: 'Turno nuevo.', audio },
    { tipo: 'fin', text: 'Turno nuevo.' },
  ]);

// Cliente real y doble local del dispositivo. El TTS no acaba hasta que lo hacemos
// explícitamente: cancelar en el navegador no garantiza onend, y puede llegar tarde.
function pagina(respuesta: Response, manos = false, leer = true) {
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
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['nota']) });
        this.onstop?.();
      });
    }
  }
  class SpeechSynthesisUtterance {
    text: string;
    onend?: () => void;
    constructor(t: string) {
      this.text = t;
    }
  }
  const voces: SpeechSynthesisUtterance[] = [];
  const speechSynthesis = {
    cancel: vi.fn(),
    speak: (u: SpeechSynthesisUtterance) => voces.push(u),
  };
  const finales: (() => void)[] = [];
  const inicios: ReturnType<typeof Promise.withResolvers<void>>[] = [];
  const pausas = vi.fn();
  const revocar = vi.fn();
  class Audio {
    onended?: () => void;
    pause = pausas;
    play() {
      if (!this.onended) return Promise.resolve();
      finales.push(this.onended);
      const inicio = Promise.withResolvers<void>();
      inicios.push(inicio);
      return inicio.promise;
    }
    removeAttribute() {}
    load() {}
  }
  const micro = vi.fn(async () => ({ getTracks: () => [] }));
  const pedir = vi.fn<typeof fetch>().mockResolvedValueOnce(respuesta);
  runInNewContext(script, {
    document,
    window: { MediaRecorder, TextDecoder, speechSynthesis, addEventListener: () => {} },
    MediaRecorder,
    speechSynthesis,
    SpeechSynthesisUtterance,
    Audio,
    TextDecoder,
    URLSearchParams,
    AbortController,
    Blob,
    atob,
    URL: { createObjectURL: () => `blob:${finales.length}`, revokeObjectURL: revocar },
    fetch: pedir,
    location: { hash: '' },
    localStorage: {
      getItem: (k: string) =>
        k.endsWith('token')
          ? 'prueba'
          : (k.endsWith('manos') && manos) || (k.endsWith('leer') && leer)
            ? '1'
            : '0',
    },
    navigator: { mediaDevices: { getUserMedia: micro } },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  const click = async (id = 'boton') => {
    document.getElementById(id)?.click();
    await tick();
  };
  const nota = async () => {
    await click();
    await click();
  };
  return {
    micro,
    pedir,
    click,
    nota,
    voces,
    finales,
    inicios,
    pausas,
    revocar,
    boton: document.getElementById('boton'),
    reintentar: document.getElementById('reintentar'),
  };
}
async function vacio(modo: 'json' | 'flujo') {
  const eventos: EventoVoz[] = [];
  const chat = vi.fn(async () => ({ text: 'No debe llegar al agente.' }));
  await turnoVoz(
    Buffer.alloc(10),
    'audio/wav',
    { transcribe: async () => '  ', chat },
    (e) => eventos.push(e),
    { inicio: Date.now(), recibirMs: 0 },
    modo,
  );
  expect(chat).not.toHaveBeenCalled();
  const fin = eventos.find((e) => e.tipo === 'fin');
  expect(fin?.fallo).toBe('oir');
  return modo === 'json' ? Response.json({ fallo: fin?.fallo, text: fin?.text }) : flujo(eventos);
}

// 3 tipos de fallo × 2 modos del micro × 2 voces de origen × 2 voces de destino
// × 4 órdenes del callback antiguo, incluido el caso de que nunca llegue.
function* reintentos() {
  for (const fallo of ['corte', 'flujo', 'json'])
    for (const manos of [false, true])
      for (const origen of ['PC', 'móvil'])
        for (const destino of ['PC', 'móvil'])
          for (const fin of ['antes', 'nunca', 'durante', 'después'])
            yield { fallo, manos, origen, destino, fin };
}
function respuestaFallida(fallo: string, origen: string) {
  const audio = origen === 'PC' ? mp3 : undefined;
  const texto = 'No te he entendido.';
  const frase = { tipo: 'frase', texto, audio };
  if (fallo === 'corte') return flujo([frase, { tipo: 'frase', texto: 'Descartada.' }], true);
  const fin = { fallo: 'oir', text: texto };
  return fallo === 'json'
    ? Response.json({ ...fin, audio })
    : flujo([frase, { tipo: 'fin', ...fin }]);
}

describe('/voz: recuperar la conversación tras una respuesta fallida', () => {
  it.each([...reintentos()])(
    '$fallo, manos=$manos, $origen → $destino, fin anterior: $fin',
    async ({ fallo, manos, origen, destino, fin }) => {
      const p = pagina(respuestaFallida(fallo, origen), manos);
      p.pedir.mockResolvedValueOnce(sigue(destino === 'PC' ? mp3 : undefined));
      await p.nota();
      const voces = p.voces.slice(),
        clips = p.finales.slice();
      const cerrarAnterior = async () => {
        for (const v of voces) v.onend?.();
        for (const f of clips) f();
        await tick();
      };
      if (fin === 'antes') await cerrarAnterior();
      expect(p.pedir).toHaveBeenCalledTimes(1);
      if (fallo === 'corte') {
        expect(p.reintentar?.hidden).toBe(true);
        await p.click('reintentar');
        await cerrarAnterior();
        expect(p.pedir).toHaveBeenCalledTimes(1);
        expect(p.micro).toHaveBeenCalledTimes(1);
        expect(p.voces.map((u) => u.text).join(' ')).toContain(
          'No he podido confirmar el resultado',
        );
        expect(p.voces.map((u) => u.text)).not.toContain('Descartada.');
        return;
      }
      expect(p.reintentar?.hidden).toBe(false);
      await p.click('reintentar');
      if (fin === 'durante') await cerrarAnterior();
      expect(p.pedir).toHaveBeenCalledTimes(2);
      expect(p.pedir.mock.calls[0]?.[1]?.body).toBe(p.pedir.mock.calls[1]?.[1]?.body);
      expect(p.micro).toHaveBeenCalledTimes(1);
      expect(p.boton?.textContent).toContain('Interrumpir');
      const nuevas = p.voces.slice(voces.length),
        nuevos = p.finales.slice(clips.length);
      expect(nuevas.map((u) => u.text)).toEqual(destino === 'PC' ? [] : ['Turno nuevo.']);
      expect(nuevos).toHaveLength(destino === 'PC' ? 1 : 0);
      nuevas[0]?.onend?.();
      nuevos[0]?.();
      await tick();
      if (fin === 'después') await cerrarAnterior();
      expect(p.voces.map((u) => u.text)).not.toContain('Descartada.');
      expect(p.micro).toHaveBeenCalledTimes(manos ? 2 : 1);
      expect(p.boton?.textContent).toContain(manos ? 'Enviar' : 'Hablar');
      expect(p.reintentar?.hidden).toBe(true);
    },
  );

  it('un corte libera el audio del PC; su onended tardío no revoca el blob siguiente', async () => {
    const p = pagina(flujo([{ tipo: 'frase', texto: 'Primera.', audio: mp3 }], true));
    p.pedir.mockResolvedValueOnce(sigue(mp3));
    await p.nota();
    expect(p.pausas).toHaveBeenCalled();
    expect(p.revocar.mock.calls).toEqual([['blob:0']]);
    expect(p.reintentar?.hidden).toBe(true);
    p.voces.at(-1)?.onend?.();
    await p.nota(); // otra nota manual, no un reenvío del POST truncado
    expect(p.pedir.mock.calls[0]?.[1]?.body).not.toBe(p.pedir.mock.calls[1]?.[1]?.body);
    expect(p.finales).toHaveLength(2);
    p.inicios[0]?.reject(new Error('play interrumpido'));
    await tick();
    p.finales[0]?.();
    expect(p.revocar.mock.calls).toEqual([['blob:0']]);
    expect(p.boton?.textContent).toContain('Interrumpir');
    p.finales[1]?.();
    expect(p.revocar.mock.calls).toEqual([['blob:0'], ['blob:1']]);
    expect(p.boton?.textContent).toContain('Hablar');
  });

  it('si el PC no puede reproducir la frase actual, usa una vez la voz del móvil', async () => {
    const p = pagina(sigue(mp3));
    await p.nota();
    p.inicios[0]?.reject(new Error('audio no admitido'));
    await tick();
    p.finales[0]?.();
    expect(p.voces.map((u) => u.text)).toEqual(['Turno nuevo.']);
    p.voces[0]?.onend?.();
    expect(p.boton?.textContent).toContain('Hablar');
  });

  it.each([
    ['json', true],
    ['json', false],
    ['flujo', true],
    ['flujo', false],
  ] as const)(
    '%s, leer=%s: tras STT vacío no se reabre el micro en manos libres ni se reenvía sola la nota',
    async (modo, leer) => {
      const p = pagina(await vacio(modo), true, leer);
      await p.nota();
      expect(p.voces).toHaveLength(leer ? 1 : 0);
      p.voces[0]?.onend?.();
      await tick();
      expect(p.micro).toHaveBeenCalledTimes(1);
      expect(p.pedir).toHaveBeenCalledTimes(1);
      expect(p.boton?.textContent).toContain('Hablar');
      expect(p.reintentar?.hidden).toBe(false);
    },
  );

  it.each(['json', 'flujo'])(
    '%s: manos libres sigue escuchando después de una respuesta correcta',
    async (modo) => {
      const p = pagina(modo === 'json' ? Response.json({ text: 'Turno nuevo.' }) : sigue(), true);
      await p.nota();
      expect(p.micro).toHaveBeenCalledTimes(1);
      p.voces[0]?.onend?.();
      await tick();
      expect(p.micro).toHaveBeenCalledTimes(2);
      expect(p.boton?.textContent).toContain('Enviar');
      expect(p.reintentar?.hidden).toBe(true);
    },
  );

  it('una nueva grabación retira el reintento anterior sin volver a enviar la nota', async () => {
    const p = pagina(await vacio('flujo'));
    await p.nota();
    p.voces.at(-1)?.onend?.();
    expect(p.reintentar?.hidden).toBe(false);
    await p.click();
    expect(p.boton?.textContent).toContain('Enviar');
    expect(p.reintentar?.hidden).toBe(true);
    await p.click('reintentar');
    expect(p.pedir).toHaveBeenCalledTimes(1);
  });
});
