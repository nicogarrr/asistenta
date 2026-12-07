import { leerNumero, numeroES, type Tabla, textoCelda } from './datos.js';
import { xml, zip } from './xlsx.js';

/**
 * «Hazme una presentación»: un .pptx de verdad (PowerPoint, LibreOffice, Google Slides o el
 * visor del móvil), sin dependencias ni red. Portada con el título; cada «# Encabezado» del texto
 * abre una diapositiva con sus viñetas; si hay tabla, va al final con cabecera en negrita e
 * importes a la derecha. Nada se sale de la diapositiva: lo largo se reparte en varias
 * («título (2/3)») y una tabla demasiado ancha se rechaza con un mensaje en vez de salir cortada.
 */

export interface PptxInput extends Partial<Tabla> {
  titulo: string;
  texto?: string;
  totales?: boolean;
}

export const PPTX_MAX_DIAPOSITIVAS = 40;
export const PPTX_MAX_COLUMNAS = 8;
export const PPTX_FILAS_POR_DIAPOSITIVA = 10;
/** Líneas de texto (ya contadas con el ajuste de línea) que caben en el cuerpo de una diapositiva. */
export const PPTX_LINEAS_POR_DIAPOSITIVA = 12;
const CARACTERES_POR_LINEA = 70;
const TITULO_MAX = 90;
/** Ancho medio de un carácter de Calibri, en em (conservador: más ancho = más líneas contadas). */
const EM_CARACTER = 0.55;
const EM_CARACTER_NEGRITA = 0.6;
const PT = 12700;
/** Alto útil para la tabla: desde y=1417320 hasta 300000 EMU antes del borde de la diapositiva. */
export const PPTX_ALTO_TABLA = 6858000 - 1417320 - 300000;
const MARGEN_CELDA_V = 91440;
const MARGEN_CELDA_H = 182880;
const ALTO_FILA_MIN = 457200;

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CAB = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
// 16:9 en EMU (1 pulgada = 914400).
const ANCHO = 12192000;
const ALTO = 6858000;
const MARGEN = 640080;
const COLOR_TITULO = '1F3864';
const COLOR_TEXTO = '262626';

export interface Diapositiva {
  tipo: 'portada' | 'texto' | 'tabla';
  titulo: string;
  /** Líneas de texto; una que empieza por «• » es una viñeta. Solo en `texto`. */
  lineas?: string[];
  subtitulo?: string;
  tabla?: { cabecera: string[]; filas: string[][]; numericas: boolean[]; resaltarUltima: boolean };
}

/** Un «run» de texto; `**negrita**` dentro de la línea se respeta. */
function runs(s: string, sz: number, color: string, bold = false): string {
  const out: string[] = [];
  for (const p of s.split(/(\*\*[^*]+\*\*)/g).filter((x) => x !== '')) {
    const b = bold || (p.startsWith('**') && p.endsWith('**') && p.length > 4);
    const t = b && !bold ? p.slice(2, -2) : p;
    out.push(
      `<a:r><a:rPr lang="es-ES" sz="${sz}"${b ? ' b="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${xml(t)}</a:t></a:r>`,
    );
  }
  return out.join('');
}

function caja(
  id: number,
  nombre: string,
  x: number,
  y: number,
  w: number,
  h: number,
  parrafos: string,
  anclaje: 't' | 'ctr' | 'b' = 't',
): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xml(nombre)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anclaje}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${parrafos}</p:txBody></p:sp>`;
}

const parrafo = (
  s: string,
  sz: number,
  color: string,
  o: { bold?: boolean; viñeta?: boolean; align?: string } = {},
): string =>
  `<a:p><a:pPr${o.viñeta ? ' marL="342900" indent="-342900"' : ''}${o.align ? ` algn="${o.align}"` : ''}><a:spcBef><a:spcPts val="${o.viñeta ? 600 : 0}"/></a:spcBef>${o.viñeta ? '<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>' : '<a:buNone/>'}</a:pPr>${runs(s, sz, color, o.bold)}</a:p>`;

/** Tamaño de letra de la tabla (en centésimas de punto) según el número de columnas. */
export function tamanoTabla(n: number): number {
  return n <= 4 ? 1400 : n <= 6 ? 1200 : 1000;
}

/** Líneas que ocupa un texto en una celda: ceil(largo / caracteres que caben en la columna). */
export function lineasCelda(s: string, n: number, negrita = false): number {
  const sz = tamanoTabla(n) / 100;
  const wCol = Math.floor((ANCHO - 2 * MARGEN) / n);
  const caben = Math.max(
    1,
    Math.floor((wCol - MARGEN_CELDA_H) / (sz * (negrita ? EM_CARACTER_NEGRITA : EM_CARACTER) * PT)),
  );
  return Math.max(1, Math.ceil(s.length / caben));
}

/** Alto de una fila en EMU: la celda que más líneas necesita manda. */
export function altoFila(vals: string[], n: number, negrita = false): number {
  const l = Math.max(1, ...vals.map((v) => lineasCelda(v, n, negrita)));
  const sz = tamanoTabla(n) / 100;
  return Math.max(ALTO_FILA_MIN, Math.ceil(l * sz * 1.2 * PT) + MARGEN_CELDA_V);
}

/** Tamaño del título: grande si cabe en una línea, más pequeño para que dos líneas quepan. */
export function tamanoTitulo(largo: number, portada: boolean): number {
  const grande = portada ? 4400 : 3200;
  const chico = portada ? 3200 : 2400;
  const caben = Math.floor((ANCHO - 2 * MARGEN) / ((grande / 100 / 1) * EM_CARACTER_NEGRITA * PT));
  return largo <= caben ? grande : chico;
}

function tablaXml(d: NonNullable<Diapositiva['tabla']>, y: number): string {
  const n = d.cabecera.length;
  const ancho = ANCHO - 2 * MARGEN;
  const wCol = Math.floor(ancho / n);
  const szT = tamanoTabla(n);
  const celda = (s: string, c: number, cab: boolean, ultima: boolean): string => {
    const color = cab ? 'FFFFFF' : COLOR_TEXTO;
    const relleno = cab ? COLOR_TITULO : ultima ? 'D9E2F3' : 'FFFFFF';
    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr${d.numericas[c] ? ' algn="r"' : ''}/>${runs(s === '' ? ' ' : s, szT, color, cab || ultima).replace(/\*\*/g, '')}</a:p></a:txBody><a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="ctr"><a:lnL w="6350"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:lnL><a:lnR w="6350"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:lnR><a:lnT w="6350"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:lnT><a:lnB w="6350"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:lnB><a:solidFill><a:srgbClr val="${relleno}"/></a:solidFill></a:tcPr></a:tc>`;
  };
  const fila = (vals: string[], cab: boolean, ultima: boolean): string =>
    `<a:tr h="${altoFila(vals, n, cab || ultima)}">${vals.map((v, c) => celda(v, c, cab, ultima)).join('')}</a:tr>`;
  const filas = [fila(d.cabecera, true, false)];
  d.filas.forEach((f, i) => {
    filas.push(fila(f, false, d.resaltarUltima && i === d.filas.length - 1));
  });
  const h =
    altoFila(d.cabecera, n, true) +
    d.filas.reduce(
      (a, f, i) => a + altoFila(f, n, d.resaltarUltima && i === d.filas.length - 1),
      0,
    );
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Tabla"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${MARGEN}" y="${y}"/><a:ext cx="${wCol * n}" cy="${h}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${Array.from({ length: n }, () => `<a:gridCol w="${wCol}"/>`).join('')}</a:tblGrid>${filas.join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

export function diapositivaXml(d: Diapositiva): string {
  const ancho = ANCHO - 2 * MARGEN;
  let formas: string;
  if (d.tipo === 'portada') {
    formas =
      caja(
        2,
        'Título',
        MARGEN,
        2057400,
        ancho,
        1371600,
        parrafo(d.titulo, tamanoTitulo(d.titulo.length, true), COLOR_TITULO, { bold: true }),
        'b',
      ) +
      (d.subtitulo
        ? caja(3, 'Subtítulo', MARGEN, 3600450, ancho, 914400, parrafo(d.subtitulo, 2000, '595959'))
        : '');
  } else {
    const titulo = caja(
      2,
      'Título',
      MARGEN,
      365760,
      ancho,
      868680,
      parrafo(d.titulo, tamanoTitulo(d.titulo.length, false), COLOR_TITULO, { bold: true }),
      'ctr',
    );
    if (d.tipo === 'texto') {
      const cuerpo = (d.lineas ?? [])
        .map((l) =>
          l.startsWith('• ')
            ? parrafo(l.slice(2), 2000, COLOR_TEXTO, { viñeta: true })
            : parrafo(l, 2000, COLOR_TEXTO),
        )
        .join('');
      formas = titulo + caja(3, 'Contenido', MARGEN, 1417320, ancho, 4800600, cuerpo);
    } else {
      formas = titulo + tablaXml(d.tabla as NonNullable<Diapositiva['tabla']>, 1417320);
    }
  }
  return `${CAB}<p:sld xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${formas}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

/** Una línea que por sí sola no cabe en una diapositiva se reparte (por palabras) en trozos que sí. */
export function partirLinea(l: string): string[] {
  const max = (PPTX_LINEAS_POR_DIAPOSITIVA - 1) * CARACTERES_POR_LINEA;
  if (l.length <= max) return [l];
  const out: string[] = [];
  let resto = l;
  while (resto.length > max) {
    let corte = resto.lastIndexOf(' ', max);
    if (corte < max / 2) corte = max;
    out.push(resto.slice(0, corte));
    resto = resto.slice(corte).trimStart();
  }
  if (resto) out.push(resto);
  return out;
}

const lineasDe = (s: string): number => Math.max(1, Math.ceil(s.length / CARACTERES_POR_LINEA));

/**
 * El texto del modelo → diapositivas. «# Encabezado» abre una; las viñetas («- », «* », «1. »)
 * y los párrafos van debajo. Lo anterior al primer encabezado va a una diapositiva «Introducción».
 */
export function diapositivasDeTexto(texto: string): Diapositiva[] {
  const bloques: { titulo: string; lineas: string[] }[] = [];
  let actual: { titulo: string; lineas: string[] } | null = null;
  for (const raw of texto.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const h = /^#{1,3}\s+(.+)$/.exec(line);
    if (h) {
      actual = {
        titulo: (h[1] ?? '')
          .replace(/\s+#+$/, '')
          .trim()
          .slice(0, TITULO_MAX),
        lineas: [],
      };
      bloques.push(actual);
      continue;
    }
    if (!actual) {
      actual = { titulo: 'Introducción', lineas: [] };
      bloques.push(actual);
    }
    const li = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
    actual.lineas.push(li ? `• ${li[1] ?? ''}` : line);
  }
  const out: Diapositiva[] = [];
  for (const b of bloques) {
    const partes: string[][] = [[]];
    let usadas = 0;
    for (const l of b.lineas.flatMap(partirLinea)) {
      const n = lineasDe(l);
      const ultima = partes[partes.length - 1] as string[];
      if (usadas + n > PPTX_LINEAS_POR_DIAPOSITIVA && ultima.length > 0) {
        partes.push([]);
        usadas = 0;
      }
      (partes[partes.length - 1] as string[]).push(l);
      usadas += n;
    }
    partes.forEach((lineas, i) => {
      out.push({
        tipo: 'texto',
        titulo: partes.length > 1 ? `${b.titulo} (${i + 1}/${partes.length})` : b.titulo,
        lineas,
      });
    });
  }
  return out;
}

export function diapositivasDeTabla(t: Tabla, totales?: boolean): Diapositiva[] {
  const n = Math.max(t.columnas.length, ...t.filas.map((f) => f.length));
  if (n > PPTX_MAX_COLUMNAS)
    throw new Error(
      `La tabla tiene ${n} columnas: en una diapositiva caben ${PPTX_MAX_COLUMNAS} como mucho. Quita columnas o pásalo en Excel.`,
    );
  const esNum = Array.from({ length: n }, (_, c) => {
    const llenas = t.filas.filter((f) => f[c] !== null && f[c] !== undefined && f[c] !== '');
    return (
      llenas.length > 0 &&
      llenas.filter((f) => leerNumero(f[c] ?? null) !== null).length / llenas.length >= 0.8
    );
  });
  const cabecera = Array.from({ length: n }, (_, c) => textoCelda(t.columnas[c]));
  const filas = t.filas.map((f) =>
    Array.from({ length: n }, (_, c) => {
      const x = esNum[c] ? leerNumero(f[c] ?? null) : null;
      return x !== null ? numeroES(x) : textoCelda(f[c]);
    }),
  );
  let total: string[] | null = null;
  if (totales && t.filas.length > 0 && esNum.some(Boolean)) {
    total = Array.from({ length: n }, (_, c) =>
      esNum[c]
        ? numeroES(
            Math.round(t.filas.reduce((a, f) => a + (leerNumero(f[c] ?? null) ?? 0), 0) * 100) /
              100,
          )
        : '',
    );
    const primera = esNum.indexOf(false);
    if (primera >= 0) total[primera] = 'Total';
  }
  const altoCab = altoFila(cabecera, n, true);
  const cabe = (usado: number, extra: number): boolean => usado + extra <= PPTX_ALTO_TABLA;
  const trozos: string[][][] = [[]];
  let usado = altoCab;
  filas.forEach((f, i) => {
    const h = altoFila(f, n);
    if (!cabe(altoCab, h))
      throw new Error(
        `La fila ${i + 1} de la tabla es demasiado larga para una diapositiva. Acorta sus celdas o pásalo en Excel.`,
      );
    let ultimo = trozos[trozos.length - 1] as string[][];
    if (ultimo.length >= PPTX_FILAS_POR_DIAPOSITIVA || !cabe(usado, h)) {
      ultimo = [];
      trozos.push(ultimo);
      usado = altoCab;
    }
    ultimo.push(f);
    usado += h;
  });
  // El Total va siempre en la última diapositiva de la tabla; si no cabe, en una propia.
  if (total) {
    const h = altoFila(total, n, true);
    const ultimo = trozos[trozos.length - 1] as string[][];
    if (ultimo.length >= PPTX_FILAS_POR_DIAPOSITIVA || !cabe(usado, h)) trozos.push([total]);
    else ultimo.push(total);
  }
  return trozos.map((f, i) => ({
    tipo: 'tabla' as const,
    titulo: trozos.length > 1 ? `Datos (${i + 1}/${trozos.length})` : 'Datos',
    tabla: {
      cabecera,
      filas: f,
      numericas: esNum,
      resaltarUltima: total !== null && i === trozos.length - 1,
    },
  }));
}

/** Todas las diapositivas de la presentación, ya con el tope aplicado. */
export function planPresentacion(input: PptxInput): Diapositiva[] {
  const titulo = input.titulo.trim().slice(0, TITULO_MAX) || 'Presentación';
  const tieneTabla = (input.columnas?.length ?? 0) > 0;
  const portada: Diapositiva = { tipo: 'portada', titulo };
  const cuerpo = input.texto?.trim() ? diapositivasDeTexto(input.texto) : [];
  const tabla = tieneTabla
    ? diapositivasDeTabla(
        { columnas: input.columnas ?? [], filas: input.filas ?? [] },
        input.totales,
      )
    : [];
  const todas = [portada, ...cuerpo, ...tabla];
  if (todas.length > PPTX_MAX_DIAPOSITIVAS)
    throw new Error(
      `Saldrían ${todas.length} diapositivas (máximo ${PPTX_MAX_DIAPOSITIVAS}). Resume el texto o reparte los datos.`,
    );
  return todas;
}

const TEMA = `${CAB}<a:theme xmlns:a="${A}" name="Asistenta"><a:themeElements><a:clrScheme name="Asistenta"><a:dk1><a:srgbClr val="262626"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F3864"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="1F3864"/></a:accent1><a:accent2><a:srgbClr val="2E75B6"/></a:accent2><a:accent3><a:srgbClr val="70AD47"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="ED7D31"/></a:accent5><a:accent6><a:srgbClr val="7F7F7F"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Asistenta"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Asistenta"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

const ARBOL_VACIO = `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>`;
const PATRON = `${CAB}<p:sldMaster xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>${ARBOL_VACIO}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="2000"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
const DISENO = `${CAB}<p:sldLayout xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}" type="blank" preserve="1"><p:cSld name="En blanco">${ARBOL_VACIO}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

export function crearPptx(input: PptxInput): Buffer {
  const plan = planPresentacion(input);
  const b = (s: string): Buffer => Buffer.from(s, 'utf8');
  const rel = (id: string, tipo: string, destino: string): string =>
    `<Relationship Id="${id}" Type="${R}/${tipo}" Target="${destino}"/>`;
  const rels = (items: string[]): string =>
    `${CAB}<Relationships xmlns="${REL}">${items.join('')}</Relationships>`;
  const tipos = `${CAB}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${plan.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}</Types>`;
  const presentacion = `${CAB}<p:presentation xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${plan.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${ANCHO}" cy="${ALTO}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  return zip([
    { nombre: '[Content_Types].xml', datos: b(tipos) },
    {
      nombre: '_rels/.rels',
      datos: b(rels([rel('rId1', 'officeDocument', 'ppt/presentation.xml')])),
    },
    { nombre: 'ppt/presentation.xml', datos: b(presentacion) },
    {
      nombre: 'ppt/_rels/presentation.xml.rels',
      datos: b(
        rels([
          rel('rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'),
          ...plan.map((_, i) => rel(`rId${i + 2}`, 'slide', `slides/slide${i + 1}.xml`)),
        ]),
      ),
    },
    { nombre: 'ppt/slideMasters/slideMaster1.xml', datos: b(PATRON) },
    {
      nombre: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      datos: b(
        rels([
          rel('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'),
          rel('rId2', 'theme', '../theme/theme1.xml'),
        ]),
      ),
    },
    { nombre: 'ppt/slideLayouts/slideLayout1.xml', datos: b(DISENO) },
    {
      nombre: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      datos: b(rels([rel('rId1', 'slideMaster', '../slideMasters/slideMaster1.xml')])),
    },
    { nombre: 'ppt/theme/theme1.xml', datos: b(TEMA) },
    ...plan.flatMap((d, i) => [
      { nombre: `ppt/slides/slide${i + 1}.xml`, datos: b(diapositivaXml(d)) },
      {
        nombre: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
        datos: b(rels([rel('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml')])),
      },
    ]),
  ]);
}
