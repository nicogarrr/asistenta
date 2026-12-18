/**
 * OpenRouter STT tras pausa (update Stardive 0.1.0-beta.1), sin red ni clave.
 *
 * Se fija: doble llave apagada por defecto, puente móvil = Whisper local,
 * modelo validado contra la lista tras pausa (nunca live), formato wav/mp3
 * solamente y contrato POST {model, input_audio} -> {text}.
 */
import { describe, expect, it } from 'vitest';
import {
  createOpenRouterStt,
  OPENROUTER_STT_DEFAULT_MODEL,
  OPENROUTER_STT_URL,
  openRouterSttFormato,
  openRouterSttHabilitado,
  openRouterSttModelo,
} from '../src/voice/openrouter-stt.js';

describe('openRouterSttHabilitado: doble llave, apagado por defecto', () => {
  it('sin flag exacto o sin clave, Whisper de siempre', () => {
    expect(openRouterSttHabilitado({})).toBe(false);
    expect(openRouterSttHabilitado({ PA_STT_OPENROUTER: '1' })).toBe(false);
    expect(openRouterSttHabilitado({ OPENROUTER_API_KEY: 'k' })).toBe(false);
    expect(openRouterSttHabilitado({ PA_STT_OPENROUTER: 'true', OPENROUTER_API_KEY: 'k' })).toBe(
      false,
    );
    expect(openRouterSttHabilitado({ PA_STT_OPENROUTER: '1', OPENROUTER_API_KEY: '  ' })).toBe(
      false,
    );
  });

  it('con puente móvil manda Whisper local aunque haya clave', () => {
    expect(
      openRouterSttHabilitado({
        PA_MOVIL_PUENTE: '1',
        PA_STT_OPENROUTER: '1',
        OPENROUTER_API_KEY: 'k',
      }),
    ).toBe(false);
  });

  it('flag exacto 1 y clave presente: encendido', () => {
    expect(openRouterSttHabilitado({ PA_STT_OPENROUTER: '1', OPENROUTER_API_KEY: 'k' })).toBe(true);
  });
});

describe('openRouterSttModelo', () => {
  it('por defecto Whisper Turbo; admitidos tras pausa pasan', () => {
    expect(openRouterSttModelo({})).toBe(OPENROUTER_STT_DEFAULT_MODEL);
    expect(openRouterSttModelo({ PA_STT_OPENROUTER_MODEL: 'deepgram/nova-3' })).toBe(
      'deepgram/nova-3',
    );
  });

  it('un modelo live o desconocido no se manda a ciegas', () => {
    expect(openRouterSttModelo({ PA_STT_OPENROUTER_MODEL: 'elevenlabs/scribe-v3-live' })).toBe(
      OPENROUTER_STT_DEFAULT_MODEL,
    );
    expect(openRouterSttModelo({ PA_STT_OPENROUTER_MODEL: 'lo/que-sea' })).toBe(
      OPENROUTER_STT_DEFAULT_MODEL,
    );
  });
});

describe('openRouterSttFormato', () => {
  it('wav y mp3 sí; ogg/opus y desconocidos no se fingen', () => {
    expect(openRouterSttFormato('audio/wav')).toBe('wav');
    expect(openRouterSttFormato('audio/x-wav; codecs=1')).toBe('wav');
    expect(openRouterSttFormato('audio/mpeg')).toBe('mp3');
    expect(openRouterSttFormato('audio/ogg')).toBeNull();
    expect(openRouterSttFormato(undefined)).toBeNull();
  });
});

describe('createOpenRouterStt', () => {
  it('POST con modelo y audio base64, devuelve el texto', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    const fetchFn = (async (url: string, init: RequestInit) => {
      seenUrl = url;
      seenInit = init;
      return new Response(JSON.stringify({ text: ' abre Mapas ' }), { status: 200 });
    }) as typeof fetch;
    const stt = createOpenRouterStt({ apiKey: 'k', fetchFn });
    const result = await stt.transcribe(Buffer.from('audio'), { mimeType: 'audio/wav' });
    expect(result.text).toBe('abre Mapas');
    expect(seenUrl).toBe(OPENROUTER_STT_URL);
    const body = JSON.parse(String(seenInit?.body)) as {
      model: string;
      input_audio: { format: string; data: string };
    };
    expect(body.model).toBe(OPENROUTER_STT_DEFAULT_MODEL);
    expect(body.input_audio.format).toBe('wav');
    expect(Buffer.from(body.input_audio.data, 'base64').toString()).toBe('audio');
    expect((seenInit?.headers as Record<string, string>).Authorization).toBe('Bearer k');
  });

  it('HTTP de error y texto vacío lanzan para caer a Whisper', async () => {
    const httpFail = createOpenRouterStt({
      apiKey: 'k',
      fetchFn: (async () => new Response('no', { status: 403 })) as typeof fetch,
    });
    await expect(httpFail.transcribe(Buffer.from('a'), { mimeType: 'audio/mp3' })).rejects.toThrow(
      'HTTP 403',
    );
    const empty = createOpenRouterStt({
      apiKey: 'k',
      fetchFn: (async () =>
        new Response(JSON.stringify({ text: ' ' }), { status: 200 })) as typeof fetch,
    });
    await expect(empty.transcribe(Buffer.from('a'), { mimeType: 'audio/wav' })).rejects.toThrow(
      'vacía',
    );
  });

  it('formato no admitido no gasta llamada', async () => {
    let called = false;
    const stt = createOpenRouterStt({
      apiKey: 'k',
      fetchFn: (async () => {
        called = true;
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    await expect(stt.transcribe(Buffer.from('a'), { mimeType: 'audio/ogg' })).rejects.toThrow(
      'Whisper local',
    );
    expect(called).toBe(false);
  });
});
