import { describe, expect, it } from 'vitest';
import { approvalReasonSpanish, formatApproval, redactSecrets } from '../src/approval-text.js';
import {
  isContextOverflow,
  isQuotaError,
  isTransientProviderError,
  retryAfterMs,
} from '../src/core/retry.js';

const call = (tool: string, args: Record<string, unknown>) => ({
  tool,
  args,
  actor: 'asistenta',
});

describe('approval-text: expanded secret redaction & fail-closed', () => {
  const tokens = [
    ['GitHub fine-grained PAT', 'github_pat_11AAAAAA00000000000000_abcdefghijklmnopqrstuvwxyz'],
    ['GitHub OAuth token', 'gho_1234567890abcdefghijklmnopqrstuvwxyz'],
    ['GitHub user-to-server token', 'ghu_1234567890abcdefghijklmnopqrstuvwxyz'],
    ['GitHub server-to-server token', 'ghs_1234567890abcdefghijklmnopqrstuvwxyz'],
    ['GitHub refresh token', 'ghr_1234567890abcdefghijklmnopqrstuvwxyz'],
    ['Google API key', 'AIzaSyDummyKeyValueForTests1234567890abc'],
    ['Telegram bot token', '123456789:AAH1234567890abcdefghijklmnopqrstuvwxyz'],
  ] as const;

  it.each(tokens)('redacts %s in prose and fails closed in shell & tool args', (_label, token) => {
    const redacted = redactSecrets(`using token ${token} now`);
    expect(redacted).toBe('using token [redacted] now');
    expect(redacted).not.toContain(token);

    const shellApproval = formatApproval(
      call('shell', { command: `curl -H "X-Token: ${token}" https://example.com` }),
      'runs a shell command',
    );
    expect(shellApproval.complete).toBe(false);
    expect(shellApproval.question).toContain('DENEGADA');
    expect(shellApproval.question).not.toContain(token);

    const argsApproval = formatApproval(
      call('http_fetch', { url: 'https://example.com', header: token }),
      'external network request',
    );
    expect(argsApproval.complete).toBe(false);
    expect(argsApproval.question).toContain('DENEGADA');
    expect(argsApproval.question).not.toContain(token);
  });
});

describe('approvalReasonSpanish: new translations & passthrough', () => {
  it.each([
    ['writes or modifies a file', 'Crea o modifica un archivo en este PC'],
    ['deletes a file', 'Borra un archivo en este PC'],
    ['sends a message', 'Envía un mensaje externo'],
    ['external network request', 'Hace una petición de red externa'],
    ['tainted by external content', 'La acción viene después de leer contenido externo'],
    ['runs an external MCP tool', 'Ejecuta una herramienta externa (MCP)'],
    ['modifies system configuration', 'Modifica configuración del sistema'],
  ])('translates %s', (reason, expected) => {
    expect(approvalReasonSpanish(reason)).toBe(expected);
  });

  it('passes through unknown reasons unchanged', () => {
    expect(approvalReasonSpanish('custom policy check')).toBe('custom policy check');
    expect(approvalReasonSpanish('Motivo ya en español')).toBe('Motivo ya en español');
  });
});

describe('retry classifiers: quota, transient & billing separation', () => {
  it.each([
    'RESOURCE_EXHAUSTED: quota exceeded for project',
    'error code rate_limit_exceeded on model',
    'Too Many Requests from client IP',
  ])('treats %s as both quota and transient provider error', (message) => {
    expect(isQuotaError(message)).toBe(true);
    expect(isTransientProviderError(message)).toBe(true);
  });

  it.each([
    '402 Payment Required',
    'HTTP 402: resource_exhausted due to billing',
    '402 insufficient funds: rate_limit_exceeded',
  ])('returns false on 402 billing denial (%s)', (message) => {
    expect(isQuotaError(message)).toBe(false);
    expect(isTransientProviderError(message)).toBe(false);
  });
});

describe('isContextOverflow', () => {
  it.each([
    'error: context_length_exceeded',
    'model error: context_window_exceeded',
    'provider returned max_tokens_exceeded',
    'ValidationException: Input is too long for this model',
    'This request exceeds the maximum context permitted',
  ])('detects overflow pattern: %s', (message) => {
    expect(isContextOverflow(message)).toBe(true);
  });
});

describe('retryAfterMs', () => {
  it('parses ms, minutes, seconds and retry-after header', () => {
    expect(retryAfterMs('Please try again in 500ms')).toBe(500);
    expect(retryAfterMs('Please try again in 500 ms.')).toBe(500);
    expect(retryAfterMs('Rate limited, try again in 2m')).toBe(120_000);
    expect(retryAfterMs('Rate limited, try again in 2 minutes')).toBe(120_000);
    expect(retryAfterMs('Rate limited, try again in 1.5 min')).toBe(90_000);
    expect(retryAfterMs('Rate limited, try again in 1.5 minutes')).toBe(90_000);
    expect(retryAfterMs('Rate limit reached. Please try again in 2.5s.')).toBe(2_500);
    expect(retryAfterMs('429 rate limit, retry-after: 7')).toBe(7_000);
  });

  it('never returns Infinity or NaN on huge numbers', () => {
    const huge = '9'.repeat(400);
    expect(retryAfterMs(`try again in ${huge}m`)).toBeUndefined();
    expect(retryAfterMs(`retry-after: ${huge}`)).toBeUndefined();
  });
});
