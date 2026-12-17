import { describe, expect, it, vi } from 'vitest';
import { ConversationSession, SAMPLE_RATE, type SpeakControl } from '../src/voice/conversation.js';

// Reloj de audio: cada bloque son 100 ms. La voz, el eco y el silencio son
// distinguibles en el PCM que reciben la puerta de hablante y el transcriptor.
const bloque = SAMPLE_RATE / 10;
const voz = new Float32Array(bloque).fill(0.6);
const eco = new Float32Array(bloque).fill(0.12);
const silencio = new Float32Array(bloque);

function dar(s: ConversationSession, pcm: Float32Array, veces: number) {
  for (let i = 0; i < veces; i++) s.feed(pcm);
}

const terminar = () => new Promise<void>((resolve) => setImmediate(resolve));

function banco(
  modo: 'altavoces' | 'auriculares',
  {
    autorizar = true,
    frase = 'baja una pantalla',
    maxUtteranceMs = 30_000,
    minVoicedMs = 300,
  } = {},
) {
  const vad = Promise.withResolvers<number>();
  const otroVad = Promise.withResolvers<number>();
  let detector = 0;
  const speakerGate = vi.fn(async (_: Float32Array) => autorizar);
  const transcriber = vi.fn(async (_: Float32Array) => frase);
  const onUtterance = vi.fn(async (_: string) => {});
  const stop = vi.fn();
  const s = new ConversationSession({
    bargeIn: modo,
    bargeVad: () => (detector++ === 0 ? vad.promise : otroVad.promise),
    maxUtteranceMs,
    minVoicedMs,
    speakerGate,
    transcriber,
    onUtterance,
    onClose: () => {},
  });
  const control = Promise.withResolvers<SpeakControl>();
  const audio = Promise.withResolvers<void>();
  const hablando = s.speak(
    async (ctl) => {
      control.resolve(ctl);
      await audio.promise;
    },
    { stop, text: 'Hay tres tareas pendientes' },
  );
  if (modo === 'altavoces') dar(s, eco, 5);
  dar(s, voz, modo === 'altavoces' ? 4 : 3);
  return { s, vad, otroVad, speakerGate, transcriber, onUtterance, stop, control, audio, hablando };
}

describe('la orden que interrumpe no se pierde durante el chequeo VAD', () => {
  for (const modo of ['altavoces', 'auriculares'] as const) {
    it.each([1, 5, 9, 12])(`${modo}: %i bloques de silencio al confirmar`, async (n) => {
      const h = banco(modo);
      dar(h.s, silencio, n);
      expect(h.stop).not.toHaveBeenCalled();
      expect(h.speakerGate).not.toHaveBeenCalled();
      h.vad.resolve(0.98);
      await terminar();
      expect(h.stop).toHaveBeenCalledOnce();
      expect((await h.control.promise).signal.aborted).toBe(true);
      h.audio.resolve();
      expect(await h.hablando).toBe('interrumpido');
      if (n < 9) {
        dar(h.s, silencio, 8 - n);
        expect(h.transcriber).not.toHaveBeenCalled();
        h.s.feed(silencio);
        await terminar();
      }
      expect(h.speakerGate).toHaveBeenCalledOnce();
      const pcm = h.speakerGate.mock.calls[0]?.[0];
      // Ni perder el principio ni incorporar una segunda frase tras 900 ms de silencio.
      const duracion = modo === 'altavoces' ? 4 : 3;
      expect(pcm?.filter((v) => v > 0.5).length).toBe(duracion * bloque);
      expect(pcm?.slice(-9 * bloque).every((v) => v === 0)).toBe(true);
      expect(pcm?.at(-9 * bloque - 1)).toBeGreaterThan(0.5);
      expect(h.transcriber).toHaveBeenCalledOnce();
      expect(h.transcriber.mock.calls[0]?.[0]).toBe(pcm);
      expect(h.onUtterance).toHaveBeenCalledExactlyOnceWith('baja una pantalla');
      expect(h.s.stats()).toMatchObject({ bargeTrue: 1, bargePending: 0, bargeUnclassified: 0 });
    });
  }

  it('conserva también la continuación, sin contar dos veces el silencio intermedio', async () => {
    const h = banco('auriculares');
    dar(h.s, silencio, 2);
    dar(h.s, voz, 8);
    h.vad.resolve(0.98);
    await terminar();
    h.audio.resolve();
    await h.hablando;
    dar(h.s, silencio, 8);
    expect(h.transcriber).not.toHaveBeenCalled();
    h.s.feed(silencio);
    await terminar();
    const pcm = h.transcriber.mock.calls[0]?.[0];
    expect(pcm?.filter((v) => v > 0.5).length).toBe(11 * bloque);
    expect(h.onUtterance).toHaveBeenCalledOnce();
  });

  it('el techo de la frase sigue limitando la captura aunque el VAD vaya tarde', async () => {
    const h = banco('auriculares', { maxUtteranceMs: 600 });
    dar(h.s, voz, 24);
    h.vad.resolve(0.98);
    await terminar();
    h.audio.resolve();
    await h.hablando;
    expect(h.transcriber.mock.calls[0]?.[0].length).toBe(6 * bloque);
  });

  it('un rechazo del detector no corta, no transcribe y no siembra el siguiente turno', async () => {
    const h = banco('auriculares');
    dar(h.s, silencio, 12);
    h.vad.resolve(0.01);
    await terminar();
    h.audio.resolve();
    expect(await h.hablando).toBe('fin');
    dar(h.s, silencio, 20);
    expect(h.stop).not.toHaveBeenCalled();
    expect(h.speakerGate).not.toHaveBeenCalled();
    expect(h.s.stats()).toMatchObject({ bargeIns: 0, bargeVadRejected: 1 });
  });

  it('no se salta la puerta de hablante al confirmar con el silencio ya completo', async () => {
    const h = banco('auriculares', { autorizar: false });
    dar(h.s, silencio, 10);
    h.vad.resolve(0.98);
    await terminar();
    h.audio.resolve();
    await h.hablando;
    expect(h.speakerGate).toHaveBeenCalledOnce();
    expect(h.transcriber).not.toHaveBeenCalled();
    expect(h.onUtterance).not.toHaveBeenCalled();
    expect(h.s.stats()).toMatchObject({ bargeUnclassified: 1, bargePending: 0 });
  });

  it('«para» con VAD tardío cierra; no se convierte en una orden del agente', async () => {
    const h = banco('auriculares', { frase: 'Para.' });
    dar(h.s, silencio, 9);
    h.vad.resolve(0.98);
    await terminar();
    h.audio.resolve();
    expect(await h.hablando).toBe('interrumpido');
    expect(h.s.state()).toBe('cerrada');
    expect(h.onUtterance).not.toHaveBeenCalled();
  });

  it('la limpieza tardía de A no puede quitarle a B su control de corte', async () => {
    const h = banco('auriculares');
    h.vad.resolve(0.98);
    await terminar();
    dar(h.s, silencio, 9);
    await terminar();
    const segundo = Promise.withResolvers<void>();
    const stopB = vi.fn();
    const b = h.s.speak(() => segundo.promise, { stop: stopB });
    dar(h.s, voz, 3);
    h.audio.resolve();
    expect(await h.hablando).toBe('interrumpido');
    expect((await h.control.promise).interrupted()).toBe(true);
    h.otroVad.resolve(0.98);
    await terminar();
    segundo.resolve();
    expect(await b).toBe('interrumpido');
    expect(stopB).toHaveBeenCalledOnce();
    h.s.close('apagado');
  });

  it('el eco de los altavoces no completa la duración mínima de voz', async () => {
    const h = banco('altavoces', { minVoicedMs: 500 });
    dar(h.s, eco, 9);
    h.vad.resolve(0.98);
    await terminar();
    h.audio.resolve();
    await h.hablando;
    expect(h.speakerGate).not.toHaveBeenCalled();
    expect(h.s.stats()).toMatchObject({ bargeUnclassified: 1, bargePending: 0 });
  });

  it('ni un segundo hablante ni otra orden se concatenan al terminar el silencio', async () => {
    const h = banco('auriculares');
    dar(h.s, silencio, 9);
    dar(h.s, voz, 4);
    h.vad.resolve(0.98);
    await terminar();
    h.audio.resolve();
    await h.hablando;
    expect(h.transcriber.mock.calls[0]?.[0].length).toBe(12 * bloque);
    expect(h.onUtterance).toHaveBeenCalledOnce();
  });

  it('apagar al abortar el altavoz no reabre la sesión ni arranca STT', async () => {
    const h = banco('auriculares');
    (await h.control.promise).signal.addEventListener('abort', () => h.s.close('apagado'));
    dar(h.s, silencio, 9);
    h.vad.resolve(0.98);
    await terminar();
    h.audio.resolve();
    await h.hablando;
    expect(h.s.state()).toBe('cerrada');
    expect(h.speakerGate).not.toHaveBeenCalled();
    expect(h.s.stats()).toMatchObject({ bargeUnclassified: 1, bargePending: 0 });
  });

  it('el error síncrono del detector usa el mismo fallback que su rechazo por error', async () => {
    const s = new ConversationSession({
      bargeIn: 'auriculares',
      bargeVad: () => {
        throw new Error('falló el modelo');
      },
      transcriber: async () => 'Para.',
      onUtterance: async () => {},
      onClose: () => {},
    });
    const audio = Promise.withResolvers<void>();
    const escucha = s.speak(() => audio.promise);
    dar(s, voz, 3);
    dar(s, silencio, 9);
    await terminar();
    audio.resolve();
    expect(await escucha).toBe('interrumpido');
    expect(s.state()).toBe('cerrada');
    expect(s.stats().lastError).toContain('falló el modelo');
  });
});
