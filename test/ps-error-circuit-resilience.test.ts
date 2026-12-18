import { describe, expect, it } from 'vitest';
import { classifyCircuitError } from '../src/core/circuit-breaker.js';
import { psErrorSummary } from '../src/tools/ps-error.js';

describe('psErrorSummary: CLIXML y limpieza de secretos sin comillas', () => {
  it('decodifica CLIXML de PowerShell 5.1 y extrae la primera línea útil de Error', () => {
    const stderr = [
      '#< CLIXML',
      '<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">',
      '<S S="Verbose">Ignorable_x000D__x000A_</S>',
      '<S S="Error">Acceso denegado_x000D__x000A_</S>',
      '<S S="Error">En línea: 1 Carácter: 1_x000D__x000A_</S>',
      '</Objs>',
    ].join('');

    expect(psErrorSummary({ code: 1, stderr })).toEqual({
      code: 1,
      stderr: 'Acceso denegado',
    });
  });

  it('usa <S ...> de respaldo y decodifica entidades XML y escapes _x000A_/_x0009_', () => {
    const stderr =
      '#< CLIXML\r\n<Objs><S S="Warning">  &lt;aviso&gt;_x0009_&amp;_x000A_otra línea</S></Objs>';
    expect(psErrorSummary({ code: 1, stderr })).toEqual({
      code: 1,
      stderr: '<aviso>\t&',
    });

    const quotedXml = [
      '#< CLIXML',
      '<Objs><S S="Error">Fallo con &quot;dato sensible&quot; y &apos;otro&apos;',
      '_x000D__x000A_</S></Objs>',
    ].join('');
    expect(psErrorSummary({ code: 1, stderr: quotedXml })).toEqual({
      code: 1,
      stderr: "Fallo con '…' y '…'",
    });
  });

  it('tapa secretos sin comillas en stderr/message y omite message con cmd', () => {
    const fromStderr = psErrorSummary({
      code: 1,
      stderr: [
        'Auth fallida Bearer tok_secreto_123',
        'con github_pat_11ABCDEF0123456789 y -Password miClave123',
      ].join(' '),
    });
    expect(fromStderr.stderr).toContain('[redacted]');
    expect(fromStderr.stderr).not.toContain('tok_secreto_123');
    expect(fromStderr.stderr).not.toContain('github_pat_11ABCDEF0123456789');
    expect(fromStderr.stderr).not.toContain('miClave123');

    const moreSecrets = psErrorSummary({
      code: 2,
      stderr: [
        'token=abc12345 apikey: xyz987',
        'sk-proj-abcd1234 ghp_0123456789abcdef AIzaSyDummyKey123456',
      ].join(' '),
    });
    expect(moreSecrets.stderr).not.toContain('abc12345');
    expect(moreSecrets.stderr).not.toContain('xyz987');
    expect(moreSecrets.stderr).not.toContain('sk-proj-abcd1234');
    expect(moreSecrets.stderr).not.toContain('ghp_0123456789abcdef');
    expect(moreSecrets.stderr).not.toContain('AIzaSyDummyKey123456');

    const fromMessage = psErrorSummary(
      new Error('Fallo al llamar con Bearer my_bearer_999 y github_pat_abc123_xyz'),
    );
    expect(fromMessage.message).toContain('[redacted]');
    expect(fromMessage.message).not.toContain('my_bearer_999');
    expect(fromMessage.message).not.toContain('github_pat_abc123_xyz');

    const execFileErr = Object.assign(new Error('Command failed: powershell -Command secret'), {
      cmd: 'powershell -Command secret',
      stderr: "Ventana «Secreta» 'privada' “oculta” ‘otra’",
    });
    const summary = psErrorSummary(execFileErr);
    expect(summary.message).toBeUndefined();
    expect(summary.stderr).toBe("Ventana '…' '…' '…' '…'");
  });
});

describe('classifyCircuitError: límites, caídas y exclusión de contexto', () => {
  it('clasifica resource_exhausted, rate_limit_exceeded y too many requests', () => {
    expect(classifyCircuitError('RESOURCE_EXHAUSTED: quota exceeded')).toBe('quota');
    expect(classifyCircuitError('resource_exhausted')).toBe('quota');
    expect(classifyCircuitError('rate_limit_exceeded')).toBe('rate_limit');
    expect(classifyCircuitError('Too Many Requests')).toBe('rate_limit');
  });

  it('clasifica HTTP 529 overloaded y upstream request timed out como outage', () => {
    expect(classifyCircuitError('HTTP 529 overloaded')).toBe('outage');
    expect(classifyCircuitError('upstream request timed out')).toBe('outage');
  });

  it('devuelve null para desbordamientos de contexto para no penalizar modelos sanos', () => {
    expect(classifyCircuitError('context_length_exceeded')).toBeNull();
    expect(classifyCircuitError('context_window_exceeded')).toBeNull();
    expect(classifyCircuitError('max_tokens_exceeded')).toBeNull();
  });
});
