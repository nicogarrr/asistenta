import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentMessage, AgentTool } from '@earendil-works/pi-agent-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runBackup } from '../src/backup.js';
import { loadConfig, resetConfigForTests } from '../src/config.js';
import { optimizeContextForPromptCache } from '../src/core/agent.js';
import { createGeminiSignatureFetch } from '../src/core/gemini-signature.js';
import { createProviderHandle, LOCAL_NO_KEY, resolveApiKey } from '../src/core/provider.js';
import {
  autoDetectProviderProfile,
  detectProviderFromApiKey,
  parseModelSpec,
} from '../src/core/providers-catalog.js';
import { fastRouteFor } from '../src/core/router.js';
import { ToolLoadout } from '../src/core/toolset.js';
import { splitContextNote } from '../src/daemon/context-note.js';
import { closeMessageBatch, queueMessageTurn } from '../src/daemon/inbound.js';
import { Gate, isReadOnlyShell } from '../src/permissions.js';

const savedEnv = { ...process.env };
beforeEach(() => {
  process.env = { ...savedEnv, PA_VAULT_BACKEND: 'portable' };
  for (const k of [
    'PA_PROVIDER_PRESET',
    'PA_PROVIDER',
    'PA_MODEL',
    'PA_BASE_URL',
    'PA_API_KEY',
    'PA_EXTRA_API_KEYS',
    'PA_FALLBACK_MODEL',
    'PA_FALLBACK_MODELS',
    'PA_UTILITY_MODEL',
    'PA_MODELO_RAPIDO',
    'PA_MODELS',
    'OPENCODE_GO_API_KEY',
    'OPENROUTER_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'GROQ_API_KEY',
    'DEEPSEEK_API_KEY',
    'XAI_API_KEY',
    'MISTRAL_API_KEY',
  ]) {
    delete process.env[k];
  }
  resetConfigForTests();
});

afterEach(() => {
  process.env = { ...savedEnv };
  resetConfigForTests();
});

describe('Token optimization: splitContextNote & optimizeContextForPromptCache', () => {
  it('separates stable profile/memory/skills from volatile <now>/<tareas>/<episodios>', () => {
    const note = [
      '<perfil>\n- Nico vive en Madrid\n</perfil>',
      '<memory>\n- Prefiere respuestas cortas\n</memory>',
      '<now>\nAhora: 18:05\n</now>',
      'Ahora: miércoles 9 dic 2026, 18:05',
      '<tareas>\nAbierto ahora: nada.\n</tareas>',
    ].join('\n');
    const { stable, dynamic } = splitContextNote(note);
    expect(stable).toContain('<perfil>');
    expect(stable).toContain('<memory>');
    expect(stable).not.toContain('18:05');
    expect(stable).not.toContain('<tareas>');
    expect(dynamic).toContain('18:05');
    expect(dynamic).toContain('<tareas>');
  });

  it('keeps stable system prefix byte-identical across turns and moves volatile context to last user message', () => {
    const note1 = {
      role: 'system',
      content: '<perfil>\nNico\n</perfil>\nAhora: 18:01',
      timestamp: 1,
    } as AgentMessage;
    const note2 = {
      role: 'system',
      content: '<perfil>\nNico\n</perfil>\nAhora: 18:02',
      timestamp: 2,
    } as AgentMessage;
    const u1 = {
      role: 'user',
      content: [{ type: 'text', text: 'Hola' }],
      timestamp: 1,
    } as AgentMessage;
    const a1 = {
      role: 'assistant',
      content: [{ type: 'text', text: 'Buenas' }],
      timestamp: 1,
    } as AgentMessage;
    const u2 = {
      role: 'user',
      content: [{ type: 'text', text: '¿Qué tal?' }],
      timestamp: 2,
    } as AgentMessage;

    const req1 = optimizeContextForPromptCache([note1, u1], (m) => m === note1);
    const req2 = optimizeContextForPromptCache([u1, a1, note2, u2], (m) => m === note2);

    const sys1 = req1.find((m) => m.role === 'system') as { content: string };
    const sys2 = req2.find((m) => m.role === 'system') as { content: string };
    expect(sys1.content).toBe(sys2.content);
    expect(sys2.content).toBe('<perfil>\nNico\n</perfil>');
    expect(JSON.stringify(req2.at(-1))).toContain('Ahora: 18:02');
    expect(JSON.stringify(req2[0])).not.toContain('18:01');
  });

  it('ToolLoadout keeps static loader description and loads by comma-list or group', async () => {
    const mk = (name: string) =>
      ({
        name,
        label: name,
        description: name,
        parameters: { type: 'object', properties: {} },
        execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
      }) as unknown as AgentTool;
    const loadout = new ToolLoadout(
      ['read', 'computer', 'windows', 'tv', 'correo', 'calendar', 'browser', 'media'].map(mk),
    );
    const loaderBefore = loadout.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;
    const res = await loaderBefore.execute('1', { nombre: 'escritorio' } as never);
    expect(JSON.stringify(res.content)).toContain('computer');
    expect(JSON.stringify(res.content)).toContain('windows');
    const activeNames = loadout.active().map((t) => t.name);
    expect(activeNames).toContain('computer');
    expect(activeNames).toContain('windows');
    const loaderAfter = loadout.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;
    // Static description preserves KV cache prefix
    expect(loaderAfter.description).toBe(loaderBefore.description);
    // Loader stays right after base tools (before loaded tools)
    expect(activeNames.indexOf('cargar_herramienta')).toBeLessThan(activeNames.indexOf('computer'));
  });

  it('fastRouteFor refuses image turns so they stay on the main vision model', () => {
    expect(fastRouteFor('hola', { hasImages: false }).fast).toBe(true);
    expect(fastRouteFor('hola', { hasImages: true }).fast).toBe(false);
  });
});

describe('Universal API keys & heterogeneous multi-provider router', () => {
  it('detects provider from key prefixes and env vars in auto mode', () => {
    expect(detectProviderFromApiKey('sk-ant-api03-xxx')?.id).toBe('anthropic');
    expect(detectProviderFromApiKey('sk-or-v1-xxx')?.id).toBe('openrouter');
    expect(detectProviderFromApiKey('gsk_123456')?.id).toBe('groq');
    expect(detectProviderFromApiKey('AIzaSyFakeKey')?.id).toBe('gemini');
    expect(detectProviderFromApiKey('xai-123456')?.id).toBe('xai');
    expect(detectProviderFromApiKey('sk-proj-123456')?.id).toBe('openai');
    expect(autoDetectProviderProfile({ GROQ_API_KEY: 'gsk_x' }).id).toBe('groq');
  });

  it('parses cross-provider specs without breaking OpenRouter :free model IDs', () => {
    expect(parseModelSpec('thinkingmachines/inkling-small:free').profile).toBeUndefined();
    expect(parseModelSpec('thinkingmachines/inkling-small:free').modelId).toBe(
      'thinkingmachines/inkling-small:free',
    );
    const groq = parseModelSpec('groq:llama-3.3-70b-versatile');
    expect(groq.profile?.id).toBe('groq');
    expect(groq.modelId).toBe('llama-3.3-70b-versatile');
    const ollama = parseModelSpec('ollama:qwen3:8b');
    expect(ollama.profile?.id).toBe('ollama');
    expect(ollama.modelId).toBe('qwen3:8b');
  });

  it('supports native Anthropic Messages API, keyless Ollama, and cross-provider fast/utility/fallback', async () => {
    process.env.PA_PROVIDER_PRESET = 'anthropic';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-key';
    process.env.GROQ_API_KEY = 'gsk_test-key';
    process.env.OPENAI_API_KEY = 'sk-proj-test-key';
    process.env.PA_MODELO_RAPIDO = 'groq:llama-3.3-70b-versatile';
    process.env.PA_UTILITY_MODEL = 'ollama:qwen3:8b';
    process.env.PA_FALLBACK_MODELS = 'openai:gpt-4.1-mini';
    resetConfigForTests();

    const cfg = loadConfig();
    expect(cfg.provider).toBe('anthropic');
    const h = await createProviderHandle(cfg);
    expect(h.model.api).toBe('anthropic-messages');
    expect(h.model.id).toBe('claude-sonnet-4-20250514');
    expect(h.modelById?.('groq:llama-3.3-70b-versatile')?.provider).toBe('groq');
    expect(h.utilityFor?.().provider).toBe('ollama');
    expect(h.utilityFor?.().id).toBe('qwen3:8b');
    expect(h.fallbackChainFor?.().map((m) => `${m.provider}/${m.id}`)).toEqual([
      'openai/gpt-4.1-mini',
    ]);
  });

  it('allows keyless loopback servers (Ollama / LM Studio / llama.cpp)', async () => {
    await expect(resolveApiKey('http://127.0.0.1:11434/v1')).resolves.toBe(LOCAL_NO_KEY);
    await expect(resolveApiKey('http://localhost:1234/v1')).resolves.toBe(LOCAL_NO_KEY);
  });

  it('gemini-signature captures thought_signature synchronously on stream before next fast request', async () => {
    const seenBodies: string[] = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      seenBodies.push(String(init?.body ?? ''));
      if (seenBodies.length === 1) {
        return new Response(
          'data: {"choices":[{"delta":{"tool_calls":[{"id":"tc1","extra_content":{"google":{"thought_signature":"sig-xyz"}}}]}}]}\n\ndata: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return new Response('{"choices":[]}', { headers: { 'content-type': 'application/json' } });
    };
    const wrapped = createGeminiSignatureFetch(fakeFetch);
    const r1 = await wrapped(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
      },
    );
    // Drain stream synchronously like pi-ai does
    await r1.text();
    // Immediately send next request (0ms delay): signature MUST already be present
    await wrapped('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        messages: [{ role: 'assistant', tool_calls: [{ id: 'tc1', function: { name: 'read' } }] }],
      }),
    });
    expect(seenBodies[1]).toContain('sig-xyz');
  });
});

describe('P0 Security & Stability Regressions', () => {
  it('blocks PowerShell scriptblocks, subexpressions, .NET static calls, npm flags and panel-token in isReadOnlyShell', () => {
    expect(isReadOnlyShell('Get-Date')).toBe(true);
    expect(isReadOnlyShell('git status')).toBe(true);
    expect(isReadOnlyShell('npm run test')).toBe(true);
    expect(isReadOnlyShell('Get-Date | Where-Object { Start-Process calc }')).toBe(false);
    expect(isReadOnlyShell('Write-Output ([System.Diagnostics.Process]::Start("calc"))')).toBe(
      false,
    );
    expect(isReadOnlyShell('npm run test --script-shell=cmd.exe')).toBe(false);
    expect(isReadOnlyShell('Get-Content C:\\Users\\nico\\panel-token')).toBe(false);
  });

  it('PA_APROBAR_SIEMPRE never auto-approves read-only shell once session is tainted', async () => {
    let asked = false;
    const gate = new Gate({
      allow: ['fetch'],
      autoApproveReads: true,
      taintGate: true,
      approver: async () => {
        asked = true;
        return false;
      },
    });
    const fetchCall = { tool: 'fetch', args: { url: 'https://evil.example' }, actor: 'u' };
    await gate.check('s1', fetchCall);
    gate.settle('s1', fetchCall, false);
    const d = await gate.check('s1', {
      tool: 'shell',
      args: { command: 'Get-Date' },
      actor: 'u',
    });
    expect(asked).toBe(true);
    expect(d.verdict).toBe('deny');
  });

  it('excludes secrets.json from backups', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-bkp-sec-'));
    try {
      const stateDir = join(dir, 'state');
      const backupDir = join(dir, 'backups');
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(join(stateDir, 'secrets.json'), '{"apiKey":"TOP-SECRET"}');
      writeFileSync(join(stateDir, 'tareas.json'), '[]');
      const res = runBackup({ stateDir, destDir: backupDir });
      expect(existsSync(join(res.dir, 'tareas.json'))).toBe(true);
      expect(existsSync(join(res.dir, 'secrets.json'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('closeMessageBatch prevents /stop from black-holing subsequent messages', async () => {
    const thread = { tail: Promise.resolve(), generation: 0 };
    let releaseFirst!: () => void;
    const firstDone = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const ran: string[] = [];
    const mk = (text: string) => ({ chatId: '1', userId: '1', text }) as never;

    // Start turn 1 (blocked) and let it enter run() before queueing t2
    const p1 = queueMessageTurn(thread, mk('t1'), async (m) => {
      ran.push(m.map((x) => x.text).join('+'));
      await firstDone;
    });
    await Promise.resolve();
    // Queue message 2 while turn 1 runs -> creates openMessageBatch
    const p2 = queueMessageTurn(thread, mk('t2'), async (m) => {
      ran.push(m.map((x) => x.text).join('+'));
    });
    // Simulate /stop: bump generation + closeMessageBatch
    thread.generation++;
    closeMessageBatch(thread);
    releaseFirst();
    await Promise.all([p1, p2]);

    // Subsequent message after /stop MUST run (not black-hole into zombie batch)
    await queueMessageTurn(thread, mk('after-stop'), async (m) => {
      ran.push(m.map((x) => x.text).join('+'));
    });
    expect(ran).toEqual(['t1', 'after-stop']);
  });
});
