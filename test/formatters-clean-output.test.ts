import { describe, expect, it } from 'vitest';
import {
  cleanForTelegram,
  dropEnglishMonologue,
  friendlyError,
  stripMarks,
  telegramHtml,
} from '../src/channels/formatters.js';

describe('cleanForTelegram: higiene de protocolo, reglas y escapes', () => {
  it('elimina bloques <think>, <tool_call>, [object Object] y <|im_end|> aunque se llame directo', () => {
    const raw = [
      '<think>razonamiento interno',
      'en dos líneas</think>',
      'Resultado listo.',
      '<tool_call>{"name":"search"}</tool_call>',
      '[object Object]',
      'Segundo párrafo.',
      '<|im_end|>',
    ].join('\n');

    expect(cleanForTelegram(raw)).toBe('Resultado listo.\n\nSegundo párrafo.');
    expect(cleanForTelegram(raw, { keepMarks: true })).toBe(
      'Resultado listo.\n\nSegundo párrafo.',
    );
  });

  it('elimina <think> inicial antes de detectar monólogo en inglés pegado', () => {
    const raw = '<think>oculto</think>Let me use the browser to check.Hay tren a las 9:00.';
    expect(cleanForTelegram(raw)).toBe('Hay tren a las 9:00.');
  });

  it('elimina reglas horizontales (---, ***, ___) fuera de cercas de código', () => {
    const input = [
      'Primera sección',
      '',
      '---',
      '',
      '***',
      '  ___  ',
      '',
      '```md',
      '---',
      '***',
      '___',
      '```',
      '',
      'Última sección',
    ].join('\n');

    expect(cleanForTelegram(input)).toBe(
      ['Primera sección', '', '```md', '---', '***', '___', '```', '', 'Última sección'].join(
        '\n',
      ),
    );
  });

  it('elimina encabezados vacíos y viñetas vacías fuera de cercas', () => {
    const input = [
      '###',
      '##   ',
      'Título real',
      '- ',
      '  *  ',
      '+',
      '•   ',
      '- Elemento válido',
      '```',
      '###',
      '-',
      '```',
    ].join('\n');

    expect(cleanForTelegram(input)).toBe(
      ['Título real', '- Elemento válido', '```', '###', '-', '```'].join('\n'),
    );
  });

  it('desescapa puntuación markdown fuera de código en línea y preserva rutas Windows', () => {
    expect(cleanForTelegram('\\*hola\\* y \\# título y \\_sub\\_ y \\[uno\\]')).toBe(
      '*hola* y # título y _sub_ y [uno]',
    );
    expect(cleanForTelegram('Usa `\\*literal\\*` y \\*normal\\*')).toBe(
      'Usa \\*literal\\* y *normal*',
    );
    expect(cleanForTelegram('Usa `\\*literal\\*` y \\*normal\\*', { keepMarks: true })).toBe(
      'Usa `\\*literal\\*` y *normal*',
    );
    expect(
      telegramHtml(cleanForTelegram('\\*cursiva\\* y \\# etiqueta', { keepMarks: true })),
    ).toBe('<i>cursiva</i> y # etiqueta');

    const winPath = 'Archivo guardado en C:\\Users\\nico\\doc.txt y C:\\new\\test\\notes.md';
    expect(cleanForTelegram(winPath)).toBe(winPath);
    expect(cleanForTelegram(winPath, { keepMarks: true })).toBe(winPath);
  });

  it('no modifica escapes dentro de cercas de código', () => {
    const fenced = '```txt\n\\*literal\\*\n\\# literal\nC:\\Users\\nico\\doc.txt\n```';
    expect(cleanForTelegram(fenced)).toBe(fenced);
  });
});

describe('stripMarks: deduplicación de enlaces redundantes', () => {
  it('evita duplicar la URL cuando la etiqueta coincide con el destino', () => {
    expect(stripMarks('[https://x.com](https://x.com)')).toBe('https://x.com');
    expect(stripMarks('[ https://x.com ](https://x.com)')).toBe('https://x.com');
    expect(stripMarks('[x.com](https://x.com)')).toBe('https://x.com');
    expect(stripMarks('[x.com](http://x.com)')).toBe('http://x.com');
  });

  it('mantiene «etiqueta (url)» cuando el texto aporta información distinta', () => {
    expect(stripMarks('Mira [la tienda](https://x.com)')).toBe('Mira la tienda (https://x.com)');
  });
});

describe('dropEnglishMonologue: arranques de razonamiento pegados', () => {
  it.each([
    [
      'First, let me check the file.Hay un error en la línea 5.',
      'Hay un error en la línea 5.',
    ],
    [
      "Now I'll run the command.Ya está hecho el cambio.",
      'Ya está hecho el cambio.',
    ],
    [
      'Wait, let me look at the status.Ya está todo listo.',
      'Ya está todo listo.',
    ],
    [
      'Okay, let me use the browser.Hay dos trenes para hoy.',
      'Hay dos trenes para hoy.',
    ],
    [
      'I should check the page first.Aquí tienes el resumen.',
      'Aquí tienes el resumen.',
    ],
  ])('recorta %j → %j', (input, expected) => {
    expect(dropEnglishMonologue(input)).toBe(expected);
    expect(cleanForTelegram(input)).toBe(expected);
  });

  it('deja intacta la prosa legítima en inglés', () => {
    const prose = 'First, let me thank you for your help. It was great.';
    expect(dropEnglishMonologue(prose)).toBe(prose);
    const status = 'I should check the status tomorrow. Thank you.';
    expect(dropEnglishMonologue(status)).toBe(status);
  });
});

describe('friendlyError: oculta errores crudos de SQLite, HTML y spawn/comandos', () => {
  it('oculta detalles internos de SQLITE_ERROR y SQLITE_CONSTRAINT', () => {
    for (const msg of [
      'SQLITE_ERROR: no such table: reminders',
      'SQLITE_CONSTRAINT: UNIQUE constraint failed: goals.id',
    ]) {
      const out = friendlyError(new Error(msg));
      expect(out).not.toMatch(/SQLITE_|reminders|goals|constraint|no such table/i);
      expect(out).toMatch(/por dentro|datos/i);
    }
  });

  it('oculta páginas HTML de error del proveedor o servicio', () => {
    for (const msg of [
      '<!DOCTYPE html>\n<html><head><title>502 Bad Gateway</title></head><body>Error</body></html>',
      '<html lang="en"><body><h1>Service error</h1></body></html>',
    ]) {
      const out = friendlyError(new Error(msg));
      expect(out).not.toMatch(/<!doctype|<html|<body|<h1/i);
      expect(out).toMatch(/proveedor|servicio/i);
    }
  });

  it('oculta spawn ENOENT y Command failed sin filtrar comandos ni rutas', () => {
    const spawnOut = friendlyError(new Error('spawn pwsh ENOENT'));
    expect(spawnOut).not.toMatch(/spawn|pwsh|ENOENT/);
    expect(spawnOut).toMatch(/comando|programa/i);

    const cmdErr = new Error(
      'Command failed: git status --porcelain\nfatal: not a git repository\n    at ChildProcess.exithandler (node:child_process:422:12)',
    );
    const cmdOut = friendlyError(cmdErr);
    expect(cmdOut).not.toMatch(/Command failed|git|porcelain|ChildProcess/);
    expect(cmdOut).toMatch(/comando|programa/i);
  });
});
