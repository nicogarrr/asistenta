import { afterEach, describe, expect, it, vi } from 'vitest';

// Con el TextDecoder nativo de windows-1252 roto (Node 24.11.0: 0x80-0x9F salen como
// controles C1), decodeTextFile debe usar la tabla WHATWG de win1252.ts. El test fuerza
// win1252NativeOk() = false Y simula el decodificador roto, así que no depende del Node
// que lo ejecute.
const BYTES = Buffer.from([0x80, 0x20, 0xe9, 0x93, 0x94]);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../src/win1252.js');
  vi.resetModules();
});

function romperNativo() {
  const Real = globalThis.TextDecoder;
  vi.stubGlobal(
    'TextDecoder',
    class extends Real {
      constructor(label?: string, opts?: TextDecoderOptions) {
        super(label?.toLowerCase() === 'windows-1252' ? 'latin1' : label, opts);
      }
    },
  );
}

describe('decodeTextFile con windows-1252 nativo roto', () => {
  it('decodifica 80 20 E9 93 94 como «€ é“”» con la tabla propia', async () => {
    romperNativo();
    vi.resetModules();
    vi.doMock('../src/win1252.js', async (orig) => ({
      ...(await orig<typeof import('../src/win1252.js')>()),
      win1252NativeOk: () => false,
    }));
    const { decodeTextFile } = await import('../src/text-decode.js');
    expect(decodeTextFile(BYTES)).toEqual({ text: '€ é“”', encoding: 'Windows-1252' });
  });

  it('con el nativo sano sigue usando el TextDecoder nativo', async () => {
    vi.resetModules();
    vi.doMock('../src/win1252.js', async (orig) => ({
      ...(await orig<typeof import('../src/win1252.js')>()),
      win1252NativeOk: () => true,
      decodeWin1252: () => 'TABLA-PROPIA',
    }));
    const { decodeTextFile } = await import('../src/text-decode.js');
    const r = decodeTextFile(Buffer.from([0xe9]));
    expect(r.text).toBe('é');
    expect(r.encoding).toBe('Windows-1252');
  });
});
