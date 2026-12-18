import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chatKey } from '../src/channels/types.js';
import { VOICE_PREFIX, voiceInbound, voiceSideInbound } from '../src/daemon/voice-turn.js';
import {
  ConversationSession,
  isStopThinkingPhrase,
  SAMPLE_RATE,
} from '../src/voice/conversation.js';

/** Chunks de 100 ms: el reloj es el audio alimentado, no el de pared. */
const CHUNK = SAMPLE_RATE / 10;
const voice = (): Float32Array => {
  const out = new Float32Array(CHUNK);
  for (let i = 0; i < CHUNK; i++) out[i] = Math.sin((i * 2 * Math.PI * 220) / SAMPLE_RATE) * 0.2;
  return out;
};
const quiet = (): Float32Array => new Float32Array(CHUNK);
const feedN = (s: ConversationSession, make: () => Float32Array, n: number): void => {
  for (let i = 0; i < n; i++) s.feed(make());
};
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await tick();
};
/** Una frase completa: 0,5 s de voz y 1,2 s de silencio (cierra la frase). */
const sayPhrase = (s: ConversationSession): void => {
  feedN(s, voice, 5);
  feedN(s, quiet, 12);
};

function build(
  over: {
    transcribe?: string;
    steer?: boolean;
    steerResult?: boolean;
    gate?: () => Promise<boolean>;
    transcribeImpl?: () => Promise<string>;
  } = {},
) {
  const steered: string[] = [];
  const stops: number[] = [];
  const transcribed: number[] = [];
  const utterances: string[] = [];
  let release: () => void = () => {};
  const session = new ConversationSession({
    tailMs: 0,
    bargeIn: 'off',
    speakerGate: over.gate,
    transcriber: async () => {
      transcribed.push(1);
      return over.transcribeImpl
        ? over.transcribeImpl()
        : (over.transcribe ?? 'usa los datos de mayo');
    },
    onUtterance: (t) => {
      utterances.push(t);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    onClose: () => {},
    ...(over.steer === false
      ? {}
      : {
          onSteer: (t: string) => {
            steered.push(t);
            return over.steerResult ?? true;
          },
          onStop: () => {
            stops.push(1);
          },
        }),
  });
  return { session, steered, stops, transcribed, utterances, finishTurn: () => release() };
}

/** Deja la sesión en 'respondiendo' (el agente está pensando). */
async function thinking(h: ReturnType<typeof build>): Promise<void> {
  void h.session.submit('hazme un informe de ventas');
  await settle();
  expect(h.session.state()).toBe('respondiendo');
}

describe('hablar mientras el agente piensa', () => {
  it('lo dicho mientras piensa corrige el turno en curso y no abre otro', async () => {
    const h = build();
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    expect(h.steered).toEqual(['usa los datos de mayo']);
    expect(h.utterances).toEqual(['hazme un informe de ventas']);
    expect(h.session.state()).toBe('respondiendo');
    h.finishTurn();
    await settle();
    expect(h.session.state()).toBe('escuchando');
  });

  it('una orden exacta de parar aborta el turno y no se envía como corrección', async () => {
    const h = build({ transcribe: 'Vale, para ya.' });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    expect(h.stops).toEqual([1]);
    expect(h.steered).toEqual([]);
  });

  it('"para" dentro de una frase es una corrección, no una orden de parar', async () => {
    const h = build({ transcribe: 'para el informe usa solo mayo' });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    expect(h.stops).toEqual([]);
    expect(h.steered).toEqual(['para el informe usa solo mayo']);
  });

  it('sin onSteer el audio mientras piensa se descarta como antes (ni se transcribe)', async () => {
    const h = build({ steer: false });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    expect(h.transcribed).toEqual([]);
    expect(h.steered).toEqual([]);
  });

  it('ruido o muletillas transcritas no corrigen nada', async () => {
    const h = build({ transcribe: 'mm' });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    expect(h.transcribed.length).toBe(1);
    expect(h.steered).toEqual([]);
    expect(h.stops).toEqual([]);
  });

  it('un clic corto no llega a transcribirse', async () => {
    const h = build();
    await thinking(h);
    feedN(h.session, voice, 2);
    feedN(h.session, quiet, 12);
    await settle();
    expect(h.transcribed).toEqual([]);
  });

  it('una voz no enrolada no corrige ni para el turno (ni se transcribe)', async () => {
    const h = build({ gate: async () => false, transcribe: 'para' });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    expect(h.transcribed).toEqual([]);
    expect(h.steered).toEqual([]);
    expect(h.stops).toEqual([]);
  });

  it('si la verificación de voz falla, se descarta (falla cerrado)', async () => {
    const h = build({
      gate: async () => {
        throw new Error('modelo no cargado');
      },
    });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    expect(h.steered).toEqual([]);
  });

  it('si el turno termina antes de acabar de transcribir, la frase se descarta', async () => {
    let finishTranscribe: (t: string) => void = () => {};
    const h = build({
      transcribeImpl: () =>
        new Promise<string>((resolve) => {
          finishTranscribe = resolve;
        }),
    });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    h.finishTurn();
    await settle();
    expect(h.session.state()).toBe('escuchando');
    finishTranscribe('usa los datos de mayo');
    await settle();
    expect(h.steered).toEqual([]);
  });

  it('si la sesión se cierra mientras se transcribe, la frase se descarta', async () => {
    let finishTranscribe: (t: string) => void = () => {};
    const h = build({
      transcribeImpl: () =>
        new Promise<string>((resolve) => {
          finishTranscribe = resolve;
        }),
    });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    h.session.close('cierre');
    finishTranscribe('usa los datos de mayo');
    await settle();
    expect(h.steered).toEqual([]);
  });

  it('una frase de un turno anterior no corrige el turno nuevo', async () => {
    let finishTranscribe: (t: string) => void = () => {};
    const h = build({
      transcribeImpl: () =>
        new Promise<string>((resolve) => {
          finishTranscribe = resolve;
        }),
    });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    h.finishTurn();
    await settle();
    void h.session.submit('otra cosa distinta');
    await settle();
    expect(h.session.state()).toBe('respondiendo');
    finishTranscribe('usa los datos de mayo');
    await settle();
    expect(h.steered).toEqual([]);
  });

  it('si no hay turno que la reciba (onSteer false), no se convierte en una petición nueva', async () => {
    const h = build({ steerResult: false });
    await thinking(h);
    sayPhrase(h.session);
    await settle();
    expect(h.steered.length).toBe(1);
    expect(h.utterances).toEqual(['hazme un informe de ventas']);
    expect(h.session.state()).toBe('respondiendo');
  });

  it('el audio mientras piensa no cuenta como inactividad ni cierra la sesión', async () => {
    const h = build({ transcribe: 'mm' });
    await thinking(h);
    // 60 s de silencio con el agente pensando: más que idleMs (45 s).
    for (let i = 0; i < 600; i++) h.session.feed(quiet());
    await settle();
    expect(h.session.state()).toBe('respondiendo');
  });
});

describe('isStopThinkingPhrase', () => {
  it('solo frases exactas', () => {
    for (const t of ['para', 'Para ya.', 'cancela', 'Olvídalo', 'espera', 'vale, detente'])
      expect(isStopThinkingPhrase(t)).toBe(true);
    for (const t of ['para el informe usa mayo', 'no pares', 'cancela la reunión de mañana', ''])
      expect(isStopThinkingPhrase(t)).toBe(false);
  });
});

describe('cableado de voz mientras piensa', () => {
  it('voiceSideInbound usa la misma clave de chat que un turno de voz y marca el texto como dicho', () => {
    const chat = { chatId: '123', threadId: undefined };
    const side = voiceSideInbound('bot', chat, 'usa mayo');
    expect(side.chatKey).toBe(chatKey(voiceInbound('bot', chat, 'otra', 7)));
    expect(side.text).toBe(`${VOICE_PREFIX} usa mayo`);
  });

  it('voz-wake.ts pasa onSteer con steerChat y onStop con cmdStop', () => {
    const vozWake = readFileSync(new URL('../src/daemon/voz-wake.ts', import.meta.url), 'utf8');
    expect(vozWake).toMatch(/onSteer: \(heard\): boolean =>/);
    expect(vozWake).toMatch(/steerChat\(threads\.values\(\), side\.chatKey, side\.text\)/);
    expect(vozWake).toMatch(/cmdStop\(voiceSideInbound\(/);
  });
});
