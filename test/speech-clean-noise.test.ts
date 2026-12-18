import { describe, expect, it, vi } from 'vitest';
import { trimForSpeech } from '../src/daemon/speech-text.js';
import { type EventoVoz, turnoVoz } from '../src/webui/voz-turno.js';

const mp3 = { mimeType: 'audio/mpeg', data: Buffer.from('audio') };

describe('trimForSpeech: limpieza de ruido técnico y protocolo', () => {
  it('elimina etiquetas de pensamiento, tool_call, restos de protocolo y prefijos de voz', () => {
    const entrada = [
      '[Por voz desde /voz, transcrito: contesta en 1 a 3 frases] ',
      '<think>Razonamiento interno secreto.</think>',
      '<tool_call>{"name":"shell","args":{"cmd":"dir"}}</tool_call>',
      'Resultado listo.',
      '[object Object]',
      '<|im_end|>',
    ].join('\n');
    expect(trimForSpeech(entrada)).toBe('Resultado listo.');
    expect(trimForSpeech('[Nota de voz transcrita]: Hola, todo bien.')).toBe('Hola, todo bien.');
  });

  it('elimina rutas de Windows, UNC, file://, UUIDs, hashes largos y separadores', () => {
    const sha = '3a7bd3e2360a3d29eea436fcfb7e44c735d117c4';
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const entrada = [
      'Revisé C:\\Users\\nico\\asistenta\\src\\cli.ts y file:///C:/a/b.',
      '---',
      'También \\\\servidor\\carpeta\\informe.txt.',
      '***',
      `El id ${uuid}, y el commit ${sha}, ya están listos.`,
      '___',
    ].join('\n');
    const out = trimForSpeech(entrada);
    expect(out).not.toContain('C:\\');
    expect(out).not.toContain('file://');
    expect(out).not.toContain('servidor');
    expect(out).not.toContain(uuid);
    expect(out).not.toContain(sha);
    expect(out).not.toContain('---');
    expect(out).not.toContain('***');
    expect(out).not.toContain('___');
    expect(out).toBe('Revisé y. También. El id, y el commit, ya están listos.');
  });

  it('mantiene números, precios, horas, temperaturas y comparaciones', () => {
    expect(trimForSpeech('Son 1.500 € a las 10:30, -5 grados.')).toBe(
      'Son 1.500 € a las 10:30, -5 grados.',
    );
    expect(trimForSpeech('a < b y c > d')).toBe('a < b y c d');
  });

  it('limpia puntuación duplicada sin romper los puntos suspensivos de truncado', () => {
    expect(trimForSpeech('Mira 550e8400-e29b-41d4-a716-446655440000 , por favor..')).toBe(
      'Mira, por favor.',
    );
    expect(trimForSpeech('Uno, 550e8400-e29b-41d4-a716-446655440000, dos.')).toBe('Uno, dos.');
    const largo = trimForSpeech('Frase suficientemente larga para probar el corte. '.repeat(30));
    expect(largo.endsWith('....')).toBe(true);
  });
});

describe('turnoVoz: salida hablada y escrita limpia', () => {
  it('pasa texto hablado limpio a deps.speak y limpia la burbuja escrita', async () => {
    const eventos: EventoVoz[] = [];
    const speak = vi.fn(async () => mp3);
    await turnoVoz(
      Buffer.alloc(10),
      'audio/wav',
      {
        transcribe: async () => 'dime la web',
        chat: async (_t, { onDelta }) => {
          onDelta('<think>Voy a contestar sin rodeos.</think>\n');
          onDelta('**Hola** [web](https://ejemplo.com). ');
          return {
            text: '<think>Voy a contestar sin rodeos.</think>\n**Hola** [web](https://ejemplo.com).',
          };
        },
        speak,
      },
      (e) => eventos.push(e),
      { inicio: Date.now(), recibirMs: 0 },
    );
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith('Hola web.');
    const fin = eventos.find((e) => e.tipo === 'fin');
    expect(fin?.tipo === 'fin' ? fin.text : '').toBe('**Hola** [web](https://ejemplo.com).');
    const frases = eventos.filter((e) => e.tipo === 'frase').map((e) => e.texto);
    expect(frases).toEqual(['Hola web.']);
  });

  it('omite deps.speak si el fragmento solo contiene protocolo o una URL', async () => {
    const eventos: EventoVoz[] = [];
    const speak = vi.fn(async () => mp3);
    await turnoVoz(
      Buffer.alloc(10),
      'audio/wav',
      {
        transcribe: async () => 'manda enlace',
        chat: async (_t, { onDelta }) => {
          onDelta('https://ejemplo.com/solo-enlace ');
          onDelta('<think>nada audible</think>\n');
          return {
            text: 'https://ejemplo.com/solo-enlace\n<think>nada audible</think>',
          };
        },
        speak,
      },
      (e) => eventos.push(e),
      { inicio: Date.now(), recibirMs: 0 },
    );
    expect(speak).not.toHaveBeenCalled();
    expect(eventos.some((e) => e.tipo === 'frase')).toBe(false);
    const fin = eventos.find((e) => e.tipo === 'fin');
    expect(fin?.tipo === 'fin' ? fin.text : '').toBe('https://ejemplo.com/solo-enlace');
  });

  it('en modo json también limpia el resto enviado a deps.speak', async () => {
    const speak = vi.fn<(text: string) => Promise<typeof mp3>>(async () => mp3);
    await turnoVoz(
      Buffer.alloc(10),
      'audio/wav',
      {
        transcribe: async () => 'resumen',
        chat: async () => ({
          text: 'Primera frase suficientemente larga para cortar aquí. Mira **este** [enlace](https://ejemplo.com).',
        }),
        speak,
      },
      () => {},
      { inicio: Date.now(), recibirMs: 0 },
      'json',
    );
    await new Promise((r) => setImmediate(r));
    expect(speak.mock.calls.map((c) => c[0])).toEqual([
      'Primera frase suficientemente larga para cortar aquí.',
      'Mira este enlace.',
    ]);
  });
});
