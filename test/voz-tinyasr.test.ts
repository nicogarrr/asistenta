import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  resetSttStateForTests,
  SttError,
  SttSilence,
  setImportTransformersForTests,
  transcribeVoiceNote,
} from '../src/voice/stt.js';
import {
  createTinyasrStt,
  type MotorTinyasr,
  prepararTinyasr,
  resetTinyasrForTests,
  setMotorTinyasrForTests,
  TINYASR_ARCHIVOS,
  TINYASR_COMMIT,
  TINYASR_IDIOMA_POR_DEFECTO,
  tinyasrContexto,
  tinyasrDir,
  tinyasrFicheroOk,
  tinyasrHabilitado,
  tinyasrIdioma,
} from '../src/voice/tinyasr.js';

/** WAV mono 16 kHz con un tono (no silencio): el decodificador en proceso lo lee tal cual. */
function wav(segundos = 1, frecuencia = 220): Buffer {
  const n = Math.round(16_000 * segundos);
  const datos = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    datos.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frecuencia * i) / 16_000) * 8000), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + datos.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16_000, 24);
  h.writeUInt32LE(32_000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(datos.length, 40);
  return Buffer.concat([h, datos]);
}

function motorFalso(texto: string): MotorTinyasr {
  return {
    chunkMs: 320,
    idiomas: ['en', 'es', 'it', 'pt'],
    async transcribir() {
      return texto;
    },
    liberar() {},
  };
}

/** Whisper falso con la forma que usa el camino real (processor, tokenizer y generate). */
function whisperFalso(texto: string) {
  const pipe = async () => ({ text: ` ${texto}` });
  return Object.assign(pipe, {
    processor: async () => ({ input_features: {} }),
    tokenizer: {
      convert_tokens_to_ids: (t: string) =>
        ({ '<|startofprev|>': 1, '<|notimestamps|>': 50363 })[t] ?? 2,
      encode: () => [10],
      decode: () => texto,
    },
    model: {
      generate: async (args: {
        decoder_input_ids: number[];
        logits_processor?: Array<(i: unknown, l: { data: Float32Array }) => unknown>;
      }) => {
        for (const p of args.logits_processor ?? []) p([], { data: Float32Array.from([9, 0]) });
        return { tolist: () => [[...args.decoder_input_ids, 100]] };
      },
    },
  });
}

function transformadoresFalsos(texto: string) {
  return {
    LogLevel: { ERROR: 40 },
    env: {},
    pipeline: async () => whisperFalso(texto),
  };
}

afterEach(() => {
  resetTinyasrForTests();
  resetSttStateForTests();
  setImportTransformersForTests(null);
});

describe('tinyasr: cuándo se enciende', () => {
  it('apagado por defecto', () => {
    expect(tinyasrHabilitado({})).toBe(false);
    expect(tinyasrHabilitado({ PA_STT: 'whisper' })).toBe(false);
    expect(tinyasrHabilitado({ PA_STT_TINYASR: '0' })).toBe(false);
  });

  it('se enciende con PA_STT_TINYASR=1 o PA_STT=tinyasr', () => {
    expect(tinyasrHabilitado({ PA_STT_TINYASR: '1' })).toBe(true);
    expect(tinyasrHabilitado({ PA_STT_TINYASR: 'sí' })).toBe(true);
    expect(tinyasrHabilitado({ PA_STT: 'tinyasr' })).toBe(true);
    // PA_STT_TINYASR manda sobre PA_STT
    expect(tinyasrHabilitado({ PA_STT_TINYASR: '0', PA_STT: 'tinyasr' })).toBe(false);
  });

  it('idioma y sesgo de contexto salen del entorno', () => {
    expect(tinyasrIdioma({})).toBe(TINYASR_IDIOMA_POR_DEFECTO);
    expect(tinyasrIdioma({ PA_STT_TINYASR_LANG: 'en' })).toBe('en');
    expect(tinyasrContexto({})).toBeNull();
    expect(tinyasrContexto({ PA_STT_TINYASR_CONTEXTO: 'Chochi, Movistar' })).toEqual({
      descripcion: 'Chochi, Movistar',
    });
  });

  it('la carpeta cuelga de la de modelos', () => {
    expect(tinyasrDir('/tmp/modelos')).toBe(join('/tmp/modelos', 'tinyasr'));
  });
});

describe('tinyasr: descarga y comprobación de ficheros', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'pa-tinyasr-'));
  const bytes = (texto: string) => Buffer.from(texto);
  const manifiesto = (b: Buffer) =>
    ({
      wasm: {
        nombre: 'tinyasr.wasm',
        ruta: 'web/tinyasr.wasm',
        sha256: createHash('sha256').update(b).digest('hex'),
        bytes: b.length,
      },
    }) as unknown as typeof TINYASR_ARCHIVOS;

  it('baja lo que falta, comprueba el sha y no repite la descarga', async () => {
    const b = bytes('wasm-de-mentira');
    const llamadas: string[] = [];
    const buscar = (async (url: string) => {
      llamadas.push(url);
      return { ok: true, status: 200, arrayBuffer: async () => b } as unknown as Response;
    }) as unknown as typeof fetch;
    const carpeta = dir();

    const primera = await prepararTinyasr({
      dir: carpeta,
      archivos: manifiesto(b),
      buscar,
    });
    expect(primera.descargado).toBe(true);
    expect(readFileSync(join(carpeta, 'tinyasr.wasm'))).toEqual(b);
    // Fijado por commit, no por main: un main movido no cambia lo que corre en su PC.
    expect(llamadas[0]).toContain(TINYASR_COMMIT);

    const segunda = await prepararTinyasr({ dir: carpeta, archivos: manifiesto(b), buscar });
    expect(segunda.descargado).toBe(false);
    expect(llamadas).toHaveLength(1);
  });

  it('un fichero que no cuadra no se guarda y se dice por qué', async () => {
    const bueno = bytes('lo-que-deberia-llegar');
    const buscar = (async () =>
      ({
        ok: true,
        status: 200,
        arrayBuffer: async () => bytes('otra-cosa'),
      }) as unknown as Response) as unknown as typeof fetch;
    const carpeta = dir();
    await expect(
      prepararTinyasr({ dir: carpeta, archivos: manifiesto(bueno), buscar }),
    ).rejects.toThrow(/no cuadra/);
    expect(existsSync(join(carpeta, 'tinyasr.wasm'))).toBe(false);
  });

  it('sin red y sin ficheros, error claro en vez de traza', async () => {
    await expect(prepararTinyasr({ dir: dir(), sinRed: true })).rejects.toThrow(/falta el oído/);
  });

  it('un fichero cortado no pasa la comprobación', () => {
    const carpeta = dir();
    const ruta = join(carpeta, 'x.bin');
    writeFileSync(ruta, 'abc');
    const esperado = { sha256: createHash('sha256').update('abcdef').digest('hex'), bytes: 6 };
    expect(tinyasrFicheroOk(ruta, esperado)).toBe(false);
    writeFileSync(ruta, 'abcdef');
    expect(tinyasrFicheroOk(ruta, esperado)).toBe(true);
  });
});

describe('tinyasr: transcripción', () => {
  it('devuelve el texto del motor con idioma y duración', async () => {
    setMotorTinyasrForTests(async () => motorFalso('hola, pon la tele'));
    const stt = createTinyasrStt({ env: {} });
    const res = await stt.transcribe(wav(2), { mimeType: 'audio/wav' });
    expect(res.text).toBe('hola, pon la tele');
    expect(res.language).toBe('es');
    expect(res.durationSeconds).toBeCloseTo(2, 1);
    expect(res.truncated).toBeUndefined();
  });

  it('un idioma que el modelo no tiene se dice, no se adivina', async () => {
    setMotorTinyasrForTests(async () => motorFalso('x'));
    const stt = createTinyasrStt({ env: { PA_STT_TINYASR_LANG: 'ja' } });
    await expect(stt.transcribe(wav(1), { mimeType: 'audio/wav' })).rejects.toThrow(/no sabe ja/);
  });

  it('silencio: SttSilence, no un texto inventado', async () => {
    setMotorTinyasrForTests(async () => motorFalso('no debería llegar aquí'));
    const stt = createTinyasrStt({ env: {} });
    const mudo = wav(1);
    mudo.fill(0, 44);
    await expect(stt.transcribe(mudo, { mimeType: 'audio/wav' })).rejects.toBeInstanceOf(
      SttSilence,
    );
  });
});

describe('tinyasr dentro de transcribeVoiceNote', () => {
  it('con PA_STT_TINYASR=1 transcribe con tinyasr y no carga whisper', async () => {
    let whisperUsado = false;
    setImportTransformersForTests((async () => {
      whisperUsado = true;
      throw new Error('no debería cargarse whisper');
    }) as never);
    setMotorTinyasrForTests(async () => motorFalso('nota con el oído pequeño'));
    const res = await transcribeVoiceNote(
      wav(1),
      { mimeType: 'audio/wav' },
      { env: { PA_STT_TINYASR: '1' } },
    );
    expect(res.text).toBe('nota con el oído pequeño');
    expect(whisperUsado).toBe(false);
  });

  it('si tinyasr falla, la nota va con whisper y se avisa', async () => {
    setImportTransformersForTests((async () =>
      transformadoresFalsos('transcrito por whisper')) as never);
    setMotorTinyasrForTests(async () => {
      throw new SttError('el .wasm no cargó');
    });
    const res = await transcribeVoiceNote(
      wav(1),
      { mimeType: 'audio/wav' },
      { env: { PA_STT_TINYASR: '1' } },
    );
    expect(res.text).toContain('whisper');
    expect(res.notice).toMatch(/TinyASR/);
  });

  it('apagado, el camino de siempre no toca tinyasr', async () => {
    setMotorTinyasrForTests(async () => {
      throw new Error('tinyasr no debería ni cargarse');
    });
    setImportTransformersForTests((async () =>
      transformadoresFalsos('whisper de siempre')) as never);
    const res = await transcribeVoiceNote(wav(1), { mimeType: 'audio/wav' }, { env: {} });
    expect(res.text).toBe('whisper de siempre');
  });
});

describe('tinyasr: el manifiesto está fijado', () => {
  it('cada fichero declara sha y tamaño, y el commit no es main', () => {
    for (const f of Object.values(TINYASR_ARCHIVOS)) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.bytes).toBeGreaterThan(0);
    }
    expect(TINYASR_COMMIT).toMatch(/^[0-9a-f]{40}$/);
  });
});
