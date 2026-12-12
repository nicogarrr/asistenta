/**
 * Avatar configurable de la superficie móvil/PWA.
 *
 * Sin configuración es la «A» de siempre. El dueño puede cambiar nombre,
 * inicial y colores con variables PA_AVATAR_* (ver .env.example); todo se
 * valida aquí para que un valor raro nunca rompa el HTML ni el manifest:
 * nombre sin marcas, colores solo #rrggbb e inicial de un carácter.
 *
 * Los iconos PNG (192/512, requisito de instalabilidad de Chrome/Android)
 * se generan en proceso: sin binarios en el repo y con el avatar elegido.
 */
import { deflateSync } from 'node:zlib';

export interface AvatarConfig {
  nombre: string;
  inicial: string;
  /** Color de la inicial y del punto, #rrggbb. */
  color: string;
  /** Color de fondo del icono y theme-color, #rrggbb. */
  fondo: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

function colorValido(raw: string | undefined, defecto: string): string {
  const v = (raw ?? '').trim();
  return HEX.test(v) ? v.toLowerCase() : defecto;
}

export function avatarConfig(env: NodeJS.ProcessEnv = process.env): AvatarConfig {
  const nombre =
    (env.PA_AVATAR_NOMBRE ?? '')
      .replace(/[<>&"'`]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 24) || 'Asistenta';
  const inicialCruda = (env.PA_AVATAR_INICIAL ?? '').trim();
  const inicial = ([...inicialCruda][0] ?? [...nombre][0] ?? 'A').toUpperCase();
  return {
    nombre,
    inicial,
    color: colorValido(env.PA_AVATAR_COLOR, '#4f8cff'),
    fondo: colorValido(env.PA_AVATAR_FONDO, '#0b0f14'),
  };
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** SVG del avatar (favicon y marca): inicial sobre placa, como el logo de siempre. */
export function avatarSvg(cfg: AvatarConfig): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">',
    `<rect width="512" height="512" rx="112" fill="${cfg.fondo}"/>`,
    '<rect x="4" y="4" width="504" height="504" rx="108" fill="none" stroke="#ffffff"',
    ' stroke-opacity=".16" stroke-width="8"/>',
    `<text x="256" y="340" text-anchor="middle" font-family="system-ui,sans-serif"`,
    ` font-size="300" font-weight="700" fill="#ffffff">${escapeHtml(cfg.inicial)}</text>`,
    `<circle cx="256" cy="420" r="26" fill="${cfg.color}"/>`,
    '</svg>',
  ].join('');
}

// Fuente 5×7 para dibujar la inicial en el PNG (solo A-Z y 0-9; el resto cae a «A»).
const GLIFOS: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '01010', '00100', '00100', '00100', '01010', '10001'],
  Y: ['10001', '01010', '00100', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

function rgb(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

const CRC_TABLA = (() => {
  const tabla = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabla[n] = c;
  }
  return tabla;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = (CRC_TABLA[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(tipo: string, datos: Buffer): Buffer {
  const cabecera = Buffer.alloc(8);
  cabecera.writeUInt32BE(datos.length, 0);
  cabecera.write(tipo, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([cabecera.subarray(4), datos])), 0);
  return Buffer.concat([cabecera, datos, crc]);
}

const cachePng = new Map<string, Buffer>();

/**
 * Icono PNG cuadrado con el avatar. `maskable` deja la inicial dentro de la
 * zona segura central (Android recorta el icono en círculo).
 */
export function avatarPng(cfg: AvatarConfig, size: number, maskable = false): Buffer {
  const clave = `${cfg.inicial}|${cfg.color}|${cfg.fondo}|${size}|${maskable ? 1 : 0}`;
  const guardado = cachePng.get(clave);
  if (guardado) return guardado;

  const fondo = rgb(cfg.fondo);
  const color = rgb(cfg.color);
  const blanco: [number, number, number] = [255, 255, 255];
  const glifo = GLIFOS[cfg.inicial] ?? GLIFOS.A ?? [];
  // La inicial ocupa el centro; en maskable, más pequeña (zona segura del 80 %).
  const anchoGlifo = size * (maskable ? 0.42 : 0.52);
  const altoGlifo = (anchoGlifo / 5) * 7;
  const x0 = (size - anchoGlifo) / 2;
  const y0 = (size - altoGlifo) / 2 - size * 0.04;
  const celda = anchoGlifo / 5;
  const radioPunto = size * 0.045;
  const cyPunto = y0 + altoGlifo + size * 0.09;

  const filas: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const fila = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      let px = fondo;
      const gx = Math.floor((x - x0) / celda);
      const gy = Math.floor((y - y0) / celda);
      if (gx >= 0 && gx < 5 && gy >= 0 && gy < 7 && glifo[gy]?.[gx] === '1') px = blanco;
      const dx = x - size / 2;
      const dy = y - cyPunto;
      if (dx * dx + dy * dy <= radioPunto * radioPunto) px = color;
      fila[1 + x * 3] = px[0];
      fila[2 + x * 3] = px[1];
      fila[3 + x * 3] = px[2];
    }
    filas.push(fila);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(filas), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  cachePng.set(clave, png);
  return png;
}
