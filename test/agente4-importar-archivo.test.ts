import { describe, expect, it, vi } from 'vitest';
import type { Inbound } from '../src/channels/types.js';
import { createMemoryImport } from '../src/daemon/memory-import.js';
import {
  IMPORT_HEADER,
  importTextFromFile,
  isImportFile,
  isImportPaste,
  planImport,
} from '../src/memory/importar.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const file: Inbound = {
  channel: 'telegram',
  account: 'bot',
  chatId: '42',
  userId: '42',
  text: '',
  authorised: true,
  messageId: '1',
  receivedAt: '2026-12-01T00:00:00Z',
  documentName: 'memoria.txt',
  documentFileId: 'doc',
};

function setup(content: string) {
  const appendEntry = vi.fn(() => ({ ok: true }));
  const download = vi.fn(async () => enc(content));
  const say = vi.fn(async () => null);
  const commands = createMemoryImport({
    snapshot: { maxChars: 2000, load: () => '', appendEntry },
    isOwner: (inbound) => inbound.userId === '42' && inbound.chatId === '42',
    download,
    say,
  });
  return { ...commands, appendEntry, download, say };
}

/**
 * /memoria importar solo leía lo pegado en el chat: el .txt que da ChatGPT o un export en
 * .json mandado como archivo no se leía. Ahora el archivo vale igual que lo pegado.
 */
describe('/memoria importar con un archivo', () => {
  it('qué archivos lee', () => {
    expect(isImportFile('memoria.txt')).toBe(true);
    expect(isImportFile('memoria.JSON')).toBe(true);
    expect(isImportFile('notas.md')).toBe(true);
    expect(isImportFile(undefined, 'text/plain')).toBe(true);
    expect(isImportFile('foto.jpg', 'image/jpeg')).toBe(false);
    expect(isImportFile('informe.pdf', 'application/pdf')).toBe(false);
  });

  it('un .txt con la respuesta de ChatGPT (con BOM y saltos de Windows) se lee como lo pegado', () => {
    const got = importTextFromFile(
      'chatgpt.txt',
      'text/plain',
      enc(`\uFEFF${IMPORT_HEADER}\r\n- Vivo en Gijón\r\n- Mi hermana se llama Laura\r\n`),
    );
    expect('text' in got && isImportPaste(got.text)).toBe(true);
    const plan = planImport((got as { text: string }).text, []);
    expect(plan.nuevos).toEqual(['Vivo en Gijón', 'Mi hermana se llama Laura']);
  });

  it.each([
    ['lista de textos', ['Vivo en Gijón', 'Soy del Sporting']],
    ['objetos con content', [{ content: 'Vivo en Gijón' }, { content: 'Soy del Sporting', id: 2 }]],
    ['{"memories": [...]}', { memories: [{ text: 'Vivo en Gijón' }, 'Soy del Sporting'] }],
  ])('un .json: %s', (_name, data) => {
    const got = importTextFromFile('export.json', 'application/json', enc(JSON.stringify(data)));
    expect('text' in got).toBe(true);
    const text = (got as { text: string }).text;
    expect(isImportPaste(text)).toBe(true);
    expect(planImport(text, []).nuevos).toEqual(['Vivo en Gijón', 'Soy del Sporting']);
  });

  it('el historial entero de ChatGPT (conversations.json) no es su memoria: lo dice', () => {
    const got = importTextFromFile(
      'conversations.json',
      'application/json',
      enc(JSON.stringify([{ title: 'x', mapping: {} }])),
    );
    expect('error' in got && got.error).toContain('historial entero');
  });

  it('JSON roto, vacío o enorme: un error claro', () => {
    expect('error' in importTextFromFile('a.json', undefined, enc('{roto'))).toBe(true);
    expect('error' in importTextFromFile('a.txt', undefined, enc('   '))).toBe(true);
    expect('error' in importTextFromFile('a.txt', undefined, new Uint8Array(1_000_001))).toBe(true);
    expect('error' in importTextFromFile('a.json', undefined, enc('{"x": 1}'))).toBe(true);
  });

  it('sin cabecera necesita el comando y la confirmación del dueño en el mismo hilo', async () => {
    const { answerImport, cmdImportar, say, appendEntry } = setup('- Vivo en Gijón');
    expect(await answerImport(file)).toBe(false);
    expect(say).not.toHaveBeenCalled();
    await cmdImportar(file, '');
    expect(say).toHaveBeenCalledWith(file, expect.stringContaining('Vivo en Gijón'), {
      quote: true,
    });
    const yes = { ...file, text: 'sí' };
    expect(await answerImport({ ...yes, userId: '99' })).toBe(false);
    expect(await answerImport({ ...yes, threadId: '1' })).toBe(false);
    expect(appendEntry).not.toHaveBeenCalled();
    expect(await answerImport(yes)).toBe(true);
    expect(await answerImport(yes)).toBe(false);
    expect(appendEntry).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Vivo en Gijón'));
  });

  it('con cabecera muestra la vista previa sin comando solo al dueño', async () => {
    const { answerImport, cmdImportar, download, appendEntry, say } = setup(
      [IMPORT_HEADER, '- Vivo en Gijón'].join('\n'),
    );
    const group = { ...file, chatId: '-1' };
    expect(await answerImport(group)).toBe(false);
    await cmdImportar(group, '');
    expect(download).not.toHaveBeenCalled();
    expect(await answerImport(file)).toBe(true);
    expect(say).toHaveBeenLastCalledWith(file, expect.stringContaining('Vivo en Gijón'), {
      quote: true,
    });
    expect(appendEntry).not.toHaveBeenCalled();
  });
});
