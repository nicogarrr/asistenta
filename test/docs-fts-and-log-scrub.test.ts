import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { redact, scrubLogText } from '../src/log.js';
import { DocMemory } from '../src/memory/docs.js';

const dirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('DocMemory FTS5 crash guards', () => {
  it('survives tricky punctuation in search and chunksForSearch', async () => {
    const dir = makeTempDir('docs-fts-punct-');
    const mem = new DocMemory({
      dbPath: join(dir, 'docs.sqlite'),
      directory: join(dir, 'mirror'),
    });
    try {
      await mem.index(
        'chat-1',
        { fileId: 'f1', name: 'guia.txt', mimeType: 'text/plain' },
        Buffer.from('guia de C++ y quote foo bar con operadores OR NOT'),
      );

      for (const query of ['C++', '"quote"', 'foo:bar*', 'OR NOT']) {
        expect(() => mem.search('chat-1', query)).not.toThrow();
        expect(() => mem.chunksForSearch(['chat-1'], query)).not.toThrow();
        expect(Array.isArray(mem.search('chat-1', query))).toBe(true);
        expect(Array.isArray(mem.chunksForSearch(['chat-1'], query))).toBe(true);
      }

      expect(mem.search('chat-1', 'foo:bar*')).toHaveLength(1);
      expect(mem.chunksForSearch(['chat-1'], '"quote"')).toHaveLength(1);
    } finally {
      mem.close();
    }
  });

  it('returns [] gracefully instead of throwing when doc_chunks FTS throws', async () => {
    const dir = makeTempDir('docs-fts-drop-');
    const dbPath = join(dir, 'docs.sqlite');
    const mem = new DocMemory({
      dbPath,
      directory: join(dir, 'mirror'),
    });
    try {
      await mem.index(
        'chat-1',
        { fileId: 'f2', name: 'nota.txt', mimeType: 'text/plain' },
        Buffer.from('contenido buscable antes de corromper'),
      );
      const saboteur = new DatabaseSync(dbPath);
      saboteur.exec('DROP TABLE doc_chunks');
      saboteur.close();

      expect(() => mem.search('chat-1', 'contenido')).not.toThrow();
      expect(mem.search('chat-1', 'contenido')).toEqual([]);

      expect(() => mem.chunksForSearch(['chat-1'], 'contenido')).not.toThrow();
      expect(mem.chunksForSearch(['chat-1'], 'contenido')).toEqual([]);
    } finally {
      mem.close();
    }
  });
});

describe('scrubLogText and redact expanded secret patterns', () => {
  const jwt =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IlRlc3QifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  // 34 chars total (AIza + 30) and 39 chars total (AIza + 35)
  const gkey34 = 'AIzaSyA1234567890abcdefghijklmnopq';
  const gkey39 = 'AIzaSyA1234567890abcdefghijklmnopqrstuv';
  const tgShort = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PAL';
  const tgFull = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ';

  it('redacts JWTs in scrubLogText and redact', () => {
    const out = scrubLogText(`auth failed for token ${jwt} on login`);
    expect(out).toBe('auth failed for token [redacted] on login');
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');

    const fields = redact({ detail: `session=${jwt}`, err: new Error(`jwt ${jwt}`) });
    expect(JSON.stringify(fields)).not.toContain('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c');
  });

  it('redacts PowerShell secret flags with quoted and unquoted values', () => {
    const cmd1 = 'Connect-Service -User nico -Password "mi clave secreta" -Region eu';
    const cmd2 = "Invoke-Api -Token 'tok_secret_123' -ApiKey key_abc123; Write-Host ok";
    const cmd3 = 'Start-Job -Pass hunter2 -Secret sec123 -Credential credVal | Out-Null';

    expect(scrubLogText(cmd1)).toBe('Connect-Service -User nico -Password [redacted] -Region eu');
    expect(scrubLogText(cmd2)).toBe('Invoke-Api -Token [redacted] -ApiKey [redacted]; Write-Host ok');
    expect(scrubLogText(cmd3)).toBe(
      'Start-Job -Pass [redacted] -Secret [redacted] -Credential [redacted] | Out-Null',
    );

    const fields = redact({ stderr: 'failed with -Password "p@ss" and -Token tok_xyz' });
    expect(fields.stderr).toBe('failed with -Password [redacted] and -Token [redacted]');
  });

  it('redacts PowerShell colon flags and escaped quotes without hiding other arguments', () => {
    const command = "Invoke-Api -Password:'part1''part2' -Token:" + String.fromCharCode(34) + 'left' + String.fromCharCode(96) + '"right" -Region eu';
    expect(scrubLogText(command)).toBe('Invoke-Api -Password=[redacted] -Token=[redacted] -Region eu');
    expect(scrubLogText('Invoke-Api -Token:"left""right" -Region eu')).toBe(
      'Invoke-Api -Token=[redacted] -Region eu',
    );
  });

  it('redacts Google AIza keys (30+ suffix chars) and Telegram bot tokens', () => {
    expect(scrubLogText(`key ${gkey34} and ${gkey39}`)).toBe('key [redacted] and [redacted]');
    expect(scrubLogText(`bots ${tgShort} and ${tgFull}`)).toBe('bots [redacted] and [redacted]');

    const fields = redact({ msg: `err ${gkey39}`, bot: tgShort });
    expect(JSON.stringify(fields)).not.toContain(gkey39);
    expect(JSON.stringify(fields)).not.toContain(tgShort);
  });

  it('preserves innocent keys like input_tokens and normal log strings', () => {
    const plain = 'turno completado en 120ms con input_tokens=450 y keyboards=2';
    expect(scrubLogText(plain)).toBe(plain);

    const fields = redact({
      input_tokens: 450,
      output_tokens: 80,
      keyboards: 2,
      status: 'ok',
      note: 'sin secretos aquí',
    });
    expect(fields).toEqual({
      input_tokens: 450,
      output_tokens: 80,
      keyboards: 2,
      status: 'ok',
      note: 'sin secretos aquí',
    });
  });
});
