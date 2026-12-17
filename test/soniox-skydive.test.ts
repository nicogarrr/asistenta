/**
 * Prueba «Skydive iPhone»: Soniox como oído, sin red ni clave real.
 *
 * Lo que se fija aquí: la doble llave (flag exacto + clave), que la clave
 * nunca viaja en el mensaje inicial, el ensamblado de tokens finales y que
 * el cliente manda configuración → audio en trozos → cierre vacío y devuelve
 * el texto final. El socket es falso e inyectado.
 */
import { describe, expect, it } from 'vitest';
import {
  assembleSonioxTokens,
  buildSonioxStart,
  createSonioxStt,
  SONIOX_RT_MODEL,
  SONIOX_RT_URL,
  type SonioxSocket,
  sonioxHabilitado,
} from '../src/voice/soniox.js';

describe('sonioxHabilitado: doble llave, apagado por defecto', () => {
  it('sin flag o sin clave, Whisper de siempre', () => {
    expect(sonioxHabilitado({})).toBe(false);
    expect(
      sonioxHabilitado({ PA_MOVIL_PUENTE: '1', PA_IPHONE_SKYDIVE: '1', SONIOX_API_KEY: 'k' }),
    ).toBe(false);
    expect(sonioxHabilitado({ PA_IPHONE_SKYDIVE: '1' })).toBe(false);
    expect(sonioxHabilitado({ SONIOX_API_KEY: 'k' })).toBe(false);
    expect(sonioxHabilitado({ PA_IPHONE_SKYDIVE: 'true', SONIOX_API_KEY: 'k' })).toBe(false);
    expect(sonioxHabilitado({ PA_IPHONE_SKYDIVE: ' 1', SONIOX_API_KEY: 'k' })).toBe(false);
    expect(sonioxHabilitado({ PA_IPHONE_SKYDIVE: '1', SONIOX_API_KEY: '  ' })).toBe(false);
  });

  it('flag exacto 1 y clave presente: encendido', () => {
    expect(sonioxHabilitado({ PA_IPHONE_SKYDIVE: '1', SONIOX_API_KEY: 'k' })).toBe(true);
  });
});

describe('buildSonioxStart', () => {
  it('modelo v6, es/en, endpointing de comandos y sin api_key en el mensaje', () => {
    const start = buildSonioxStart();
    expect(start.model).toBe(SONIOX_RT_MODEL);
    expect(start.audio_format).toBe('auto');
    expect(start.language_hints).toEqual(['es', 'en']);
    expect(start.enable_endpoint_detection).toBe(true);
    expect(start.max_endpoint_delay_ms).toBe(1000);
    expect('api_key' in start).toBe(false);
  });

  it('el delay se acota al rango que acepta Soniox (500–3000)', () => {
    expect(buildSonioxStart({ maxEndpointDelayMs: 10 }).max_endpoint_delay_ms).toBe(500);
    expect(buildSonioxStart({ maxEndpointDelayMs: 99_000 }).max_endpoint_delay_ms).toBe(3000);
  });

  it('los términos del dueño van como contexto, limpios', () => {
    expect(buildSonioxStart({ terms: [' GerarAI ', '', 'Nico'] }).context).toEqual({
      terms: ['GerarAI', 'Nico'],
    });
    expect('context' in buildSonioxStart({ terms: ['  '] })).toBe(false);
  });
});

describe('assembleSonioxTokens', () => {
  it('solo los finales forman el texto; <end> no es texto del dueño', () => {
    const out = assembleSonioxTokens([
      {
        tokens: [
          { text: 'Abre ', is_final: true, language: 'es' },
          { text: 'Whats', is_final: false },
        ],
      },
      {
        tokens: [
          { text: 'WhatsApp', is_final: true, language: 'es' },
          { text: '<end>', is_final: true },
        ],
        finished: true,
      },
    ]);
    expect(out.finalText).toBe('Abre WhatsApp');
    expect(out.provisionalText).toBe('Whats');
    expect(out.language).toBe('es');
  });

  it('respuestas sin tokens o con basura no rompen', () => {
    expect(assembleSonioxTokens([{}, { tokens: 'no' }, { tokens: [{ text: 3 }] }]).finalText).toBe(
      '',
    );
  });
});

/** Socket falso: graba lo enviado y contesta como Soniox al cerrar el audio. */
class FakeSocket implements SonioxSocket {
  sent: Array<string | Buffer> = [];
  closed = false;
  #handlers = new Map<string, Array<(arg: never) => void>>();

  on(event: string, cb: (arg: never) => void): void {
    this.#handlers.set(event, [...(this.#handlers.get(event) ?? []), cb]);
  }
  #emit(event: string, arg?: unknown): void {
    for (const cb of this.#handlers.get(event) ?? []) cb(arg as never);
  }
  send(data: string | Buffer): void {
    this.sent.push(data);
    if (data === '') {
      queueMicrotask(() => {
        this.#emit(
          'message',
          JSON.stringify({
            tokens: [
              { text: 'Pon música', is_final: true, language: 'es' },
              { text: '<end>', is_final: true },
            ],
          }),
        );
        this.#emit('message', JSON.stringify({ tokens: [], finished: true }));
      });
    }
  }
  close(): void {
    this.closed = true;
    this.#emit('close');
  }
  open(): void {
    this.#emit('open');
  }
}

describe('createSonioxStt', () => {
  it('configuración, audio en trozos y cierre vacío; devuelve el texto final', async () => {
    const socket = new FakeSocket();
    const seen: Array<{ url: string; apiKey: string }> = [];
    const stt = createSonioxStt({
      apiKey: 'clave-de-prueba',
      socketFactory: (url, apiKey) => {
        seen.push({ url, apiKey });
        queueMicrotask(() => socket.open());
        return socket;
      },
    });
    const audio = Buffer.alloc(70_000, 1);
    const result = await stt.transcribe(audio, { mimeType: 'audio/wav' });

    expect(seen).toEqual([{ url: SONIOX_RT_URL, apiKey: 'clave-de-prueba' }]);
    expect(result.text).toBe('Pon música');
    expect(result.language).toBe('es');
    // 1 configuración + 3 trozos (32 KiB) + cierre vacío, en ese orden.
    expect(socket.sent).toHaveLength(5);
    const config = JSON.parse(String(socket.sent[0])) as Record<string, unknown>;
    expect(config.model).toBe(SONIOX_RT_MODEL);
    expect('api_key' in config).toBe(false);
    expect(Buffer.concat(socket.sent.slice(1, 4) as Buffer[]).equals(audio)).toBe(true);
    expect(socket.sent[4]).toBe('');
    expect(socket.closed).toBe(true);
  });

  it('sin clave no abre socket y lo dice', async () => {
    const stt = createSonioxStt({
      apiKey: '',
      socketFactory: () => {
        throw new Error('no debería conectar');
      },
    });
    await expect(stt.transcribe(Buffer.alloc(10))).rejects.toThrow(/SONIOX_API_KEY/);
  });

  it('un cierre sin texto se propaga para caer a Whisper, no se finge silencio', async () => {
    const closing = new FakeSocket();
    const stt = createSonioxStt({
      apiKey: 'k',
      socketFactory: () => {
        queueMicrotask(() => closing.close());
        return closing;
      },
    });
    await expect(stt.transcribe(Buffer.alloc(10))).rejects.toThrow(/cerró sin transcribir/);
  });
});
