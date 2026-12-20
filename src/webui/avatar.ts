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
  // Misma normalización que el cliente: un solo nombre seguro.
  const nombre = normalizarNombreAvatar(env.PA_AVATAR_NOMBRE);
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

/* ------------------------------------------------------------------ */
/* Avatar del cliente (localStorage): glifo/color/nombre en la guía y  */
/* en /voz. Una sola identidad, dos capas (ronda 3): el servidor       */
/* (PA_AVATAR_*) es la semilla completa del cliente —nombre, inicial   */
/* y color, vía avatarClienteDesdeServidor— y manda en manifest/PNG;   */
/* el cliente solo guarda la elección del dueño en ese navegador y    */
/* se convierte de vuelta con avatarServidorDesdeCliente. El SVG es   */
/* uno solo (avatarSvg). Lo que falta para una fuente única de verdad: */
/* persistir la elección del cliente en el servidor: POST /api/avatar */
/* con token → avatar.json (avatar-estado.ts); manifest/PNG lo siguen. */
/* ------------------------------------------------------------------ */

export type AvatarEstilo = 'orbe' | 'inicial' | 'emoji';

export interface AvatarClienteConfig {
  version: 1;
  /** Cómo se presenta en el panel y en /voz (máx. 24 caracteres). */
  nombre: string;
  estilo: AvatarEstilo;
  /** Solo de EMOJIS_AVATAR; se usa si estilo es 'emoji'. */
  emoji: string;
  /** Clave de COLORES_AVATAR. */
  color: string;
}

export const AVATAR_CLAVE = 'asistenta.avatar.v1';
export const AVATAR_NOMBRE_MAX = 24;

export const COLORES_AVATAR: Record<string, string> = {
  azul: '#38bdf8',
  verde: '#34d399',
  violeta: '#a78bfa',
  rosa: '#f472b6',
  ambar: '#fbbf24',
  grafito: '#94a3b8',
};

export const EMOJIS_AVATAR = ['✨', '🤖', '🦉', '🐙', '🚀', '🌿', '🎧', '🔮'] as const;

export const AVATAR_POR_DEFECTO: AvatarClienteConfig = {
  version: 1,
  nombre: 'Asistenta',
  estilo: 'orbe',
  emoji: '✨',
  color: 'azul',
};

function esRegistro(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Nombre visible seguro: sin marcas, sin controles, acotado; nunca vacío. */
export function normalizarNombreAvatar(raw: unknown): string {
  if (typeof raw !== 'string') return AVATAR_POR_DEFECTO.nombre;
  const limpio = raw
    .replace(/[<>"'&`\\]/g, '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: se quitan a propósito
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, AVATAR_NOMBRE_MAX)
    .trim();
  return limpio || AVATAR_POR_DEFECTO.nombre;
}

export function normalizarAvatar(raw: unknown): AvatarClienteConfig {
  if (!esRegistro(raw)) return { ...AVATAR_POR_DEFECTO };
  const estilo: AvatarEstilo =
    raw.estilo === 'inicial' || raw.estilo === 'emoji' ? raw.estilo : 'orbe';
  const emoji =
    typeof raw.emoji === 'string' && (EMOJIS_AVATAR as readonly string[]).includes(raw.emoji)
      ? raw.emoji
      : AVATAR_POR_DEFECTO.emoji;
  const color =
    typeof raw.color === 'string' && raw.color in COLORES_AVATAR
      ? raw.color
      : AVATAR_POR_DEFECTO.color;
  return { version: 1, nombre: normalizarNombreAvatar(raw.nombre), estilo, emoji, color };
}

export function parseAvatar(raw: string | null | undefined): AvatarClienteConfig {
  if (!raw) return { ...AVATAR_POR_DEFECTO };
  try {
    return normalizarAvatar(JSON.parse(raw));
  } catch {
    return { ...AVATAR_POR_DEFECTO };
  }
}

export function serializarAvatar(config: AvatarClienteConfig): string {
  return JSON.stringify(normalizarAvatar(config));
}

export function inicialAvatar(nombre: string): string {
  const letra = normalizarNombreAvatar(nombre).match(/[\p{L}\p{N}]/u)?.[0];
  return (letra ?? 'A').toUpperCase();
}

/** Texto que se pinta dentro del círculo del avatar según el estilo. */
export function glifoAvatar(config: AvatarClienteConfig): string {
  const c = normalizarAvatar(config);
  if (c.estilo === 'emoji') return c.emoji;
  // 'orbe' e 'inicial' enseñan la inicial del nombre (antes orbe era una
  // «A» fija: con nombre «Luna» el servidor decía L y el cliente A).
  return inicialAvatar(c.nombre);
}

/** Color de la paleta del cliente más cercano a un #rrggbb del servidor. */
export function colorClienteCercano(hex: string): string {
  const objetivo = rgb(colorValido(hex, '#4f8cff'));
  let mejor = AVATAR_POR_DEFECTO.color;
  let distancia = Number.POSITIVE_INFINITY;
  for (const [clave, valor] of Object.entries(COLORES_AVATAR)) {
    const c = rgb(valor);
    const d = (c[0] - objetivo[0]) ** 2 + (c[1] - objetivo[1]) ** 2 + (c[2] - objetivo[2]) ** 2;
    if (d < distancia) {
      distancia = d;
      mejor = clave;
    }
  }
  return mejor;
}

/** Semilla del cliente desde el servidor: nombre, inicial y color, no solo el nombre. */
export function avatarClienteDesdeServidor(cfg: AvatarConfig): AvatarClienteConfig {
  return {
    version: 1,
    nombre: normalizarNombreAvatar(cfg.nombre),
    estilo: 'inicial',
    emoji: AVATAR_POR_DEFECTO.emoji,
    color: colorClienteCercano(cfg.color),
  };
}

/** La elección del cliente en términos del servidor (manifest/PNG/título). */
export function avatarServidorDesdeCliente(
  cliente: AvatarClienteConfig,
  fondo = '#0b0f14',
): AvatarConfig {
  const c = normalizarAvatar(cliente);
  return {
    nombre: c.nombre,
    inicial: inicialAvatar(c.nombre),
    color: COLORES_AVATAR[c.color] ?? '#38bdf8',
    fondo: colorValido(fondo, '#0b0f14'),
  };
}

/** SVG autónomo del avatar del cliente: el mismo avatarSvg del servidor. */
export function avatarSvgCliente(raw: unknown): string {
  const c = normalizarAvatar(raw);
  return avatarSvg({ ...avatarServidorDesdeCliente(c), inicial: glifoAvatar(c) });
}

/**
 * Script del navegador: carga/guarda el avatar y lo aplica a todo elemento
 * `[data-avatar]` (glifo + color) y `[data-avatar-nombre]` (nombre). Emite
 * `asistenta:avatar` en cada cambio para que la guía se sincronice.
 * Las listas cerradas se incrustan desde las constantes de arriba: una sola fuente.
 */
export function renderAvatarScript(servidor?: string | AvatarConfig): string {
  const datos = JSON.stringify({
    clave: AVATAR_CLAVE,
    colores: COLORES_AVATAR,
    emojis: EMOJIS_AVATAR,
    defecto:
      servidor && typeof servidor === 'object'
        ? avatarClienteDesdeServidor(servidor)
        : { ...AVATAR_POR_DEFECTO, nombre: normalizarNombreAvatar(servidor) },
    nombreMax: AVATAR_NOMBRE_MAX,
  });
  return `(function () {
  'use strict';
  var D = ${datos};
  function normalizar(raw) {
    var c = { version: 1, nombre: D.defecto.nombre, estilo: D.defecto.estilo, emoji: D.defecto.emoji, color: D.defecto.color };
    if (!raw || typeof raw !== 'object') return c;
    var nombre = typeof raw.nombre === 'string'
      ? raw.nombre.replace(/[<>"'&\\\`\\\\]/g, '').replace(/\\s+/g, ' ').trim().slice(0, D.nombreMax).trim()
      : '';
    if (nombre) c.nombre = nombre;
    if (raw.estilo === 'inicial' || raw.estilo === 'emoji') c.estilo = raw.estilo;
    if (D.emojis.indexOf(raw.emoji) >= 0) c.emoji = raw.emoji;
    if (Object.prototype.hasOwnProperty.call(D.colores, raw.color)) c.color = raw.color;
    return c;
  }
  function glifo(c) {
    if (c.estilo === 'emoji') return c.emoji;
    var m = c.nombre.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]/);
    return (m ? m[0] : 'A').toUpperCase();
  }
  function cargar() {
    try { return normalizar(JSON.parse(localStorage.getItem(D.clave) || 'null')); }
    catch (e) { return normalizar(null); }
  }
  var actual = cargar();
  function aplicar() {
    var color = D.colores[actual.color] || D.colores.azul;
    document.documentElement.style.setProperty('--avatar-color', color);
    var nodos = document.querySelectorAll('[data-avatar]');
    for (var i = 0; i < nodos.length; i += 1) {
      nodos[i].textContent = glifo(actual);
      nodos[i].style.setProperty('--avatar-color', color);
      nodos[i].setAttribute('data-avatar-estilo', actual.estilo);
    }
    var nombres = document.querySelectorAll('[data-avatar-nombre]');
    for (var j = 0; j < nombres.length; j += 1) nombres[j].textContent = actual.nombre;
    document.title = document.title.replace(/^[^·]+·/, actual.nombre + ' ·');
  }
  function guardar(parcial) {
    var mezcla = {};
    for (var k in actual) mezcla[k] = actual[k];
    if (parcial) for (var k2 in parcial) mezcla[k2] = parcial[k2];
    actual = normalizar(mezcla);
    try { localStorage.setItem(D.clave, JSON.stringify(actual)); } catch (e) {}
    // Persistir en el servidor para que manifest/PNG/título sigan al cliente.
    // Best-effort con la cookie de sesión: sin sesión o sin red, localStorage
    // sigue mandando en este navegador.
    try {
      if (window.fetch) {
        var sesion = window.asistentaSesion;
        window.fetch('/api/avatar', {
          method: 'POST',
          headers: sesion
            ? sesion.cabeceras({ 'Content-Type': 'application/json' })
            : { 'Content-Type': 'application/json', 'X-Asistenta-Panel': '1' },
          credentials: 'same-origin',
          body: JSON.stringify(actual)
        }).catch(function () {});
      }
    } catch (e) {}
    aplicar();
    try { document.dispatchEvent(new CustomEvent('asistenta:avatar', { detail: actual })); } catch (e) {}
    return actual;
  }
  window.asistentaAvatar = {
    cargar: function () { return actual; },
    guardar: guardar,
    aplicar: aplicar,
    colores: D.colores,
    emojis: D.emojis
  };
  aplicar();
})();`;
}
