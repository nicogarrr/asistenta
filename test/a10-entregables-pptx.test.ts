/**
 * A-10: «hazme una presentación». El tool entregable ya daba gráfica, Excel, PDF y Word; faltaba
 * .pptx. Aquí: el archivo es un paquete OOXML coherente (partes, tipos, relaciones, XML bien
 * formado), el lector del proyecto lo lee, lo largo se reparte en diapositivas y nada se sale.
 * Además de estos tests se abrió a mano con python-pptx y LibreOffice (ver informe de entrega).
 */
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  altoFila,
  crearPptx,
  diapositivasDeTabla,
  diapositivasDeTexto,
  diapositivaXml,
  lineasCelda,
  partirLinea,
  planPresentacion,
  tamanoTabla,
  tamanoTitulo,
} from '../src/entregables/pptx.js';
import { extractOfficeText } from '../src/memory/office.js';
import { createEntregableTool } from '../src/tools/entregable.js';

const textOf = (r: { content: { type: string; text?: string }[] }): string =>
  r.content.map((c) => c.text ?? '').join('');

function unzip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let off = 0;
  while (buf.readUInt32LE(off) === 0x04034b50) {
    const comp = buf.readUInt32LE(off + 18);
    const nlen = buf.readUInt16LE(off + 26);
    const xlen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nlen).toString('utf8');
    out.set(
      name,
      inflateRawSync(buf.subarray(off + 30 + nlen + xlen, off + 30 + nlen + xlen + comp)).toString(
        'utf8',
      ),
    );
    off += 30 + nlen + xlen + comp;
  }
  return out;
}

/** Bien formado: etiquetas anidadas y cerradas, sin «&» ni «<» sueltos en el texto. */
function bienFormado(x: string): string | null {
  const cuerpo = x.replace(/^<\?xml[^>]*\?>\s*/, '');
  const pila: string[] = [];
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)/g;
  let pos = 0;
  for (let m = re.exec(cuerpo); m; m = re.exec(cuerpo)) {
    if (m.index !== pos) return `basura en ${pos}`;
    pos = re.lastIndex;
    if (m[5] !== undefined) {
      if (/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/.test(m[5])) return '& suelto';
      continue;
    }
    if (m[4] === '/') continue;
    if (m[1] === '/') {
      if (pila.pop() !== m[2]) return `cierre inesperado ${m[2]}`;
    } else pila.push(m[2] as string);
  }
  if (pos !== cuerpo.length) return 'resto sin leer';
  return pila.length === 0 ? null : `sin cerrar ${pila.join(',')}`;
}

const filas = (n: number) => Array.from({ length: n }, (_, i) => [`Cat ${i}`, `${10 + i} €`]);

describe('paquete pptx', () => {
  const bytes = crearPptx({
    titulo: 'Gastos de octubre',
    texto:
      '# Resumen\nEste mes gasté **más**.\n- Súper: 312,45 €\n- Luz <barata> & gas\n# Ideas\n1. Uno\n2) Dos',
    columnas: ['Categoría', 'Importe'],
    filas: [
      ['Súper', '312,45 €'],
      ['Restaurantes', 1020],
    ],
    totales: true,
  });
  const f = unzip(bytes);

  it('tiene las partes que PowerPoint exige', () => {
    for (const p of [
      '[Content_Types].xml',
      '_rels/.rels',
      'ppt/presentation.xml',
      'ppt/_rels/presentation.xml.rels',
      'ppt/slideMasters/slideMaster1.xml',
      'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      'ppt/slideLayouts/slideLayout1.xml',
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      'ppt/theme/theme1.xml',
    ])
      expect([...f.keys()], p).toContain(p);
    // Portada + Resumen + Ideas + tabla.
    expect([...f.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))).toHaveLength(4);
  });

  it('todo XML está bien formado', () => {
    for (const [nombre, x] of f) expect(bienFormado(x), nombre).toBeNull();
  });

  it('cada relación apunta a una parte que existe y cada parte tiene tipo', () => {
    const tipos = f.get('[Content_Types].xml') ?? '';
    for (const [nombre, x] of f) {
      if (!nombre.endsWith('.rels')) continue;
      const base = nombre.replace(/_rels\/[^/]*$/, '');
      for (const m of x.matchAll(/Target="([^"]+)"/g)) {
        const ruta = new URL(m[1] as string, `file:///${base}`).pathname.slice(1);
        expect([...f.keys()], `${nombre} -> ${m[1]}`).toContain(ruta);
      }
    }
    for (const k of f.keys()) {
      if (k.endsWith('.rels') || k === '[Content_Types].xml') continue;
      expect(tipos, k).toContain(`PartName="/${k}"`);
    }
  });

  it('las diapositivas de la presentación son las del paquete, en orden y con ids distintos', () => {
    const pres = f.get('ppt/presentation.xml') ?? '';
    const ids = [...pres.matchAll(/<p:sldId id="(\d+)" r:id="(rId\d+)"/g)];
    expect(ids).toHaveLength(4);
    expect(new Set(ids.map((m) => m[1])).size).toBe(4);
    const rels = f.get('ppt/_rels/presentation.xml.rels') ?? '';
    for (const [i, m] of ids.entries())
      expect(rels).toContain(
        `Id="${m[2]}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"`,
      );
    expect(pres).toContain('<p:sldSz cx="12192000" cy="6858000"/>');
  });

  it('el lector del proyecto lo lee: título, viñetas, negrita sin asteriscos y tabla con Total', () => {
    const txt = extractOfficeText(bytes, 'pptx');
    for (const s of [
      'Gastos de octubre',
      'Resumen',
      'más',
      'Súper: 312,45 €',
      'Luz <barata> & gas',
      'Ideas',
      'Restaurantes',
      '1.020',
      '1.332,45',
      'Total',
    ])
      expect(txt, s).toContain(s);
    expect(txt).not.toContain('**');
    const slide2 = f.get('ppt/slides/slide2.xml') ?? '';
    expect(slide2).toContain('Luz &lt;barata&gt; &amp; gas');
    expect(slide2).toContain(' b="1"');
    expect(slide2).toContain('<a:buChar');
  });

  it('la tabla lleva cabecera, importes a la derecha y el Total resaltado', () => {
    const t = f.get('ppt/slides/slide4.xml') ?? '';
    expect(t).toContain('<a:tbl>');
    expect(t).toContain('<a:tblPr firstRow="1"/>');
    expect(t).toContain('algn="r"');
    expect(t).toContain('D9E2F3');
    expect((t.match(/<a:tr /g) ?? []).length).toBe(4);
  });

  it('el contenido va dentro de la diapositiva', () => {
    for (const [nombre, x] of f) {
      if (!/^ppt\/slides\/slide\d+\.xml$/.test(nombre)) continue;
      for (const m of x.matchAll(/<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)) {
        const [ox, oy, cx, cy] = [1, 2, 3, 4].map((i) => Number(m[i]));
        if (cx === 0 && cy === 0) continue;
        expect((ox as number) + (cx as number), nombre).toBeLessThanOrEqual(12192000);
        expect((oy as number) + (cy as number), nombre).toBeLessThanOrEqual(6858000);
      }
    }
  });
});

describe('texto → diapositivas', () => {
  it('lo anterior al primer encabezado va a «Introducción»', () => {
    const d = diapositivasDeTexto('Hola\n# Uno\n- a');
    expect(d.map((x) => x.titulo)).toEqual(['Introducción', 'Uno']);
    expect(d[0]?.lineas).toEqual(['Hola']);
  });
  it('viñetas «-», «*», «•», «1.» y «2)» salen como viñeta; el párrafo, no', () => {
    const d = diapositivasDeTexto('# T\n- a\n* b\n• c\n1. d\n2) e\nplano');
    expect(d[0]?.lineas).toEqual(['• a', '• b', '• c', '• d', '• e', 'plano']);
  });
  it('lo largo se reparte con «(i/n)» y ninguna diapositiva pasa del tope de líneas', () => {
    const largo = Array.from({ length: 30 }, (_, i) => `- punto ${i} ${'x'.repeat(150)}`).join(
      '\n',
    );
    const d = diapositivasDeTexto(`# Tema\n${largo}`);
    expect(d.length).toBeGreaterThan(1);
    expect(d[0]?.titulo).toBe(`Tema (1/${d.length})`);
    for (const x of d) {
      const lineas = (x.lineas ?? []).reduce(
        (a, l) => a + Math.max(1, Math.ceil(l.length / 70)),
        0,
      );
      expect(lineas).toBeLessThanOrEqual(12);
    }
    expect(d.flatMap((x) => x.lineas ?? [])).toHaveLength(30);
  });
  it('una línea más larga que una diapositiva entera va sola y no se pierde', () => {
    const d = diapositivasDeTexto(`# T\n- ${'y'.repeat(2000)}\n- corta`);
    const ls = d.flatMap((x) => x.lineas ?? []);
    // 2000 caracteres = trozos de 770 como mucho; el texto completo se conserva.
    expect(ls).toHaveLength(4);
    expect(ls.map((x) => x.replace(/^• /, '')).join('')).toBe(`${'y'.repeat(2000)}corta`);
    for (const x of ls) expect(x.length).toBeLessThanOrEqual(772);
  });
  it('un título muy largo se recorta', () => {
    expect(diapositivasDeTexto(`# ${'z'.repeat(300)}\n- a`)[0]?.titulo).toHaveLength(90);
  });
  it('sin texto no hay diapositivas', () => {
    expect(diapositivasDeTexto('  \n\n')).toEqual([]);
  });
});

describe('tabla → diapositivas', () => {
  it('reparte en trozos de 10 filas con cabecera repetida', () => {
    const d = diapositivasDeTabla({ columnas: ['A', 'B'], filas: filas(25) });
    expect(d.map((x) => x.tabla?.filas.length)).toEqual([10, 10, 5]);
    expect(d.map((x) => x.titulo)).toEqual(['Datos (1/3)', 'Datos (2/3)', 'Datos (3/3)']);
    for (const x of d) expect(x.tabla?.cabecera).toEqual(['A', 'B']);
  });
  it('una sola diapositiva no lleva «(1/1)»', () => {
    expect(diapositivasDeTabla({ columnas: ['A'], filas: [['x']] })[0]?.titulo).toBe('Datos');
  });
  it('el Total va en la última diapositiva y solo allí; si no cabe, en una propia', () => {
    const d = diapositivasDeTabla({ columnas: ['A', 'B'], filas: filas(25) }, true);
    expect(d.map((x) => x.tabla?.resaltarUltima)).toEqual([false, false, true]);
    expect(d.at(-1)?.tabla?.filas.at(-1)).toEqual(['Total', '550']);
    const justo = diapositivasDeTabla({ columnas: ['A', 'B'], filas: filas(10) }, true);
    expect(justo).toHaveLength(2);
    expect(justo[1]?.tabla?.filas).toEqual([['Total', '145']]);
    expect(justo[0]?.tabla?.resaltarUltima).toBe(false);
    for (const x of d) expect(x.tabla?.filas.length).toBeLessThanOrEqual(10);
  });
  it('sin columnas numéricas no hay Total', () => {
    const d = diapositivasDeTabla({ columnas: ['A'], filas: [['x'], ['y']] }, true);
    expect(d[0]?.tabla?.filas).toHaveLength(2);
    expect(d[0]?.tabla?.resaltarUltima).toBe(false);
  });
  it('importes con formato español se leen y se alinean a la derecha', () => {
    const d = diapositivasDeTabla({
      columnas: ['A', 'B'],
      filas: [
        ['x', '1.234,5 €'],
        ['y', 3],
      ],
    });
    expect(d[0]?.tabla?.numericas).toEqual([false, true]);
    expect(d[0]?.tabla?.filas[0]).toEqual(['x', '1.234,5']);
  });
  it('demasiado ancha: se rechaza con un mensaje, no sale cortada', () => {
    const cols = Array.from({ length: 9 }, (_, i) => `C${i}`);
    expect(() => diapositivasDeTabla({ columnas: cols, filas: [] })).toThrow(/9 columnas/);
    const ok = Array.from({ length: 8 }, (_, i) => `C${i}`);
    expect(diapositivasDeTabla({ columnas: ok, filas: [] })).toHaveLength(1);
  });
  it('una fila más ancha que la cabecera cuenta para el tope', () => {
    expect(() =>
      diapositivasDeTabla({ columnas: ['A'], filas: [Array.from({ length: 9 }, () => 'x')] }),
    ).toThrow(/9 columnas/);
  });
});

describe('plan de la presentación', () => {
  it('siempre empieza por la portada y el título vacío no rompe', () => {
    const p = planPresentacion({ titulo: '   ' });
    expect(p).toEqual([{ tipo: 'portada', titulo: 'Presentación' }]);
  });
  it('tope de diapositivas', () => {
    const texto = Array.from({ length: 40 }, (_, i) => `# T${i}\n- a`).join('\n');
    expect(() => planPresentacion({ titulo: 'x', texto })).toThrow(/diapositivas/);
    const justo = Array.from({ length: 39 }, (_, i) => `# T${i}\n- a`).join('\n');
    expect(planPresentacion({ titulo: 'x', texto: justo })).toHaveLength(40);
  });
  it('los caracteres de control del texto no rompen el XML', () => {
    const b = crearPptx({ titulo: 'a\u0000b\u0001', texto: '# T\u0002x\n- y\u000b' });
    for (const [n, x] of unzip(b)) expect(bienFormado(x), n).toBeNull();
  });
});

describe('tool entregable: presentación', () => {
  const sent: { name: string; bytes: Buffer }[] = [];
  let ok = true;
  const tool = createEntregableTool({
    sendPhoto: async () => true,
    sendDocument: async (bytes, name) => {
      sent.push({ name, bytes });
      return ok;
    },
  });
  const base = { formato: 'presentacion', titulo: 'Plan de mudanza', columnas: [], filas: [] };

  it('«hazme una presentación de…» solo con texto', async () => {
    const r = await tool.execute('1', { ...base, texto: '# Fechas\n- Sábado: cajas' } as never);
    expect(textOf(r)).toBe('Presentación «Plan de mudanza.pptx» enviada al chat.');
    expect(sent.at(-1)?.name).toBe('Plan de mudanza.pptx');
    expect(extractOfficeText(sent.at(-1)?.bytes as Buffer, 'pptx')).toContain('Sábado: cajas');
  });
  it('con tabla y Total', async () => {
    const r = await tool.execute('2', {
      ...base,
      columnas: ['Cosa', 'Coste'],
      filas: [
        ['Furgoneta', '80 €'],
        ['Cajas', '20 €'],
      ],
      totales: true,
    } as never);
    expect(textOf(r)).toContain('enviada');
    expect(extractOfficeText(sent.at(-1)?.bytes as Buffer, 'pptx')).toContain('100');
  });
  it('sin texto ni columnas pide datos y no manda nada', async () => {
    const antes = sent.length;
    expect(textOf(await tool.execute('3', base as never))).toBe(
      'Necesito al menos una columna con datos.',
    );
    expect(sent).toHaveLength(antes);
  });
  it('si no sale al chat, lo dice', async () => {
    ok = false;
    const r = await tool.execute('4', { ...base, texto: '# A\n- b' } as never);
    expect(textOf(r)).toBe('No he podido mandar «Plan de mudanza.pptx» al chat.');
    ok = true;
  });
  it('un error de la presentación (tabla ancha) sale como mensaje, sin mandar nada', async () => {
    const antes = sent.length;
    const cols = Array.from({ length: 12 }, (_, i) => `C${i}`);
    const r = await tool.execute('5', { ...base, columnas: cols, filas: [] } as never);
    expect(textOf(r)).toContain('12 columnas');
    expect(sent).toHaveLength(antes);
  });
  it('la herramienta anuncia el formato y el resto sigue igual', () => {
    expect(JSON.stringify(tool.parameters)).toContain('"const":"presentacion"');
    expect(tool.description).toContain('presentación (.pptx)');
    for (const f of ['grafica', 'excel', 'pdf', 'word'])
      expect(JSON.stringify(tool.parameters)).toContain(f);
  });
});

describe('detalles que se rompían en silencio', () => {
  const bytes = crearPptx({
    titulo: 'T',
    texto: '# Uno\n- a\n## Dos\n- b\n### Tres\n- c',
    columnas: ['Texto', 'Importe'],
    filas: [
      ['x', '1'],
      ['y', '2'],
    ],
    totales: true,
  });
  const f = unzip(bytes);
  it('«##» y «###» también abren diapositiva', () => {
    const t = diapositivasDeTexto('# Uno\n- a\n## Dos\n- b\n### Tres\n- c').map((d) => d.titulo);
    expect(t).toEqual(['Uno', 'Dos', 'Tres']);
    expect(diapositivasDeTexto('#### Cuatro\n- a')[0]?.titulo).toBe('Introducción');
  });
  it('solo cabecera y Total van en negrita en la tabla', () => {
    const t = f.get('ppt/slides/slide5.xml') ?? '';
    const filas = t.split('<a:tr ').slice(1);
    expect(filas).toHaveLength(4);
    const negritas = filas.map((x) => (x.match(/ b="1"/g) ?? []).length);
    expect(negritas).toEqual([2, 0, 0, 2]);
  });
  it('una columna con casi todo texto no es numérica; con 4 de 5 números, sí', () => {
    const mixta = diapositivasDeTabla({
      columnas: ['A', 'B'],
      filas: [
        ['1', 'x'],
        ['2', 'y'],
        ['3', 'z'],
        ['4', 'w'],
        ['t', '5'],
      ],
    });
    expect(mixta[0]?.tabla?.numericas).toEqual([true, false]);
    const casi = diapositivasDeTabla({
      columnas: ['A'],
      filas: [['1'], ['2'], ['3'], ['4'], ['t']],
    });
    expect(casi[0]?.tabla?.numericas).toEqual([true]);
    const poco = diapositivasDeTabla({
      columnas: ['A'],
      filas: [['1'], ['t'], ['u'], ['v'], ['w']],
    });
    expect(poco[0]?.tabla?.numericas).toEqual([false]);
  });
  it('cada diapositiva usa el diseño en blanco y el tipo de contenido de diapositiva', () => {
    const tipos = f.get('[Content_Types].xml') ?? '';
    for (let i = 1; i <= 5; i++) {
      expect(tipos).toContain(
        `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
      );
      expect(f.get(`ppt/slides/_rels/slide${i}.xml.rels`)).toContain(
        'Target="../slideLayouts/slideLayout1.xml"',
      );
    }
  });
  it('las columnas suman el ancho de la tabla y esta cabe entre los márgenes', () => {
    const t = f.get('ppt/slides/slide5.xml') ?? '';
    const cols = [...t.matchAll(/<a:gridCol w="(\d+)"\/>/g)].map((m) => Number(m[1]));
    const ext = /<p:xfrm><a:off x="(\d+)" y="\d+"\/><a:ext cx="(\d+)"/.exec(t);
    expect(cols).toHaveLength(2);
    const suma = cols.reduce((a, b) => a + b, 0);
    expect(suma).toBe(Number(ext?.[2]));
    expect(Number(ext?.[1]) + suma).toBeLessThanOrEqual(12192000 - 640080);
  });
  it('el límite de líneas por diapositiva es exacto: 12 líneas caben, 13 no', () => {
    const doce = diapositivasDeTexto(`# T\n${Array.from({ length: 12 }, () => '- a').join('\n')}`);
    expect(doce).toHaveLength(1);
    const trece = diapositivasDeTexto(`# T\n${Array.from({ length: 13 }, () => '- a').join('\n')}`);
    expect(trece.map((d) => d.lineas?.length)).toEqual([12, 1]);
  });
  it('70 caracteres con la viñeta son una línea; 71, dos', () => {
    const una = diapositivasDeTexto(
      `# T\n${Array.from({ length: 12 }, () => `- ${'a'.repeat(68)}`).join('\n')}`,
    );
    expect(una).toHaveLength(1);
    const dos = diapositivasDeTexto(
      `# T\n${Array.from({ length: 12 }, () => `- ${'a'.repeat(69)}`).join('\n')}`,
    );
    expect(dos.length).toBeGreaterThan(1);
  });
  it('una línea enorme como primera va sola y no deja una diapositiva vacía delante', () => {
    const d = diapositivasDeTexto(`# T\n- ${'q'.repeat(3000)}`);
    expect(d.length).toBe(4);
    expect(d.every((x) => (x.lineas?.length ?? 0) === 1)).toBe(true);
    expect(
      d
        .flatMap((x) => x.lineas ?? [])
        .join('')
        .replace(/• /g, ''),
    ).toBe('q'.repeat(3000));
  });
  it('un título largo se recorta a 90 también en la portada', () => {
    const t = planPresentacion({ titulo: 'p'.repeat(200) })[0]?.titulo;
    expect(t).toHaveLength(90);
  });
});

describe('A-10 v2: nada se sale de la diapositiva', () => {
  // LibreOffice crece cada fila hasta que cabe su celda más larga; sumamos esas alturas.
  const largo = 'x'.repeat(40);
  const filasLargas = Array.from({ length: 12 }, () => Array.from({ length: 8 }, () => largo));
  const cols8 = Array.from({ length: 8 }, (_, i) => `C${i}`);

  it('tabla de 8 columnas con celdas de 40 caracteres: cada diapositiva cabe en el alto útil', () => {
    const d = diapositivasDeTabla({ columnas: cols8, filas: filasLargas });
    // 548640 EMU por fila (3 líneas): caben 8 por diapositiva con la cabecera, 12 filas = 2 diapositivas.
    expect(d.map((s) => s.tabla?.filas.length)).toEqual([8, 4]);
    for (const s of d) {
      const t = s.tabla as NonNullable<typeof s.tabla>;
      const alto = altoFila(t.cabecera, 8, true) + t.filas.reduce((a, f) => a + altoFila(f, 8), 0);
      expect(alto).toBeLessThanOrEqual(5140680);
    }
    expect(d.flatMap((s) => s.tabla?.filas ?? [])).toHaveLength(12);
    expect(d[0]?.titulo).toBe(`Datos (1/${d.length})`);
  });
  it('lineasCelda y altoFila: valores medidos a mano', () => {
    // 8 columnas: 10 pt; ancho de columna 1365020 EMU; caben floor((1365020-182880)/(10*0.55*12700))=16
    expect(lineasCelda('a'.repeat(16), 8)).toBe(1);
    expect(lineasCelda('a'.repeat(17), 8)).toBe(2);
    expect(lineasCelda('a'.repeat(40), 8)).toBe(3);
    expect(altoFila(['a'.repeat(40)], 8)).toBe(548640);
    expect(altoFila(['a'.repeat(32)], 8)).toBe(457200);
    expect(altoFila(['a'.repeat(100)], 8)).toBe(Math.ceil(7 * 10 * 1.2 * 12700) + 91440);
    expect(altoFila(['a'], 2)).toBe(457200);
  });
  it('tamaño de letra de tabla según columnas', () => {
    expect([1, 4, 5, 6, 7, 8].map(tamanoTabla)).toEqual([1400, 1400, 1200, 1200, 1000, 1000]);
  });
  it('una fila que ni sola cabe se rechaza con mensaje claro', () => {
    expect(() =>
      diapositivasDeTabla({
        columnas: cols8,
        filas: [Array.from({ length: 8 }, () => 'x'.repeat(2000))],
      }),
    ).toThrow(/fila 1 .* demasiado larga/);
  });
  it('el Total no sale cortado: si no cabe va en su propia diapositiva', () => {
    const f = Array.from({ length: 3 }, () => ['a'.repeat(100), '1']);
    const d = diapositivasDeTabla({ columnas: ['A', 'B'], filas: f }, true);
    const ult = d[d.length - 1]?.tabla;
    expect(ult?.resaltarUltima).toBe(true);
    expect(ult?.filas.at(-1)?.[0]).toBe('Total');
  });
  it('Total que no cabe por alto (aunque haya menos de 10 filas) va en una diapositiva propia', () => {
    // fila de 100 caracteres en 2 columnas = 518160 EMU; con cabecera caben 9 (5119640) y el Total (457200) ya no.
    const f = Array.from({ length: 9 }, () => ['a'.repeat(100), '1']);
    const d = diapositivasDeTabla({ columnas: ['A', 'B'], filas: f }, true);
    expect(d.map((s) => s.tabla?.filas.length)).toEqual([9, 1]);
    expect(d[1]?.tabla?.filas[0]?.[0]).toBe('Total');
  });
  it('título de 90 caracteres baja de 32 a 24 pt; de 44 a 32 en portada; uno corto no baja', () => {
    expect(tamanoTitulo(44, false)).toBe(3200);
    expect(tamanoTitulo(45, false)).toBe(2400);
    expect(tamanoTitulo(90, false)).toBe(2400);
    expect(tamanoTitulo(32, true)).toBe(4400);
    expect(tamanoTitulo(33, true)).toBe(3200);
    const xml = diapositivaXml({ tipo: 'texto', titulo: 'p'.repeat(90), lineas: [] });
    expect(xml).toContain('sz="2400"');
    expect(xml).not.toContain('sz="3200"');
  });
  it('partirLinea: corta por palabras, no pierde texto y respeta el máximo de 770', () => {
    const l = Array.from({ length: 400 }, () => 'palabra').join(' ');
    const p = partirLinea(l);
    expect(p.length).toBeGreaterThan(3);
    expect(p.join(' ')).toBe(l);
    for (const x of p) expect(x.length).toBeLessThanOrEqual(770);
    expect(partirLinea('a'.repeat(770))).toHaveLength(1);
    expect(partirLinea('a'.repeat(771))).toHaveLength(2);
  });
});

describe('A-10 v2: supervivientes cerrados', () => {
  it('«# T ##» pierde los # de cierre; «# C#» conserva el suyo', () => {
    expect(diapositivasDeTexto('# T ##\n- a')[0]?.titulo).toBe('T');
    expect(diapositivasDeTexto('# C#\n- a')[0]?.titulo).toBe('C#');
    expect(diapositivasDeTexto('# Plan ###   \n- a')[0]?.titulo).toBe('Plan');
  });
  it('columna numérica: 4 de 5 (0,8) es numérica; 3 de 5 no', () => {
    const num = (vals: string[]): boolean | undefined =>
      diapositivasDeTabla({ columnas: ['A'], filas: vals.map((v) => [v]) })[0]?.tabla?.numericas[0];
    expect(num(['1', '2', '3', '4', 'x'])).toBe(true);
    expect(num(['1', '2', '3', 'x', 'y'])).toBe(false);
  });
  it('el Total redondea 0,1 + 0,2 a 0,3', () => {
    const d = diapositivasDeTabla(
      {
        columnas: ['N', 'v'],
        filas: [
          ['a', '0,1'],
          ['b', '0,2'],
        ],
      },
      true,
    );
    expect(d[0]?.tabla?.filas.at(-1)).toEqual(['Total', '0,3']);
  });
});
