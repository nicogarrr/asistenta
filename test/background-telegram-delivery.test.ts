import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrammyError, HttpError } from 'grammy';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanForTelegram, shorten, stripVoicePrefix } from '../src/channels/formatters.js';
import { sendDefinitelyFailed, TelegramChannel } from '../src/channels/telegram.js';
import { chatKey, type Inbound } from '../src/channels/types.js';
import { BackgroundDelegates, backgroundTurnInbound } from '../src/core/background-delegate.js';
import { BACKGROUND_JOB_MAX_AGE_MS, BackgroundJobJournal } from '../src/core/background-journal.js';
import { queueThreadTurn, threadForSentIds } from '../src/daemon/inbound.js';
import { createRunTurn, type RunTurnDeps } from '../src/daemon/run-turn.js';

const sendMessage = vi.hoisted(() => vi.fn());
vi.mock('grammy', async (original) => ({
  ...(await original<typeof import('grammy')>()),
  Bot: class {
    api = { config: { use: vi.fn() }, sendMessage, sendChatAction: vi.fn() };
    on() {}
    catch() {}
  },
}));
vi.mock('../src/daemon/context-note.js', () => ({ buildContextNote: () => '' }));
vi.mock('../src/core/usage.js', async (original) => ({
  ...(await original<typeof import('../src/core/usage.js')>()),
  recordUsage: vi.fn(),
}));

// Los cierres de producción, no una copia del manejo de errores de say/answer.
// Solo se sustituyen el modelo, la Bot API y los servicios ajenos a la entrega.
const source = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
const section = (start: string, end: string) =>
  source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const js = ts.transpileModule(
  [
    section('  const startBackgroundDelegate =', '  const inboundFor ='),
    section('  const say = async (', '  const cutByRestart'),
    'return {startBackgroundDelegate, resumeBackgroundJobs, say, answer};',
  ].join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  sendMessage.mockReset();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(long = false, ownerVoice = false) {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), 'background-tg-'));
  dirs.push(dir);
  const path = join(dir, 'jobs.json');
  const journal = new BackgroundJobJournal(path);
  const background = new BackgroundDelegates({ journal });
  const telegram = new TelegramChannel({ token: 'fake', allowedUserIds: [ownerVoice ? 42 : 7] });
  const send = telegram.send.bind(telegram);
  const dispatch = vi
    .spyOn(telegram, 'send')
    .mockImplementation((outbound, onSent) =>
      outbound.audio || outbound.images ? Promise.resolve('extra') : send(outbound, onSent),
    );
  const finishDraft = vi.spyOn(telegram, 'finishDraft').mockResolvedValue(true);
  const origin: Inbound = {
    channel: 'telegram',
    account: telegram.account,
    chatId: '42',
    userId: ownerVoice ? '42' : '7',
    threadId: ownerVoice ? undefined : '5',
    text: 'informe',
    messageId: '101',
    authorised: true,
    receivedAt: new Date().toISOString(),
    audioFileId: 'sin-repetir',
    documentFileId: 'sin-repetir',
    images: [{ type: 'image', mimeType: 'image/png', data: 'AA==' }],
  };
  const thread = {
    key: `${chatKey(origin)}#main`,
    chatKey: chatKey(origin),
    name: 'main',
    generation: 0,
    tail: Promise.resolve(),
    gate: {
      clearTaint: vi.fn(),
      markTainted: vi.fn(),
      recordExternalText: vi.fn(),
      taintOf: () => 'external',
      clearSession: vi.fn(),
    },
    agent: {
      messages: [],
      attachContext: vi.fn(),
      contextEstimate: vi.fn(),
      modelId: 'fake',
      run: vi.fn(async () => ({ text: 'Resultado listo', error: null, steps: [] })),
    },
  };
  const threadOutputs = { get: vi.fn(), bind: vi.fn(), release: vi.fn() };
  const threadInbound = new Map([[thread.key, origin]]);
  const inboundFor = () => threadInbound.get(thread.key);
  const messageThread = new Map();
  const retryOffered = new Set();
  const voiceAsked = new Set();
  let runTurn: ReturnType<typeof createRunTurn>;
  const record = vi.fn();
  const deps = {
    sendDefinitelyFailed,
    chatKey,
    telegram,
    threadForSentIds,
    queueThreadTurn,
    threadOutputs,
    inboundFor,
    backgroundTurnInbound,
    backgroundDelegates: background,
    backgroundJournal: journal,
    BACKGROUND_JOB_MAX_AGE_MS,
    getOrCreateThread: vi.fn(async () => thread),
    config: {},
    delegateTool: vi.fn(),
    delegatePool: vi.fn(),
    log: { warn: vi.fn(), info: vi.fn() },
    voiceOn: new Map(),
    voiceDefault: ownerVoice,
    voiceAsked,
    desktop: ownerVoice,
    tts: {},
    REPLY_TTS_BUDGET_MS: 500,
    trimForSpeech: (text: string) => text,
    speakWithin: vi.fn(async () => ({
      mimeType: 'audio/ogg',
      data: Buffer.from('fake'),
      durationSeconds: 1,
    })),
    sendScreenShot: vi.fn(async () => true),
    cmdScreenTv: vi.fn(async () => {}),
    messageThread,
    retryOffered,
    cleanForTelegram,
    stripVoicePrefix,
    // Fuerza dos trozos reales de Telegram sin que el recorte de la UI los reduzca a uno.
    shorten: long ? () => ({ text: `${'a'.repeat(4000)}b`, truncated: false }) : shorten,
    takeFullReply: vi.fn(),
    quickReplyButtons: vi.fn(),
    routeReplyToAltavoz: vi.fn(),
    altavozVoiceReplyEnabled: () => false,
    altavoz: new Map(),
    vigilanteOwnerId: ownerVoice ? 42 : null,
    altavozPlayer: null,
    runTurn: (...args: Parameters<typeof runTurn>) => runTurn(...args),
  };
  const { startBackgroundDelegate, resumeBackgroundJobs, say, answer } = new Function(
    ...Object.keys(deps),
    js,
  )(...Object.values(deps));
  runTurn = createRunTurn({
    ...deps,
    say,
    answer,
    threadInbound,
    sessions: { begin: () => '', end: vi.fn(), addTurn: vi.fn() },
    turnWatchdog: { begin: vi.fn(), end: vi.fn() },
    statusOn: new Map([['42', false]]),
    esHiloDueno: () => false,
    episodiosDelTurno: () => '',
    threads: new Map(),
    instincts: { scopes: () => [], rulesIn: () => [], suggestIn: () => [] },
    memory: { scopes: () => [] },
    recentFacts: { peek: () => null },
    skills: { list: () => [] },
    skillRepeats: { observe: vi.fn() },
    proactividad: { noteConversation: vi.fn() },
    modelErrorAsk: () => '',
    errorActions: new Map(),
    actions: { record },
    followups: { touchMentioned: vi.fn() },
    purchaseApprovals: { forgetThread: vi.fn() },
  } as unknown as RunTurnDeps);
  const run = vi.fn(async () => 'dato calculado');
  const start = () => startBackgroundDelegate(thread, { id: 'job', task: 'informe', run });
  const read = () => new BackgroundJobJournal(path).all();
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(95_000);
    await thread.tail;
  };
  return {
    start,
    resumeBackgroundJobs,
    read,
    flush,
    run,
    thread,
    threadInbound,
    origin,
    answer,
    dispatch,
    finishDraft,
    voiceAsked,
    deps,
    getThread: deps.getOrCreateThread,
    messageThread,
    journal,
    record,
  };
}

const rejected = () =>
  new GrammyError(
    'Forbidden',
    { ok: false, error_code: 403, description: 'Forbidden' },
    'sendMessage',
    {},
  );
const network = (code: string) =>
  new HttpError(
    "Network request for 'sendMessage' failed!",
    Object.assign(new Error(code), { code }),
  );

describe('entrega de subtareas por Telegram', () => {
  it('cita el 101 aunque el hilo atienda el 102 mientras trabaja; solo borra con id', async () => {
    const f = fixture();
    sendMessage.mockResolvedValue({ message_id: 501 });
    f.start();
    f.threadInbound.set(f.thread.key, { ...f.origin, messageId: '102', userId: '8' });
    await f.flush();
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      42,
      'Resultado listo',
      expect.objectContaining({ message_thread_id: 5, reply_to_message_id: 101 }),
    );
    expect(f.thread.gate.markTainted).toHaveBeenCalledOnce();
    expect(f.threadInbound.get(f.thread.key)).toMatchObject({ userId: '7', messageId: '101' });
    expect(f.threadInbound.get(f.thread.key)).not.toHaveProperty('audioFileId');
    expect(f.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'reply', result: 'ok' }),
    );
    expect(f.read()).toEqual([]);
  });

  it('un resultado externo no abre el borrador, activa capturas ni hereda la voz de otro turno', async () => {
    const f = fixture(false, true);
    f.voiceAsked.add('101');
    f.deps.retryOffered.add('101');
    f.run.mockResolvedValue('El informe menciona una captura de pantalla del PC.');
    let state: string | undefined;
    sendMessage.mockImplementation(async () => {
      state = f.read()[0]?.delivery;
      return { message_id: 501 };
    });
    f.start();
    await f.flush();
    expect(state).toBe('uncertain');
    expect(f.thread.agent.run).toHaveBeenCalledWith(
      expect.any(String),
      undefined,
      expect.not.objectContaining({ onTextDelta: expect.any(Function) }),
    );
    expect(f.finishDraft).not.toHaveBeenCalled();
    expect(f.deps.sendScreenShot).not.toHaveBeenCalled();
    expect(f.deps.cmdScreenTv).not.toHaveBeenCalled();
    expect(f.deps.speakWithin).not.toHaveBeenCalled();
    expect(f.deps.routeReplyToAltavoz).not.toHaveBeenCalled();
    expect(f.voiceAsked.has('101')).toBe(true);
    expect(f.deps.retryOffered.has('101')).toBe(true);
    expect(f.dispatch).toHaveBeenCalledOnce();
    expect(f.dispatch.mock.calls[0]?.[0]).toMatchObject({
      text: 'Resultado listo',
      replyToMessageId: '101',
      audio: undefined,
      images: undefined,
    });
    expect(f.read()).toEqual([]);
  });

  it('incluso con un borrador residual, la subtarea pasa por el envío con recibo', async () => {
    const f = fixture(false, true);
    const receipt = { beforeSend: vi.fn(() => true), status: 'failed' };
    sendMessage.mockResolvedValue({ message_id: 501 });
    await f.answer(f.thread, f.origin, 'Informe', '999', receipt);
    expect(f.finishDraft).not.toHaveBeenCalled();
    expect(receipt.beforeSend).toHaveBeenCalledOnce();
    expect(receipt.status).toBe('confirmed');
    expect(f.deps.speakWithin).not.toHaveBeenCalled();
    expect(f.dispatch).toHaveBeenCalledOnce();
  });

  it('en una respuesta ordinaria sí cierra el borrador y envía la voz sin repetir el texto', async () => {
    const f = fixture(false, true);
    await f.answer(f.thread, f.origin, 'Respuesta hablada', '999');
    expect(f.finishDraft).toHaveBeenCalledOnce();
    expect(f.deps.speakWithin).toHaveBeenCalledOnce();
    expect(f.dispatch).toHaveBeenCalledOnce();
    expect(f.dispatch.mock.calls[0]?.[0]?.audio?.mimeType).toBe('audio/ogg');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['rechazo', rejected, 'failed', 1],
    ['sin conexión', () => network('ECONNREFUSED'), 'failed', 4],
    ['corte a medias', () => network('ECONNRESET'), 'uncertain', 1],
    ['error sin método', () => new Error('socket hang up'), 'uncertain', 1],
  ] as const)(
    'conserva el resultado tras %s y no lo reenvía al arrancar',
    async (_, error, status, calls) => {
      const f = fixture();
      sendMessage.mockRejectedValue(error());
      f.start();
      await f.flush();
      expect(sendMessage).toHaveBeenCalledTimes(calls);
      expect(f.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'reply', result: 'error' }),
      );
      expect(f.read()).toEqual([
        expect.objectContaining({
          id: 'job',
          originMessageId: '101',
          result: expect.stringContaining('dato calculado'),
          delivery: status,
        }),
      ]);
      f.resumeBackgroundJobs();
      await f.flush();
      expect(f.getThread).not.toHaveBeenCalled();
      expect(f.run).toHaveBeenCalledOnce();
      expect(sendMessage).toHaveBeenCalledTimes(calls);
    },
  );

  it('tras un corte de conexión solo reintenta el segundo trozo, no la tarea ni el primero', async () => {
    const f = fixture(true);
    sendMessage
      .mockResolvedValueOnce({ message_id: 501 })
      .mockRejectedValueOnce(network('ENOTFOUND'))
      .mockResolvedValueOnce({ message_id: 502 });
    f.start();
    await f.flush();
    expect(sendMessage.mock.calls.map(([, text]) => text)).toEqual(['a'.repeat(4000), 'b', 'b']);
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.thread.agent.run).toHaveBeenCalledOnce();
    expect([...f.messageThread.keys()]).toEqual([
      `${f.thread.chatKey}:501`,
      `${f.thread.chatKey}:502`,
    ]);
    expect(f.read()).toEqual([]);
  });

  it.each(['rechazado', 'sin id'] as const)(
    'no da por confirmado un segundo trozo %s',
    async (mode) => {
      const f = fixture(true);
      sendMessage.mockResolvedValueOnce({ message_id: 501 });
      if (mode === 'rechazado') sendMessage.mockRejectedValueOnce(rejected());
      else sendMessage.mockResolvedValueOnce({});
      f.start();
      await f.flush();
      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(f.read()[0]?.delivery).toBe('uncertain');
      f.resumeBackgroundJobs();
      await f.flush();
      expect(f.getThread).not.toHaveBeenCalled();
      expect(sendMessage).toHaveBeenCalledTimes(2);
    },
  );

  it('sin respuesta ni siquiera tras la espera extra no reintenta a ciegas', async () => {
    const f = fixture();
    sendMessage.mockReturnValue(new Promise(() => {}));
    f.start();
    await f.flush();
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(f.read()[0]?.delivery).toBe('uncertain');
  });

  it('si no puede escribir la marca de envío en disco, no sale a la red', async () => {
    const f = fixture();
    const complete = f.journal.complete.bind(f.journal);
    vi.spyOn(f.journal, 'complete').mockImplementation((id, note, state) =>
      state === 'uncertain' ? false : complete(id, note, state),
    );
    f.start();
    await f.flush();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(f.read()[0]).toMatchObject({
      delivery: 'failed',
      result: expect.stringContaining('dato calculado'),
    });
  });

  it('guarda el estado antes de enviar: si se reinicia en vuelo no puede repetirlo', async () => {
    const f = fixture();
    const response = Promise.withResolvers<{ message_id: number }>();
    sendMessage.mockReturnValue(response.promise);
    f.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(f.read()[0]).toMatchObject({ delivery: 'uncertain', originMessageId: '101' });
    f.resumeBackgroundJobs();
    expect(f.getThread).not.toHaveBeenCalled();
    response.resolve({ message_id: 501 });
    await f.flush();
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(f.read()).toEqual([]);
  });

  it.each(['101', undefined])(
    'reanuda con id original %s, sin citar al 102 ni repetir el cálculo',
    async (id) => {
      const f = fixture();
      f.journal.add({
        id: 'job',
        threadKey: f.thread.key,
        task: 'informe',
        startedAt: Date.now(),
        result: 'resultado guardado',
        originMessageId: id,
      });
      f.threadInbound.set(f.thread.key, { ...f.origin, messageId: '102' });
      sendMessage.mockResolvedValue({ message_id: 501 });
      f.resumeBackgroundJobs();
      await f.flush();
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
        42,
        'Resultado listo',
        expect.objectContaining({
          message_thread_id: 5,
          reply_to_message_id: id ? Number(id) : undefined,
        }),
      );
      expect(f.thread.agent.run).toHaveBeenCalledWith(
        'resultado guardado',
        undefined,
        expect.any(Object),
      );
      expect(f.read()).toEqual([]);
    },
  );

  it.each(['fallo', 'vacío'])(
    'el aviso del modelo (%s) no confirma el resultado del trabajo',
    async (mode) => {
      const f = fixture();
      if (mode === 'fallo') f.thread.agent.run.mockRejectedValue(new Error('fallo del modelo'));
      else f.thread.agent.run.mockResolvedValue({ text: '', error: null, steps: [] });
      sendMessage.mockResolvedValue({ message_id: 501 });
      f.start();
      await f.flush();
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(f.read()[0]).toMatchObject({
        delivery: 'failed',
        result: expect.stringContaining('dato calculado'),
      });
    },
  );
});
