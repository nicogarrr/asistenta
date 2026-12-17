import { describe, expect, it } from 'vitest';
import { buildFillScript } from '../src/tools/browser.js';

type Fake = { value: string; calls: string[] };

function fakePage(
  onType: (f: Fake, text: string) => void,
  onFill: (f: Fake, text: string) => void,
) {
  const f: Fake = { value: '', calls: [] };
  const loc = {
    first: () => loc,
    fill: async (t: string) => {
      f.calls.push(`fill:${t}`);
      onFill(f, t);
    },
    click: async () => f.calls.push('click'),
    press: async (k: string) => {
      f.calls.push(`press:${k}`);
      if (k === 'Delete') f.value = '';
    },
    pressSequentially: async (t: string) => {
      f.calls.push(`type:${t}`);
      onType(f, t);
    },
    inputValue: async () => f.value,
  };
  return { f, page: { locator: () => loc, waitForTimeout: async (_ms: number) => {} } };
}

async function run(script: string, page: unknown): Promise<string> {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  return new AsyncFunction('page', script)(page);
}

describe('buildFillScript', () => {
  it('sin lectura tras seis intentos informa incierto sin esperar otra vez ni reescribir', async () => {
    const sleeps: number[] = [];
    const reads: number[] = [];
    const { f, page } = fakePage(
      () => {},
      () => {},
    );
    const locator = page.locator();
    locator.inputValue = async () => {
      reads.push(sleeps.reduce((a, b) => a + b, 0));
      throw new Error('lectura no disponible');
    };
    page.waitForTimeout = async (ms: number) => {
      sleeps.push(ms);
    };
    const out = await run(buildFillScript('#origen', 'Madrid'), page);
    expect(reads).toEqual([0, 50, 100, 150, 200, 250]);
    expect(sleeps).toEqual([50, 50, 50, 50, 50]);
    expect(f.calls).toEqual(['fill:Madrid']);
    expect(out).toContain('resultado INCIERTO');
  });

  it('sin estabilización conserva todas las lecturas y evita la última pausa sin lectura', async () => {
    const reads: number[] = [];
    const sleeps: number[] = [];
    const values = ['Madrid', 'MADRID', 'madrid', 'Madrid', 'MADRID'];
    const { f, page } = fakePage(
      () => {},
      () => {},
    );
    const locator = page.locator();
    locator.inputValue = async () => {
      reads.push(sleeps.reduce((a, b) => a + b, 0));
      return values.shift() ?? '';
    };
    page.waitForTimeout = async (ms: number) => {
      sleeps.push(ms);
    };
    const out = await run(buildFillScript('#origen', 'Madrid'), page);
    expect(reads).toEqual([0, 200, 350, 500, 650]);
    expect(sleeps).toEqual([200, 150, 150, 150]);
    expect(f.calls).toEqual(['fill:Madrid']);
    expect(out).toContain('resultado INCIERTO');
    expect(out).toContain('Último valor leído: "MADRID"');
  });

  it('relleno correcto: no reintenta', async () => {
    const { page, f } = fakePage(
      (x, t) => {
        x.value = t;
      },
      (x, t) => {
        x.value = t;
      },
    );
    const out = await run(buildFillScript('#origen', 'Madrid'), page);
    expect(out).toBe('filled #origen');
    expect(f.calls.some((c) => c.startsWith('type:'))).toBe(false);
  });

  it('autocompletado que duplica «MadridMadrid»: avisa con el valor real y NO reescribe', async () => {
    const { page, f } = fakePage(
      (x, t) => {
        x.value = t;
      },
      (x, t) => {
        x.value = x.value === '' || t === '' ? t + t : t;
        if (t === '') x.value = '';
        else x.value = t + t;
      },
    );
    const out = await run(buildFillScript('#origen', 'Madrid'), page);
    // Contrato: el primer intento pudo causar efectos; nunca se reescribe a ciegas
    // y la duplicación se informa con el valor real, sin atribuir equivalencia.
    expect(out).toContain('MadridMadrid');
    expect(out).toContain('NO lo confirmo como equivalente');
    expect(f.calls.some((c) => c.startsWith('type:'))).toBe(false);
    expect(f.value).toBe('MadridMadrid');
  });

  it('«100» que la página convierte en «10.0»: informa del valor final SIN equivalencia', async () => {
    const { page, f } = fakePage(
      (x, t) => {
        x.value = t;
      },
      (x, t) => {
        x.value = t === '100' ? '10.0' : t;
      },
    );
    const out = await run(buildFillScript('#precio', '100'), page);
    expect(out).toContain('"10.0"');
    expect(out).toContain('NO lo confirmo como equivalente');
    expect(out).not.toContain('filled');
    expect(f.calls.some((c) => c.startsWith('type:'))).toBe(false);
  });

  it('«Abc42» que la página pasa a minúsculas: informa del valor final SIN equivalencia', async () => {
    const { page } = fakePage(
      (x, t) => {
        x.value = t;
      },
      (x, t) => {
        x.value = t.toLowerCase();
      },
    );
    const out = await run(buildFillScript('#codigo', 'Abc42'), page);
    expect(out).toContain('"abc42"');
    expect(out).toContain('NO lo confirmo como equivalente');
    expect(out).not.toContain('filled');
  });

  it('la página formatea la fecha («17/03/1990»): informa del valor final SIN equivalencia, sin reescribir', async () => {
    const { page, f } = fakePage(
      (x, t) => {
        x.value = t;
      },
      (x, t) => {
        const d = t.replace(/\D/g, '');
        x.value = d.length === 8 ? `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}` : t;
      },
    );
    const out = await run(buildFillScript('#nac', '17031990'), page);
    expect(out).toContain('"17/03/1990"');
    expect(out).toContain('NO lo confirmo como equivalente');
    expect(out).not.toContain('filled');
    expect(f.calls.some((c) => c.startsWith('type:'))).toBe(false);
  });

  it('IBAN que la página agrupa con espacios: informa del valor final observado', async () => {
    const { page } = fakePage(
      (x, t) => {
        x.value = t;
      },
      (x, t) => {
        x.value = t.replace(/(.{4})/g, '$1 ').trim();
      },
    );
    const out = await run(buildFillScript('#iban', 'ES9121000418450200051332'), page);
    expect(out).toContain('"ES91 2100 0418 4502 0005 1332"');
    expect(out).not.toContain('filled');
  });

  it('si sigue mal avisa con el valor real en vez de decir filled', async () => {
    const { page } = fakePage(
      (x, t) => {
        x.value = `${t}${t}`;
      },
      (x, t) => {
        x.value = t === '' ? '' : `${t}${t}`;
      },
    );
    const out = await run(buildFillScript('#origen', 'Madrid'), page);
    expect(out).toContain('NO lo confirmo como equivalente');
    expect(out).toContain('MadridMadrid');
  });
});
