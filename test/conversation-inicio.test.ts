import { describe, expect, it, vi } from 'vitest';
import {
  type ConversationOptions,
  ConversationSession,
  SAMPLE_RATE,
} from '../src/voice/conversation.js';

// Bloques a 16 kHz, sin micro. El primer nivel es un marcador que no se repite
// en el resto de la orden. Comprobamos las muestras reales, no el texto del doble.
const bloque = (nivel: number, ms = 100) => new Float32Array((SAMPLE_RATE * ms) / 1000).fill(nivel);
function dar(s: ConversationSession, nivel: number, ms: number, paso = 100) {
  for (let t = 0; t < ms; t += paso) s.feed(bloque(nivel, Math.min(paso, ms - t)));
}
function inicial(s: ConversationSession, paso = 100) {
  dar(s, 0.31, 100, paso);
  dar(s, 0.02, 100, paso);
  dar(s, 0.24, 100, paso);
  dar(s, 0.01, 100, paso);
}
async function orden(s: ConversationSession, paso = 100) {
  dar(s, 0.11, 500, paso);
  dar(s, 0, 900, paso);
  await new Promise<void>((r) => setImmediate(r));
}
const marca = (audio?: Float32Array) => audio?.some((x) => x > 0.3);
function banco(opts: Partial<ConversationOptions> = {}) {
  const transcriber = vi.fn(async (_pcm: Float32Array) => 'baja una pantalla');
  const onUtterance = vi.fn(async () => {});
  const onClose = vi.fn();
  const s = new ConversationSession({ transcriber, onUtterance, onClose, ...opts });
  return { s, transcriber, onUtterance, onClose, pcm: (n = 0) => transcriber.mock.calls[n]?.[0] };
}

describe('Conversación del PC: inicio entrecortado', () => {
  it.each([20, 50, 100])(
    'con bloques de %i ms llega intacto a identificación y transcripción',
    async (paso) => {
      const gate = vi.fn(async (_pcm: Float32Array) => true);
      const a = banco({ speakerGate: gate });
      dar(a.s, 0, 900, paso);
      inicial(a.s, paso);
      await orden(a.s, paso);
      expect(gate).toHaveBeenCalledOnce();
      expect(gate.mock.calls[0]?.[0]).toBe(a.pcm());
      expect(a.pcm()?.filter((x) => x > 0.3)).toEqual(bloque(0.31));
      expect(a.pcm()?.filter((x) => x > 0.2 && x < 0.3)).toEqual(bloque(0.24));
      expect(a.onUtterance).toHaveBeenCalledOnce();
    },
  );

  it('respeta la pausa límite sin incluir una segunda frase', async () => {
    const a = banco();
    inicial(a.s);
    dar(a.s, 0, 200);
    await orden(a.s);
    expect(marca(a.pcm())).toBe(true);
    dar(a.s, 0, 800);
    await orden(a.s);
    expect(a.transcriber).toHaveBeenCalledTimes(2);
    expect(marca(a.pcm(1))).toBe(false);
  });

  it('el prefijo nunca suma para superar el mínimo de voz ni la activación', async () => {
    const a = banco();
    dar(a.s, 0, 500);
    for (let i = 0; i < 20; i++) inicial(a.s);
    dar(a.s, 0.12, 200);
    dar(a.s, 0, 1200);
    expect(a.transcriber).not.toHaveBeenCalled();
    expect(a.onUtterance).not.toHaveBeenCalled();
  });

  it('si el locutor inicial no pasa la verificación no se transcribe ni se filtra al turno siguiente', async () => {
    const gate = vi.fn(async (pcm: Float32Array) => !marca(pcm));
    const a = banco({ speakerGate: gate });
    inicial(a.s);
    await orden(a.s);
    expect(a.transcriber).not.toHaveBeenCalled();
    await orden(a.s);
    expect(gate).toHaveBeenCalledTimes(2);
    expect(a.transcriber).toHaveBeenCalledOnce();
    expect(marca(a.pcm())).toBe(false);
  });

  it('silencio, ruido de fondo y golpes aislados no crean una orden', async () => {
    const a = banco();
    let seed = 0x5eeda;
    for (let i = 0; i < 320; i++) {
      const fragmento = bloque(0);
      if (i % 5 !== 0)
        for (let j = 0; j < fragmento.length; j++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          fragmento[j] = (seed / 0x100000000 - 0.5) * (i % 3 === 0 ? 0.35 : 0.06);
        }
      a.s.feed(fragmento);
    }
    dar(a.s, 0, 1000);
    expect(a.transcriber).not.toHaveBeenCalled();
    expect(a.onUtterance).not.toHaveBeenCalled();
    expect(a.s.state()).toBe('escuchando');
  });

  it('un golpe aislado no alarga la entrada', async () => {
    const a = banco();
    dar(a.s, 0.31, 100);
    dar(a.s, 0, 300);
    await orden(a.s);
    expect(marca(a.pcm())).toBe(false);
  });

  it.each([0, 200, 300])(
    'no une intentos tras una pausa mayor que preRollMs=%i',
    async (preRollMs) => {
      const a = banco({ preRollMs });
      inicial(a.s);
      dar(a.s, 0, preRollMs);
      await orden(a.s);
      expect(marca(a.pcm())).toBe(false);
    },
  );

  it.each([1800, 30000])(
    'no altera el tope de %i ms ni retiene el inicio de una serie indefinida',
    async (maxUtteranceMs) => {
      const a = banco({ maxUtteranceMs });
      inicial(a.s);
      for (let i = 0; i < 60; i++) {
        dar(a.s, 0.12, 100);
        dar(a.s, 0.01, 100);
      }
      await orden(a.s);
      expect(a.transcriber).toHaveBeenCalledOnce();
      expect(marca(a.pcm())).toBe(false);
      // 300 ms normales + 500 ms de orden + 900 ms de silencio + hasta 1500 ms de prefijo.
      expect(a.pcm()?.length).toBeLessThanOrEqual(
        (SAMPLE_RATE * Math.min(3200, maxUtteranceMs)) / 1000,
      );
      expect(
        a
          .pcm()
          ?.slice((-900 * SAMPLE_RATE) / 1000)
          .every((v) => v === 0),
      ).toBe(true);
    },
  );

  it('una sesión cerrada no recibe ni presta audio a la siguiente', async () => {
    // Mismo contrato que onAudio del daemon: nada de la escucha de activación.
    let activa: ConversationSession | undefined;
    const onAudio = (pcm: Float32Array) => activa?.feed(pcm);
    onAudio(bloque(0.31, 500));
    const anterior = banco();
    activa = anterior.s;
    inicial(activa);
    activa.close('apagado');
    onAudio(bloque(0.31, 700));
    onAudio(bloque(0, 1000));
    activa = undefined;
    expect(anterior.transcriber).not.toHaveBeenCalled();
    onAudio(bloque(0.31, 500));
    const actual = banco();
    activa = actual.s;
    await orden(activa);
    expect(actual.transcriber).toHaveBeenCalledOnce();
    expect(marca(actual.pcm())).toBe(false);
  });

  it('no arrastra prefijo al apagar, al cambiar a texto ni durante el eco de su altavoz', async () => {
    const a = banco({ bargeIn: 'altavoces' });
    inicial(a.s);
    await a.s.submit('consulta mi agenda');
    dar(a.s, 0, 800);
    inicial(a.s);
    await a.s.speak(
      async () => {
        dar(a.s, 0.13, 500);
        dar(a.s, 0.14, 1200);
      },
      { text: 'Mañana tienes una reunión.' },
    );
    dar(a.s, 0.31, 800); // cola de eco al terminar la reproducción
    expect(a.s.stats().bargeIns).toBe(0);
    expect(a.transcriber).not.toHaveBeenCalled();
    await orden(a.s);
    expect(a.transcriber).toHaveBeenCalledOnce();
    expect(marca(a.pcm())).toBe(false);
  });

  it('cerrar mientras se verifica el locutor invalida el resultado pendiente', async () => {
    const paso = Promise.withResolvers<boolean>();
    const gate = vi.fn(() => paso.promise);
    const a = banco({ speakerGate: gate });
    inicial(a.s);
    await orden(a.s);
    expect(gate).toHaveBeenCalledOnce();
    a.s.close('apagado');
    a.s.close('apagado');
    paso.resolve(true);
    await new Promise<void>((r) => setImmediate(r));
    expect(a.onClose).toHaveBeenCalledOnce();
    expect(a.transcriber).not.toHaveBeenCalled();
    expect(a.onUtterance).not.toHaveBeenCalled();
    expect(a.s.state()).toBe('cerrada');
  });

  it('no conserva voz de una orden lateral mientras piensa', async () => {
    const pendiente = Promise.withResolvers<void>();
    const onSteer = vi.fn(async () => true);
    const a = banco({ onSteer, onUtterance: () => pendiente.promise });
    const turno = a.s.submit('abre el panel');
    inicial(a.s);
    await orden(a.s);
    expect(onSteer).toHaveBeenCalledOnce();
    expect(marca(a.pcm())).toBe(false);
    pendiente.resolve();
    await turno;
  });
});
