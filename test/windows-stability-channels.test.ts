import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  type SpawnSyncHook = ((...args: unknown[]) => unknown) | null;
  type SpawnHook = ((...args: unknown[]) => unknown) | null;
  type RenameHook = ((from: string, to: string) => void) | null;

  const cpHooks = {
    spawnSync: null as SpawnSyncHook,
    spawn: null as SpawnHook,
  };
  const fsHooks = {
    renameSync: null as RenameHook,
  };

  type SentMsg = {
    chatId: number;
    text: string;
    threadId?: number;
    parseMode?: string;
    replyMarkup?: { inline_keyboard: unknown[][] };
  };
  type EditMsg = {
    chatId: number;
    messageId: number;
    text: string;
    parseMode?: string;
    replyMarkup?: { inline_keyboard: unknown[][] };
  };

  const tgState = {
    sent: [] as SentMsg[],
    edits: [] as EditMsg[],
    markupEdits: [] as Array<{ chatId: number; messageId: number; keyboard: unknown[] }>,
    editErrors: [] as Error[],
    sendErrors: [] as Error[],
    nextMessageId: 200,
  };

  class FakeGrammyError extends Error {
    readonly error_code: number;
    readonly description: string;
    constructor(errorCode: number, description: string) {
      super(description);
      this.error_code = errorCode;
      this.description = description;
    }
  }

  class FakeHttpError extends Error {}

  class FakeInlineKeyboard {
    inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [[]];
    row(): FakeInlineKeyboard {
      this.inline_keyboard.push([]);
      return this;
    }
    text(label: string, callbackData: string): FakeInlineKeyboard {
      this.inline_keyboard[this.inline_keyboard.length - 1]?.push({
        text: label,
        callback_data: callbackData,
      });
      return this;
    }
    url(label: string, url: string): FakeInlineKeyboard {
      this.inline_keyboard[this.inline_keyboard.length - 1]?.push({ text: label, url });
      return this;
    }
    webApp(label: string, url: string): FakeInlineKeyboard {
      this.inline_keyboard[this.inline_keyboard.length - 1]?.push({ text: label, url });
      return this;
    }
  }

  class FakeBot {
    readonly api = {
      config: { use: () => ({}) },
      sendMessage: async (
        chatId: number,
        text: string,
        options?: {
          message_thread_id?: number;
          parse_mode?: string;
          reply_markup?: { inline_keyboard: unknown[][] };
        },
      ) => {
        const err = tgState.sendErrors.shift();
        if (err) throw err;
        tgState.sent.push({
          chatId,
          text,
          threadId: options?.message_thread_id,
          parseMode: options?.parse_mode,
          replyMarkup: options?.reply_markup,
        });
        return { message_id: tgState.nextMessageId++ };
      },
      editMessageText: async (
        chatId: number,
        messageId: number,
        text: string,
        options?: {
          parse_mode?: string;
          reply_markup?: { inline_keyboard: unknown[][] };
        },
      ) => {
        const err = tgState.editErrors.shift();
        if (err) throw err;
        tgState.edits.push({
          chatId,
          messageId,
          text,
          parseMode: options?.parse_mode,
          replyMarkup: options?.reply_markup,
        });
        return true;
      },
      editMessageReplyMarkup: async (
        chatId: number,
        messageId: number,
        options?: { reply_markup?: { inline_keyboard: unknown[] } },
      ) => {
        tgState.markupEdits.push({
          chatId,
          messageId,
          keyboard: options?.reply_markup?.inline_keyboard ?? [],
        });
        return true;
      },
      setMyCommands: async () => true,
    };

    on(): void {}
    catch(): void {}
    async start(): Promise<void> {}
    async stop(): Promise<void> {}
  }

  return {
    cpHooks,
    fsHooks,
    tgState,
    FakeBot,
    FakeGrammyError,
    FakeHttpError,
    FakeInlineKeyboard,
  };
});

vi.mock('node:child_process', async (orig) => {
  const actual = await orig<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync: (...args: unknown[]) =>
      mocks.cpHooks.spawnSync
        ? mocks.cpHooks.spawnSync(...args)
        : actual.spawnSync(...(args as Parameters<typeof actual.spawnSync>)),
    spawn: (...args: unknown[]) =>
      mocks.cpHooks.spawn
        ? mocks.cpHooks.spawn(...args)
        : actual.spawn(...(args as Parameters<typeof actual.spawn>)),
  };
});

vi.mock('node:fs', async (orig) => {
  const actual = await orig<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (mocks.fsHooks.renameSync) {
        mocks.fsHooks.renameSync(from, to);
        return;
      }
      actual.renameSync(from, to);
    },
  };
});

vi.mock('grammy', () => ({
  Bot: mocks.FakeBot,
  GrammyError: mocks.FakeGrammyError,
  HttpError: mocks.FakeHttpError,
  InlineKeyboard: mocks.FakeInlineKeyboard,
  InputFile: class {},
}));

import { spawnSync as realSpawnSync } from 'node:child_process';
import { EmailChannel, type RawCommandMail } from '../src/channels/email.js';
import { setupEmailChannel } from '../src/channels/email-setup.js';
import { TelegramChannel } from '../src/channels/telegram.js';
import { writeFileReplacing } from '../src/fs-tmp.js';
import { wantsTvScreenshot as wantsTvScreenshotFastPath } from '../src/tv/fast-path.js';
import { wantsTvScreenshot } from '../src/tv/natural.js';
import { windowsNative, windowsOwnership } from '../src/windows-control-native.js';

const winIt = process.platform === 'win32' ? it : it.skip;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class FakeChildProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
}

beforeEach(() => {
  mocks.cpHooks.spawnSync = null;
  mocks.cpHooks.spawn = null;
  mocks.fsHooks.renameSync = null;
  mocks.tgState.sent.length = 0;
  mocks.tgState.edits.length = 0;
  mocks.tgState.markupEdits.length = 0;
  mocks.tgState.editErrors.length = 0;
  mocks.tgState.sendErrors.length = 0;
  mocks.tgState.nextMessageId = 200;
});

afterEach(() => {
  vi.useRealTimers();
  mocks.cpHooks.spawnSync = null;
  mocks.cpHooks.spawn = null;
  mocks.fsHooks.renameSync = null;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe('windows-control-native: timeouts, retry y errores claros', () => {
  winIt(
    'windowsNative reintenta UNA vez ante ETIMEDOUT y tiene exito si el segundo responde',
    () => {
      let calls = 0;
      let seenTimeout = 0;
      mocks.cpHooks.spawnSync = (_cmd, _args, opts) => {
        calls++;
        seenTimeout = (opts as { timeout?: number } | undefined)?.timeout ?? 0;
        if (calls === 1) {
          return {
            status: null,
            signal: 'SIGTERM',
            stdout: '',
            stderr: '',
            error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
          };
        }
        return { status: 0, signal: null, stdout: '', stderr: '' };
      };

      expect(windowsNative('C:\\state', 'check')).toBe('free');
      expect(calls).toBe(2);
      expect(seenTimeout).toBe(25_000);
    },
  );

  winIt('windowsNative tras dos timeouts lanza aviso especifico de timeout (no DACL)', () => {
    let calls = 0;
    mocks.cpHooks.spawnSync = () => {
      calls++;
      return { status: null, signal: 'SIGTERM', stdout: '', stderr: '' };
    };

    expect(() => windowsNative('C:\\state', 'init')).toThrow(
      'Control nativo sin respuesta (timeout); no se ha detenido ningún proceso.',
    );
    expect(calls).toBe(2);
  });

  winIt(
    'windowsNative NO reintenta ante fallo DACL e incluye el motivo seguro sin filtrar rutas',
    () => {
      let calls = 0;
      mocks.cpHooks.spawnSync = () => {
        calls++;
        return {
          status: 1,
          signal: null,
          stdout: '',
          stderr: 'Control nativo rechazado: shared\nC:\\Users\\secreto\\token\n',
        };
      };

      let message = '';
      try {
        windowsNative('C:\\state', 'check');
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(calls).toBe(1);
      expect(message).toContain('DACL');
      expect(message).toContain('(shared)');
      expect(message).not.toContain('secreto');
      expect(message).not.toContain('token');
    },
  );

  winIt('windowsOwnership distingue BUSY (stdout o codigo 3) de un fallo DACL', async () => {
    mocks.cpHooks.spawn = () => {
      const child = new FakeChildProcess();
      queueMicrotask(() => {
        child.stdout.write('BUSY\r\n');
        child.stdout.end();
        child.stderr.end();
        child.emit('exit', 3, null);
        child.emit('close', 3, null);
      });
      return child;
    };

    await expect(windowsOwnership('C:\\state')).rejects.toThrow(
      'Control ocupado: ya hay otra instancia de Asistenta en marcha.',
    );

    mocks.cpHooks.spawn = () => {
      const child = new FakeChildProcess();
      queueMicrotask(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit('exit', 3, null);
        child.emit('close', 3, null);
      });
      return child;
    };

    await expect(windowsOwnership('C:\\state')).rejects.toThrow(
      'Control ocupado: ya hay otra instancia de Asistenta en marcha.',
    );

    mocks.cpHooks.spawn = () => {
      const child = new FakeChildProcess();
      queueMicrotask(() => {
        child.stdout.end();
        child.stderr.write('Control nativo rechazado: owner\r\n');
        child.stderr.end();
        child.emit('exit', 1, null);
        child.emit('close', 1, null);
      });
      return child;
    };

    await expect(windowsOwnership('C:\\state')).rejects.toThrow(
      'Control ocupado o DACL no verificable (owner).',
    );
  });
});

describe('writeFileReplacing: reintentos en win32 ante EPERM', () => {
  winIt('reintenta EPERM transitorio y completa la escritura sin dejar .tmp', () => {
    const dir = makeTempDir('pa-fstmp-retry-');
    const target = join(dir, 'estado.json');
    let attempts = 0;

    mocks.fsHooks.renameSync = () => {
      attempts++;
      if (attempts < 3) {
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      }
      // Dejar pasar al renameSync real cuando deja de fallar.
      mocks.fsHooks.renameSync = null;
      throw Object.assign(new Error('EBUSY: resource busy, rename'), { code: 'EBUSY' });
    };

    writeFileReplacing(target, '{"ok":true}');
    expect(attempts).toBe(3);
    expect(readFileSync(target, 'utf8')).toBe('{"ok":true}');
    expect(readdirSync(dir)).toEqual(['estado.json']);
  });

  winIt('no reintenta indefinidamente: tras 6 intentos fallidos borra .tmp y relanza EPERM', () => {
    const dir = makeTempDir('pa-fstmp-fail-');
    const target = join(dir, 'estado.json');
    let attempts = 0;

    mocks.fsHooks.renameSync = () => {
      attempts++;
      throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' });
    };

    expect(() => writeFileReplacing(target, '{"ok":false}')).toThrow(/EPERM/);
    expect(attempts).toBe(6);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('bandeja.ps1: lectura compartida Read-TextShared', () => {
  winIt(
    'Read-TextShared lee con FileShare ReadWrite+Delete y mantiene verde en PowerShell 5.1',
    () => {
      const tray = readFileSync('scripts/windows-app/bandeja.ps1', 'utf8');
      expect(tray).toContain('function Read-TextShared');
      expect(tray).toContain('[IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete');

      const fnStart = tray.indexOf('$frescoMs = ');
      const fnEnd = tray.indexOf('\n}\n', tray.indexOf('function Read-VerdeSinNode')) + 3;
      const atajo = tray.slice(fnStart, fnEnd);

      const dir = makeTempDir('pa-bandeja-shared-');
      const now = Date.now();
      writeFileSync(join(dir, 'agent.heartbeat'), `${now - 2_000}\n`);
      writeFileSync(join(dir, 'telegram.estado'), `1 ${now - 2_000}\n`);
      writeFileSync(join(dir, 'agent.pid'), `${process.pid}\n`);

      const script = `$stateDir = '${dir}'\n${atajo}\n$r = Read-VerdeSinNode\nif ($r) { $r } else { 'NULL' }`;
      const res = realSpawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(script, 'utf16le').toString('base64'),
        ],
        { encoding: 'utf8', timeout: 25_000 },
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout.trim()).toBe('verde');
    },
  );
});

describe('canal de correo: setupEmailChannel stateDir y format marks', () => {
  function validMail(uid = '1', msgId = '<m1@mail.gmail.com>'): RawCommandMail {
    return {
      uid,
      headers: [
        'Authentication-Results: mx.google.com; dkim=pass header.d=gmail.com',
        'From: Nico <nico@gmail.com>',
        'Subject: [asistenta] hola',
        `Message-ID: ${msgId}`,
        'References: <root1@mail.gmail.com>',
      ].join('\r\n'),
      text: 'Dime que hay hoy',
      size: 1024,
    };
  }

  it('setupEmailChannel pasa stateDir a EmailChannel y persiste hilos entre reinicios', async () => {
    const stateDir = makeTempDir('pa-email-setup-');
    const sent: Array<{ text: string; inReplyTo?: string }> = [];
    const batch: RawCommandMail[] = [validMail()];

    const setup = await setupEmailChannel({
      env: {
        PA_CORREO_CANAL: '1',
        PA_CORREO_CANAL_REMITENTES: 'nico@gmail.com',
      },
      stateDir,
      loadRead: async () => ({ address: 'asis@gmail.com' }) as never,
      loadSend: async () => ({ address: 'asis@gmail.com' }) as never,
      poll: async () => batch.splice(0),
      send: async (_acc, req) => {
        sent.push({ text: req.text, inReplyTo: req.inReplyTo });
        return { ok: true, id: '<r1@asistenta>' };
      },
      audit: () => {},
    });

    expect(setup.channel).not.toBeNull();
    if (!setup.channel) return;
    await setup.channel.start({ onMessage: async () => {} } as never);
    await setup.channel.stop();

    expect(existsSync(join(stateDir, 'correo-threads.json'))).toBe(true);

    // Nuevo arranque sin volver a leer correos: sigue recordando el hilo gracias a stateDir.
    const setup2 = await setupEmailChannel({
      env: {
        PA_CORREO_CANAL: '1',
        PA_CORREO_CANAL_REMITENTES: 'nico@gmail.com',
      },
      stateDir,
      loadRead: async () => ({ address: 'asis@gmail.com' }) as never,
      loadSend: async () => ({ address: 'asis@gmail.com' }) as never,
      poll: async () => [],
      send: async (_acc, req) => {
        sent.push({ text: req.text, inReplyTo: req.inReplyTo });
        return { ok: true, id: '<r2@asistenta>' };
      },
      audit: () => {},
    });
    expect(setup2.channel).not.toBeNull();
    const id = await setup2.channel?.send({
      channel: 'correo',
      account: 'asis@gmail.com',
      chatId: 'correo:nico@gmail.com',
      threadId: '<root1@mail.gmail.com>',
      text: 'Respuesta tras reinicio',
    });
    expect(id).toBe('<r2@asistenta>');
    expect(sent).toEqual([{ text: 'Respuesta tras reinicio', inReplyTo: '<m1@mail.gmail.com>' }]);
  });

  it('EmailChannel.send limpia las marcas internas cuando format === "marks"', async () => {
    const sent: string[] = [];
    const ch = new EmailChannel('nico@gmail.com', {
      config: { allow: ['nico@gmail.com'], authserv: 'mx.google.com' },
      poll: async () => [validMail()],
      send: async (req) => {
        sent.push(req.text);
        return { ok: true, id: '<r1@asistenta>' };
      },
      audit: () => {},
    });
    await ch.start({ onMessage: async () => {} } as never);
    await ch.stop();

    await ch.send({
      channel: 'correo',
      account: 'nico@gmail.com',
      chatId: 'correo:nico@gmail.com',
      threadId: '<root1@mail.gmail.com>',
      text: '**Resumen**\n> Nota *importante* con `codigo` y ~~viejo~~ en [la web](https://ejemplo.es)',
      format: 'marks',
    });

    expect(sent[0]).toBe(
      'Resumen\nNota importante con codigo y viejo en la web (https://ejemplo.es)',
    );
    expect(sent[0]).not.toContain('**');
    expect(sent[0]).not.toContain('`');
    expect(sent[0]).not.toContain('~~');
  });
});

describe('TelegramChannel.finishDraft: HTML y botones', () => {
  it('aplica format marks como HTML y adjunta botones incluso si el borrador tenia el mismo texto crudo', async () => {
    vi.useFakeTimers();
    const channel = new TelegramChannel({ token: 'test-token', allowedUserIds: [7] });
    const raw = '**Hola** <Ana> con `valor`';

    await channel.streamDraft(42, '7', raw);
    const finish = channel.finishDraft(42, '200', raw, {
      format: 'marks',
      buttons: [
        { label: 'Si', action: 'qr:yes' },
        { label: 'No', action: 'qr:no' },
        { label: 'Abrir', action: 'url:https://ejemplo.es' },
      ],
      buttonsPerRow: 2,
    });
    await vi.advanceTimersByTimeAsync(1_200);
    await finish;

    expect(mocks.tgState.edits).toHaveLength(1);
    expect(mocks.tgState.edits[0]).toMatchObject({
      chatId: 42,
      messageId: 200,
      text: '<b>Hola</b> &lt;Ana&gt; con <code>valor</code>',
      parseMode: 'HTML',
    });
    expect(mocks.tgState.edits[0]?.replyMarkup?.inline_keyboard).toEqual([
      [
        { text: 'Si', callback_data: 'qr:yes' },
        { text: 'No', callback_data: 'qr:no' },
      ],
      [{ text: 'Abrir', url: 'https://ejemplo.es' }],
    ]);
  });

  it('si Telegram rechaza las entidades HTML en finishDraft, cae a texto plano conservando botones', async () => {
    vi.useFakeTimers();
    const channel = new TelegramChannel({ token: 'test-token', allowedUserIds: [7] });

    await channel.streamDraft(42, undefined, 'parcial');
    mocks.tgState.editErrors.push(
      new mocks.FakeGrammyError(400, "Bad Request: can't parse entities: Unsupported start tag"),
    );
    const finish = channel.finishDraft(42, '200', '**Hecho**: `ok`', {
      format: 'marks',
      buttons: [{ label: 'Reintentar', action: 'retry:1' }],
    });
    await vi.advanceTimersByTimeAsync(2_500);
    await finish;

    expect(mocks.tgState.edits).toHaveLength(1);
    expect(mocks.tgState.edits[0]).toMatchObject({
      chatId: 42,
      messageId: 200,
      text: 'Hecho: ok',
      parseMode: undefined,
    });
    expect(mocks.tgState.edits[0]?.replyMarkup?.inline_keyboard).toEqual([
      [{ text: 'Reintentar', callback_data: 'retry:1' }],
    ]);
  });

  it('en respuesta larga partida en varios trozos, los botones van solo en el ultimo trozo', async () => {
    vi.useFakeTimers();
    const channel = new TelegramChannel({ token: 'test-token', allowedUserIds: [7] });

    await channel.streamDraft(42, '7', 'parcial');
    const long = `**Inicio** ${'a'.repeat(3980)} ${'b'.repeat(200)} **Fin**`;
    const finish = channel.finishDraft(42, '200', long, {
      format: 'marks',
      buttons: [{ label: 'Ver todo', action: 'more:tok1' }],
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await finish;

    expect(mocks.tgState.edits).toHaveLength(1);
    expect(mocks.tgState.edits[0]?.replyMarkup).toBeUndefined();
    expect(mocks.tgState.edits[0]?.parseMode).toBe('HTML');

    const extra = mocks.tgState.sent.slice(1);
    expect(extra.length).toBeGreaterThanOrEqual(1);
    expect(extra.at(-1)?.parseMode).toBe('HTML');
    expect(extra.at(-1)?.threadId).toBe(7);
    expect(extra.at(-1)?.replyMarkup?.inline_keyboard).toEqual([
      [{ text: 'Ver todo', callback_data: 'more:tok1' }],
    ]);
  });
});

describe('wantsTvScreenshot: captura de pantalla de la tele', () => {
  it('reconoce peticiones claras de captura o pantalla de la tele', () => {
    expect(wantsTvScreenshot).toBe(wantsTvScreenshotFastPath);
    for (const phrase of [
      'pantalla de tv',
      'pantalla de la tele',
      'captura de la tv',
      'enséñame la tele',
      'enséñame la pantalla de la tele',
      'muéstrame la tele',
      'mándame una captura de la tv',
      'haz una captura de pantalla de la tele',
      'foto de la tele',
      '¿me pasas la pantalla de la tele?',
      'enséñame qué hay en la tele',
      'captura de la tele del salón',
      'quiero ver la pantalla de la tele',
    ]) {
      expect(wantsTvScreenshot(phrase), phrase).toBe(true);
    }
  });

  it('no confunde PC, preguntas, ordenes normales ni peticiones diferidas', () => {
    for (const phrase of [
      'captura de pantalla',
      'enséñame la pantalla del ordenador',
      'pantalla del pc',
      'quiero ver la tele',
      '¿qué hay en la tele?',
      'apaga la tele',
      'pon la pantalla de inicio',
      'captura de la tele en 5 minutos',
      '¿por qué la pantalla de la tele se ve negra?',
      'captura de la tele\ny del ordenador',
    ]) {
      expect(wantsTvScreenshot(phrase), phrase).toBe(false);
    }
  });
});
