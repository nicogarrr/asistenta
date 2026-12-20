import { afterEach, describe, expect, it, vi } from 'vitest';
import { withVideoMark } from '../src/channels/telegram-video.js';
import { chatKey, type Inbound } from '../src/channels/types.js';
import { beginInbound } from '../src/daemon/inbound.js';
import { createRunTurn, type RunTurnDeps } from '../src/daemon/run-turn.js';
import type { Thread } from '../src/daemon/thread-tools.js';
import { pcmToWavPcm16 } from '../src/voice/audio.js';
import { SttError, SttSilence, transcribeVoiceNote } from '../src/voice/stt.js';

vi.mock('../src/voice/stt.js', async (original) => ({
  ...(await original<typeof import('../src/voice/stt.js')>()),
  transcribeVoiceNote: vi.fn(),
}));

vi.mock('../src/daemon/context-note.js', () => ({ buildContextNote: () => '' }));

const stt = vi.mocked(transcribeVoiceNote);
afterEach(() => {
  vi.useRealTimers();
  stt.mockReset();
});

function fixture() {
  const nota: Inbound = {
    channel: 'telegram',
    account: 'fixture',
    chatId: '7',
    userId: '7',
    text: '',
    authorised: true,
    messageId: '101',
    receivedAt: new Date().toISOString(),
    audioFileId: 'nota-ficticia',
    audioMimeType: 'audio/wav',
  };
  const wav = pcmToWavPcm16(
    Float32Array.from({ length: 1600 }, (_, i) => 0.1 * Math.sin(i / 6)),
    16000,
  );
  const thread = {
    key: chatKey(nota),
    name: 'main',
    generation: 0,
    active: false,
    gate: { clearTaint: vi.fn(), clearSession: vi.fn() },
  } as unknown as Thread;
  // Captura el prompt completo sin llamar a un proveedor ni enviar una respuesta guionizada.
  const agentRun = vi.fn(async (_prompt: string) => {
    thread.generation += 1;
    return null;
  });
  thread.agent = {
    run: agentRun,
    attachContext: vi.fn(),
    messages: [],
  } as unknown as Thread['agent'];
  const visible: string[] = [];
  const telegram = {
    account: nota.account,
    deleteMessage: vi.fn(async (_chatId: string, _id: string) => {}),
    editMessageText: vi.fn(async () => {}),
    action: vi.fn(async () => {}),
    downloadFile: vi.fn(async (): Promise<Buffer | null> => wav),
    send: vi.fn(async ({ text }: { text: string }) => {
      visible.push(text);
      return 'acuse';
    }),
  };
  const deps = {
    telegram,
    sessions: { begin: () => '', end: vi.fn() },
    threadInbound: new Map(),
    learnedRoutes: { match: () => null },
    messageThread: new Map(),
    inboundFor: () => nota,
    threads: new Map(),
    esHiloDueno: () => false,
    episodiosDelTurno: () => '',
    instincts: { scopes: () => [], rulesIn: () => [], suggestIn: () => [] },
    threadOutputs: { bind: vi.fn(), release: vi.fn() },
    turnWatchdog: { begin: vi.fn(), end: vi.fn() },
    autoRetries: { cancel: vi.fn(), schedule: vi.fn() },
    statusOn: new Map([[nota.chatId, false]]),
    vigilanteOwnerId: 7,
    baseExpertos: { nombres: () => [] },
    recall: { retain: vi.fn(), setTranscript: vi.fn() },
    docMemory: { indexTranscript: vi.fn() },
    atenderIntencionesDe: vi.fn(async () => false),
    // Fin del recorrido de prueba: no se llama a ningún dispositivo ni modelo.
    tvFastPath: vi.fn(async () => true),
    purchaseApprovals: { forgetThread: vi.fn() },
    say: vi.fn(async (_: Inbound, text: string) => {
      visible.push(text);
      return 'respuesta';
    }),
    retryButtons: () => [],
  };
  const run = createRunTurn(deps as unknown as RunTurnDeps);
  const entrada = {
    seen: new Map<string, number>(),
    log: { info: vi.fn(), warn: vi.fn() },
    emitMessageTrigger: vi.fn(async () => {}),
    setLastChat: vi.fn(),
    recordAudio: vi.fn(),
  };
  const recibir = async (mensaje = nota) => {
    if (beginInbound(mensaje, chatKey(mensaje), entrada))
      await run(thread, mensaje, mensaje.text, {});
  };
  return { nota, thread, wav, telegram, deps, visible, recibir, run, agentRun };
}

describe('cancelación desde el panel de voz', () => {
  it.each(['petición', 'generación'] as const)(
    'no arranca si cambia la %s durante la preparación',
    async (motivo) => {
      const f = fixture();
      const corte = new AbortController();
      const out = { signal: corte.signal, answer: vi.fn(), note: vi.fn() };
      vi.mocked(f.thread.agent.attachContext).mockImplementationOnce(() => {
        if (motivo === 'petición') corte.abort();
        else f.thread.generation++;
      });
      const nota = { ...f.nota, audioFileId: undefined, text: 'desliza la pantalla' };
      await f.run(f.thread, nota, nota.text, { panel: true, out });
      expect(f.thread.agent.attachContext).toHaveBeenCalled();
      expect(f.agentRun).not.toHaveBeenCalled();
      expect(out.answer).not.toHaveBeenCalled();
      expect(out.note).not.toHaveBeenCalled();
      expect(f.deps.threadOutputs.release).toHaveBeenCalledOnce();
      expect(f.thread.active).toBe(false);
    },
  );

  it('envía la señal de este turno al agente sin publicar resultados si se corta', async () => {
    const f = fixture();
    const corte = new AbortController();
    const out = { signal: corte.signal, answer: vi.fn(), note: vi.fn() };
    const nota = { ...f.nota, audioFileId: undefined, text: 'mueve el ratón' };
    f.agentRun.mockImplementationOnce(async () => {
      corte.abort();
      return null;
    });
    await f.run(f.thread, nota, nota.text, { panel: true, out });
    expect(f.agentRun).toHaveBeenCalledWith(
      nota.text,
      undefined,
      expect.objectContaining({ signal: corte.signal }),
    );
    expect(out.answer).not.toHaveBeenCalled();
    expect(out.note).not.toHaveBeenCalled();
    expect(f.deps.threadOutputs.release).toHaveBeenCalledOnce();
  });
});

describe('turnos de voz sin palabras', () => {
  it.each(['descarga', 'decodificación'] as const)(
    'recupera la voz posterior sin sustituir el primer clip con fallo de %s',
    async (failure) => {
      const f = fixture();
      const failedDownload = failure === 'descarga';
      const first = Buffer.from('clip ilegible');
      const firstAction = failedDownload ? 'descargar' : 'transcribir';
      f.telegram.downloadFile
        .mockResolvedValueOnce(failedDownload ? null : first)
        .mockResolvedValueOnce(f.wav)
        .mockResolvedValueOnce(f.wav);
      if (!failedDownload) {
        stt.mockRejectedValueOnce(new SttError('entrada de audio ilegible'));
      }
      stt
        .mockResolvedValueOnce({ text: 'abre la tele', durationSeconds: 1 })
        .mockResolvedValueOnce({ text: ' ', durationSeconds: 1 });
      await f.recibir({
        ...f.nota,
        text: 'Resume este álbum.',
        replyToMessageId: '99',
        replyQuote: 'Cita del mensaje anterior.',
        albumAudios: [
          { fileId: 'segundo', messageId: '102', mimeType: 'audio/wav' },
          { fileId: 'tercero', messageId: '103', mimeType: 'audio/wav' },
        ],
      });
      expect(f.telegram.downloadFile.mock.calls).toEqual([
        [f.nota.audioFileId],
        ['segundo'],
        ['tercero'],
      ]);
      expect(stt).toHaveBeenCalledTimes(failedDownload ? 2 : 3);
      expect(f.deps.recall.setTranscript).toHaveBeenCalledWith(f.thread.key, '102', 'abre la tele');
      expect(f.deps.recall.setTranscript).not.toHaveBeenCalledWith(
        f.thread.key,
        '101',
        expect.anything(),
      );
      expect(f.deps.docMemory.indexTranscript).toHaveBeenCalledWith(
        expect.anything(),
        '102',
        'abre la tele',
        'Resume este álbum.',
      );
      expect(f.visible).toEqual([`Del álbum: 1 clip no se pudo ${firstAction}.`]);
      expect(f.agentRun.mock.calls[0]?.[0]).toBe(
        `Cita del mensaje anterior.\nResume este álbum.\n[Álbum de 3 audios] (1/3) [no se pudo ${firstAction}]\n(2/3) abre la tele\n(3/3) [sin palabras]`,
      );
      expect(f.deps.tvFastPath).not.toHaveBeenCalled();
      expect(f.deps.atenderIntencionesDe).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    'si no hay palabras, avisa sin inventar transcripción (todos fallan: %s)',
    async (allFailed) => {
      const f = fixture();
      f.telegram.downloadFile
        .mockRejectedValueOnce(new Error('descarga fallida'))
        .mockResolvedValueOnce(f.wav);
      if (allFailed) stt.mockRejectedValueOnce(new SttError('transcripción no disponible'));
      else stt.mockResolvedValueOnce({ text: ' ', durationSeconds: 0.1 });
      await f.recibir({ ...f.nota, albumAudios: [{ fileId: 'segundo', messageId: '102' }] });
      expect(f.telegram.downloadFile.mock.calls).toEqual([[f.nota.audioFileId], ['segundo']]);
      expect(stt).toHaveBeenCalledOnce();
      const expected = allFailed
        ? 'No he podido procesar ningún clip del álbum.'
        : 'No he oído palabras en los clips del álbum que pude procesar.';
      const suffix = allFailed ? ' y 1 clip no se pudo transcribir' : '';
      expect(f.visible).toEqual([
        `${expected} ¿Me lo repites o me lo escribes?\nDel álbum: 1 clip no se pudo descargar${suffix}.`,
      ]);
      expect(f.agentRun).not.toHaveBeenCalled();
      expect(f.thread.userRequests).toBeUndefined();
    },
  );
  it('distingue silencio detectado de errores reales dentro del álbum', async () => {
    const f = fixture();
    stt
      .mockRejectedValueOnce(new SttSilence())
      .mockRejectedValueOnce(new SttSilence())
      .mockRejectedValueOnce(new SttError('audio ilegible'));
    await f.recibir({
      ...f.nota,
      albumAudios: [
        { fileId: 'silencio', messageId: '102' },
        { fileId: 'error', messageId: '103' },
      ],
    });
    expect(stt).toHaveBeenCalledTimes(3);
    expect(f.visible).toEqual([
      '🎙️ No he entendido ninguna palabra. ¿Me lo repites o me lo escribes?\nDel álbum: 1 clip no se pudo transcribir.',
    ]);
    expect(f.agentRun).not.toHaveBeenCalled();
    expect(f.deps.tvFastPath).not.toHaveBeenCalled();
    expect(f.deps.recall.setTranscript).not.toHaveBeenCalled();
    expect(f.deps.docMemory.indexTranscript).not.toHaveBeenCalled();
  });

  it('mantiene el aviso de silencio para una nota suelta', async () => {
    const f = fixture();
    stt.mockRejectedValueOnce(new SttSilence());
    await f.recibir();
    expect(f.visible).toEqual([
      'No he entendido la nota de voz: la nota de voz está vacía o en silencio',
    ]);
    expect(f.agentRun).not.toHaveBeenCalled();
  });

  it('un álbum silencioso cierra el turno con el aviso de que no se oyó ninguna palabra', async () => {
    const f = fixture();
    f.telegram.downloadFile.mockResolvedValue(pcmToWavPcm16(new Float32Array(1600), 16000));
    stt.mockResolvedValue({ text: ' ', durationSeconds: 0.1 });
    await f.recibir({
      ...f.nota,
      albumAudios: [{ fileId: 'segundo', messageId: '102', mimeType: 'audio/wav' }],
    });
    expect(stt).toHaveBeenCalledTimes(2);
    expect(f.visible).toEqual([
      '🎙️ No he entendido ninguna palabra. ¿Me lo repites o me lo escribes?',
    ]);
    expect(f.deps.tvFastPath).not.toHaveBeenCalled();
    expect(f.thread.userRequests).toBeUndefined();
  });
  it('un álbum sin palabras avisa si el resto incluye fallos de descarga y transcripción', async () => {
    const f = fixture();
    const silent = pcmToWavPcm16(new Float32Array(1600), 16000);
    f.telegram.downloadFile
      .mockResolvedValueOnce(silent)
      .mockResolvedValueOnce(silent)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(silent);
    stt
      .mockResolvedValueOnce({ text: '', durationSeconds: 0.1 })
      .mockResolvedValueOnce({ text: ' ', durationSeconds: 0.1 })
      .mockRejectedValueOnce(new SttError('no está disponible el transcriptor'));
    await f.recibir({
      ...f.nota,
      albumAudios: [
        { fileId: 'silencio', messageId: '102' },
        { fileId: 'descarga', messageId: '103' },
        { fileId: 'transcripcion', messageId: '104' },
      ],
    });
    expect(stt).toHaveBeenCalledTimes(3);
    expect(f.visible).toEqual([
      '🎙️ No he entendido ninguna palabra. ¿Me lo repites o me lo escribes?\nDel álbum: 1 clip no se pudo descargar y 1 clip no se pudo transcribir.',
    ]);
    expect(f.deps.tvFastPath).not.toHaveBeenCalled();
    expect(f.thread.userRequests).toBeUndefined();
  });

  it('el indicador de escritura no frena la transcripción del WAV ya descargado', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const typing = Promise.withResolvers<void>();
    f.telegram.action.mockReturnValue(typing.promise);
    stt.mockResolvedValue({ text: '', durationSeconds: 0.1 });
    const turno = f.recibir();
    expect(f.telegram.action).toHaveBeenCalledExactlyOnceWith(f.nota.chatId, 'typing');
    await vi.advanceTimersByTimeAsync(100);
    const llamadas = {
      indicadores: f.telegram.action.mock.calls.length,
      transcripciones: stt.mock.calls.length,
    };
    typing.resolve();
    await turno;
    expect(llamadas).toEqual({ indicadores: 1, transcripciones: 1 });
    expect(stt).toHaveBeenCalledWith(f.wav, { mimeType: 'audio/wav' });
  });

  it('un aviso definitivo, sin interpretar ni indexar una orden vacía, aun con /estado off', async () => {
    const f = fixture();
    stt.mockResolvedValue({
      text: '   ',
      durationSeconds: 0.1,
      notice: 'Modelo de voz en descarga.',
    });
    await f.recibir();
    expect(f.visible).toEqual([
      '🎙️ No he entendido ninguna palabra. ¿Me lo repites o me lo escribes?\nModelo de voz en descarga.',
    ]);
    expect(f.deps.tvFastPath).not.toHaveBeenCalled();
    expect(f.deps.atenderIntencionesDe).not.toHaveBeenCalled();
    expect(f.deps.docMemory.indexTranscript).not.toHaveBeenCalled();
    expect(f.deps.recall.setTranscript).not.toHaveBeenCalled();
    expect(f.deps.recall.retain).toHaveBeenCalledOnce();
    expect(f.deps.autoRetries.schedule).not.toHaveBeenCalled();
    expect(f.thread.userRequests).toBeUndefined();
    expect(f.thread.active).toBe(false);
    expect(f.deps.turnWatchdog.end).toHaveBeenCalledOnce();
    expect(f.deps.threadOutputs.release).toHaveBeenCalledOnce();
  });

  it('no solapa indicadores lentos; tras un rechazo vuelve a intentarlo y al terminar se para', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const typing = Promise.withResolvers<void>();
    f.telegram.action.mockReturnValueOnce(typing.promise);
    const audio = Promise.withResolvers<Awaited<ReturnType<typeof transcribeVoiceNote>>>();
    stt.mockReturnValueOnce(audio.promise);
    const turno = f.recibir();
    await vi.advanceTimersByTimeAsync(4500);
    expect(f.telegram.action).toHaveBeenCalledOnce();
    expect(stt).toHaveBeenCalledOnce();
    typing.reject(new Error('sin conexión'));
    await vi.advanceTimersByTimeAsync(4000);
    expect(f.telegram.action).toHaveBeenCalledTimes(2);
    audio.resolve({ text: 'abre la tele', durationSeconds: 0.1 });
    await turno;
    await vi.advanceTimersByTimeAsync(8000);
    expect(f.telegram.action).toHaveBeenCalledTimes(2);
    expect(f.deps.tvFastPath).toHaveBeenCalledExactlyOnceWith(f.nota, 'abre la tele');
    expect(f.visible).toEqual([]);
  });

  it('la marca automática de vídeo no es una pregunta y se respeta el canal de salida', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.deps.statusOn.clear();
    const out = { note: vi.fn(), answer: vi.fn() };
    const video = { ...f.nota, audioIsVideo: true, text: withVideoMark('') };
    const audio = Promise.withResolvers<Awaited<ReturnType<typeof transcribeVoiceNote>>>();
    stt.mockReturnValueOnce(audio.promise);
    const turno = f.run(f.thread, video, video.text, { out });
    await vi.advanceTimersByTimeAsync(60_000);
    audio.resolve({ text: '', durationSeconds: 0.1 });
    await turno;
    expect(out.note).toHaveBeenCalledExactlyOnceWith(
      '🎬 No he oído palabras en el vídeo. ¿Me lo repites o me lo escribes?',
    );
    expect(f.telegram.action).not.toHaveBeenCalled();
    expect(f.telegram.send).not.toHaveBeenCalled();
    expect(f.visible).toEqual([]);
    expect(f.deps.tvFastPath).not.toHaveBeenCalled();
  });

  it('una descarga fallida produce un solo aviso aunque Telegram reentregue el mensaje', async () => {
    const f = fixture();
    f.deps.statusOn.clear();
    f.telegram.downloadFile.mockResolvedValueOnce(null);
    await f.recibir();
    await f.recibir();
    expect(f.visible).toEqual(['No he podido descargar el audio.']);
    expect(f.telegram.downloadFile).toHaveBeenCalledOnce();
    expect(stt).not.toHaveBeenCalled();
    expect(f.deps.autoRetries.schedule).not.toHaveBeenCalled();
    expect(f.deps.tvFastPath).not.toHaveBeenCalled();
    expect(f.thread.active).toBe(false);
  });

  it('un update duplicado no repite nada; tras un fallo de voz se admite un nuevo envío', async () => {
    const f = fixture();
    stt
      .mockRejectedValueOnce(new SttError('necesito conexión; vuelve a mandarla'))
      .mockResolvedValueOnce({ text: 'abre la tele', durationSeconds: 0.1 });
    await f.recibir();
    await f.recibir();
    await f.recibir({ ...f.nota, messageId: '102' });
    expect(stt).toHaveBeenCalledTimes(2);
    expect(f.visible).toEqual([
      'No he entendido la nota de voz: necesito conexión; vuelve a mandarla',
    ]);
    expect(f.deps.tvFastPath).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ messageId: '102' }),
      'abre la tele',
    );
    expect(f.deps.docMemory.indexTranscript).toHaveBeenCalledExactlyOnceWith(
      f.thread.key,
      '102',
      'abre la tele',
      '',
    );
    expect(f.deps.autoRetries.schedule).not.toHaveBeenCalled();
  });
});

describe('ciclo de la nota de progreso', () => {
  it.each(['a tiempo', 'tardío', 'fallido'] as const)(
    'acuse %s con otro hito en cola',
    async (estado) => {
      vi.useFakeTimers();
      const f = fixture();
      f.deps.statusOn.clear();
      const acuse = Promise.withResolvers<string>();
      const audio = Promise.withResolvers<Awaited<ReturnType<typeof transcribeVoiceNote>>>();
      stt.mockReturnValueOnce(audio.promise);
      f.telegram.send.mockReturnValueOnce(acuse.promise);
      const turno = f.recibir();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(f.telegram.send).toHaveBeenCalledOnce();
      if (estado === 'a tiempo') acuse.resolve('progreso');
      // Al minuto LiveNote quiere editar el acuse; si sigue enviándose, encola la edición.
      await vi.advanceTimersByTimeAsync(50_000);
      audio.resolve({ text: '', durationSeconds: 0.1 });
      await turno;
      expect(f.visible).toEqual([
        '🎙️ No he entendido ninguna palabra. ¿Me lo repites o me lo escribes?',
      ]);
      if (estado === 'tardío') acuse.resolve('progreso');
      if (estado === 'fallido') acuse.reject(new Error('sin conexión'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.telegram.send).toHaveBeenCalledOnce();
      expect(f.telegram.editMessageText).toHaveBeenCalledTimes(estado === 'a tiempo' ? 1 : 0);
      if (estado === 'fallido') expect(f.telegram.deleteMessage).not.toHaveBeenCalled();
      else
        expect(f.telegram.deleteMessage).toHaveBeenCalledExactlyOnceWith(f.nota.chatId, 'progreso');
    },
  );

  it('un borrado lento o rechazado no ocupa la cola del hilo', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.deps.statusOn.clear();
    const borrado = Promise.withResolvers<void>();
    f.telegram.deleteMessage.mockReturnValueOnce(borrado.promise);
    const audio = Promise.withResolvers<Awaited<ReturnType<typeof transcribeVoiceNote>>>();
    stt.mockReturnValueOnce(audio.promise);
    const turno = f.recibir();
    await vi.advanceTimersByTimeAsync(10_000);
    audio.resolve({ text: '', durationSeconds: 0.1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.telegram.deleteMessage).toHaveBeenCalledExactlyOnceWith(f.nota.chatId, 'acuse');
    expect(f.deps.threadOutputs.release).toHaveBeenCalledOnce();
    borrado.reject(new Error('no se pudo borrar'));
    await turno;
    expect(f.telegram.deleteMessage).toHaveBeenCalledOnce();
  });
});

describe('estado Stardive en Telegram, sin modelo', () => {
  it('resuelve la misma pregunta del incidente mediante un único RPC de lectura', async () => {
    const f = fixture();
    vi.stubEnv('PA_MOVIL_PUENTE', '1');
    vi.stubEnv('PA_MOVIL_PUENTE_TOKEN', 'fixture');
    const rpc = vi.fn(async () => new Response('{"ok":true,"texto":"iPhone conectado"}'));
    vi.stubGlobal('fetch', rpc);
    try {
      const m = { ...f.nota, audioFileId: undefined, text: 'Estas conectada a mi iphone?' };
      await f.recibir(m);
      expect(rpc).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenCalledWith(
        expect.stringMatching(/\/rpc$/u),
        expect.objectContaining({ body: '{"plataforma":"iphone","accion":"estado"}' }),
      );
      expect(f.agentRun).not.toHaveBeenCalled();
      expect(f.visible).toEqual(['Tu iPhone está conectado por Stardive.']);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

describe('Telegram: saludo literal del dueño', () => {
  it.each(['Hola', '¡Hola!', 'BUENAS', 'Buenas tardes.'])(
    'contesta a %s directamente, sin modelo ni acuse de progreso',
    async (text) => {
      const f = fixture();
      const mensaje = { ...f.nota, audioFileId: undefined, text };
      await f.recibir(mensaje);
      expect(f.deps.say).toHaveBeenCalledOnce();
      expect(f.deps.say).toHaveBeenCalledWith(mensaje, '¡Hola! ¿En qué te ayudo?', { quote: true });
      expect(f.agentRun).not.toHaveBeenCalled();
      expect(f.telegram.send).not.toHaveBeenCalled();
    },
  );

  it.each([
    { text: 'Hola, mira esto' },
    { text: 'hola?', replyToMessageId: 'anterior' },
    { text: 'Hola', replyToMessageId: 'anterior' },
    { text: 'Hola', forwardedFrom: 'otro chat' },
    { text: 'Hola', linkUrls: ['https://example.test/'] },
    { text: 'Hola', isGroup: true },
    { text: 'Hola', userId: '8' },
    { text: 'Hola', agenteId: 'especialista' },
    { text: 'Sí' },
    { text: 'No' },
  ])('mantiene el turno de $text cuando tiene otro contexto o significado', async (cambio) => {
    const f = fixture();
    await f.recibir({ ...f.nota, audioFileId: undefined, ...cambio });
    expect(f.visible).not.toContain('¡Hola! ¿En qué te ayudo?');
    expect(f.agentRun).toHaveBeenCalledOnce();
  });
});
