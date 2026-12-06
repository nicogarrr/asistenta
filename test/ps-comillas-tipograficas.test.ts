import { describe, expect, it } from 'vitest';
import { psString } from '../src/screen/ps-string.js';
import { buildCompareScript, buildCropScript } from '../src/screen/verify.js';
import { captureScript } from '../src/screen/windows.js';

const deBase64 = (s: string): string => {
  const m = /FromBase64String\('([A-Za-z0-9+/=]*)'\)/.exec(s);
  return Buffer.from(m?.[1] ?? '', 'base64').toString('utf8');
};

describe('psString: comillas simples de PowerShell', () => {
  it('sin comillas tipográficas sale como siempre', () => {
    expect(psString('C:\\t\\a.jpg')).toBe("'C:\\t\\a.jpg'");
    expect(psString("it's")).toBe("'it''s'");
  });

  it.each(['\u2018', '\u2019', '\u201a', '\u201b'])(
    'U+%s va en base64, sin comillas sueltas',
    (q) => {
      const ruta = `C:\\Users\\O${q}Brien\\Temp\\a.jpg`;
      const lit = psString(ruta);
      expect(lit).not.toContain(q);
      expect(deBase64(lit)).toBe(ruta);
    },
  );

  it('mezcla de comilla ASCII y tipográfica se conserva entera', () => {
    const v = "a'b\u2019c";
    expect(deBase64(psString(v))).toBe(v);
  });

  it('captureScript con ruta con apóstrofo tipográfico no la deja en una cadena rota', () => {
    const ruta = 'C:\\Users\\D\u2019Angelo\\Temp\\a.jpg';
    const s = captureScript(ruta, 1280);
    expect(s).not.toContain('\u2019');
    expect(s).toContain('.Save((');
    expect(deBase64(s)).toBe(ruta);
  });

  it('captureScript con ruta normal no cambia', () => {
    expect(captureScript('C:\\t\\a.jpg', 1280)).toContain(".Save('C:\\t\\a.jpg',");
  });

  it('buildCropScript igual: entrada y salida', () => {
    const s = buildCropScript('C:\\O\u2019B\\in.jpg', 'C:\\out.jpg', {
      x: 0,
      y: 0,
      w: 10,
      h: 10,
    } as never);
    expect(s).not.toContain('\u2019');
    expect(s).toContain("Save('C:\\out.jpg'");
  });

  it('buildCropScript: la salida con comilla tipográfica también va en base64', () => {
    const s = buildCropScript('C:\\in.jpg', 'C:\\O\u2019B\\out.jpg', {
      x: 0,
      y: 0,
      w: 10,
      h: 10,
    } as never);
    expect(s).not.toContain('\u2019');
    expect(s).toContain('.Save((');
  });

  it('buildCompareScript: las dos capturas con comilla tipográfica', () => {
    const s = buildCompareScript('C:\\A\u2019\\a.jpg', 'C:\\B\u2018\\b.jpg', {} as never);
    expect(s).not.toContain('\u2019');
    expect(s).not.toContain('\u2018');
    expect(s).toContain('Open-Frame ([System.Text');
  });
});
