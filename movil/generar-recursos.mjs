#!/usr/bin/env node
/**
 * Genera los fuentes de icono/splash de la cáscara Capacitor (movil/assets/)
 * desde el mismo logo que dibuja la PWA (src/webui/pwa.ts -> dist/webui/pwa.js),
 * para que icono de PWA y de app nunca diverjan y sin binarios en el repo.
 *
 * Tras flag: sin PA_MOVIL_NATIVO=1 exacto se niega y no escribe nada.
 * Después, con las plataformas añadidas: npx @capacitor/assets generate
 * reparte estos fuentes a todos los tamaños de iOS/Android.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

if (process.env.PA_MOVIL_NATIVO !== '1') {
  console.error('Móvil nativo apagado (PA_MOVIL_NATIVO no vale 1): no genero ningún recurso.');
  process.exit(2);
}

const aqui = dirname(fileURLToPath(import.meta.url));
const moduloIcono = process.env.PA_MOVIL_ICONO_JS ?? join(aqui, '..', 'dist', 'webui', 'pwa.js');
let iconoPng;
try {
  ({ iconoPng } = await import(pathToFileURL(moduloIcono).href));
} catch {
  console.error(
    `No encuentro el logo compilado en ${moduloIcono}. Ejecuta antes «npm run build» en la raíz.`,
  );
  process.exit(1);
}

// --- PNG mínimo: leer el nuestro (filtro 0 por fila) y escribir compuesto ---
const TABLA_CRC = (() => {
  const tabla = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabla[n] = c;
  }
  return tabla;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = (TABLA_CRC[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function trozo(tipo, datos) {
  const cabecera = Buffer.alloc(8);
  cabecera.writeUInt32BE(datos.length, 0);
  cabecera.write(tipo, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([cabecera.subarray(4), datos])), 0);
  return Buffer.concat([cabecera, datos, crc]);
}

function pngDesdeRgba(ancho, alto, rgba) {
  const crudo = Buffer.alloc(alto * (1 + ancho * 4));
  for (let y = 0; y < alto; y += 1) {
    crudo[y * (1 + ancho * 4)] = 0;
    rgba.copy(crudo, y * (1 + ancho * 4) + 1, y * ancho * 4, (y + 1) * ancho * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozo('IHDR', ihdr),
    trozo('IDAT', deflateSync(crudo, { level: 6 })),
    trozo('IEND', Buffer.alloc(0)),
  ]);
}

/** Decodifica el PNG de iconoPng (RGBA, filtro 0: es nuestro propio formato). */
function rgbaDesdePng(png) {
  const ancho = png.readUInt32BE(16);
  const alto = png.readUInt32BE(20);
  const idat = [];
  for (let o = 8; o < png.length; ) {
    const largo = png.readUInt32BE(o);
    const tipo = png.toString('ascii', o + 4, o + 8);
    if (tipo === 'IDAT') idat.push(png.subarray(o + 8, o + 8 + largo));
    o += 12 + largo;
  }
  const crudo = inflateSync(Buffer.concat(idat));
  const rgba = Buffer.alloc(ancho * alto * 4);
  for (let y = 0; y < alto; y += 1) {
    if (crudo[y * (1 + ancho * 4)] !== 0) throw new Error('PNG con filtro no esperado');
    crudo.copy(rgba, y * ancho * 4, y * (1 + ancho * 4) + 1, (y + 1) * (1 + ancho * 4));
  }
  return { ancho, alto, rgba };
}

/** Lienzo de un color con el logo centrado a `ladoLogo` px (vecino más cercano). */
function componer(lado, fondo, logo, ladoLogo) {
  const rgba = Buffer.alloc(lado * lado * 4);
  for (let i = 0; i < lado * lado; i += 1) {
    rgba[i * 4] = fondo[0];
    rgba[i * 4 + 1] = fondo[1];
    rgba[i * 4 + 2] = fondo[2];
    rgba[i * 4 + 3] = 255;
  }
  const desde = Math.floor((lado - ladoLogo) / 2);
  for (let y = 0; y < ladoLogo; y += 1) {
    const sy = Math.floor((y / ladoLogo) * logo.alto);
    for (let x = 0; x < ladoLogo; x += 1) {
      const sx = Math.floor((x / ladoLogo) * logo.ancho);
      const s = (sy * logo.ancho + sx) * 4;
      const d = ((desde + y) * lado + desde + x) * 4;
      rgba[d] = logo.rgba[s];
      rgba[d + 1] = logo.rgba[s + 1];
      rgba[d + 2] = logo.rgba[s + 2];
      rgba[d + 3] = 255;
    }
  }
  return pngDesdeRgba(lado, lado, rgba);
}

const GRAFITO = [17, 24, 39];
const FONDO = GRAFITO; // mismo grafito que la placa del icono: splash sin costura
const icono = iconoPng(1024, true);
const logo = rgbaDesdePng(icono);
const assets = join(aqui, 'assets');
mkdirSync(assets, { recursive: true });
const salidas = {
  'icon-only.png': icono,
  'icon-foreground.png': icono,
  'icon-background.png': componer(1024, GRAFITO, logo, 0),
  'splash.png': componer(2732, FONDO, logo, 1024),
  'splash-dark.png': componer(2732, FONDO, logo, 1024),
};
for (const [nombre, datos] of Object.entries(salidas)) {
  writeFileSync(join(assets, nombre), datos);
  console.log(`movil/assets/${nombre} (${datos.length} bytes)`);
}
console.log('Listo. Con android/ios añadidos: npx @capacitor/assets generate');
