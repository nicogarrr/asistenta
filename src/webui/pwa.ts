/**
 * PWA instalable del panel: manifest, service worker e iconos PNG.
 *
 * Chrome/Android solo ofrece instalar si el manifest trae iconos PNG de 192 y
 * 512 px (un SVG `sizes: any` no basta) e iOS ignora el SVG como
 * apple-touch-icon. Los PNG se dibujan aquí mismo (el logo: «A» blanca y punto
 * azul sobre grafito) y se codifican con zlib: sin binarios en el repo y sin
 * dependencias nuevas. El service worker cachea solo la cáscara (panel, /voz,
 * manifest e iconos); la API nunca se cachea porque lleva datos privados.
 */
import { deflateSync } from 'node:zlib';

export interface RutaIcono {
  size: number;
  maskable: boolean;
}

/** Iconos servidos por el panel; el manifest y el HTML apuntan aquí. */
export const RUTAS_ICONO: Record<string, RutaIcono> = {
  '/icono-192.png': { size: 192, maskable: false },
  '/icono-512.png': { size: 512, maskable: false },
  '/icono-maskable-512.png': { size: 512, maskable: true },
  '/apple-touch-icon.png': { size: 180, maskable: true },
};

export function renderManifestPwa(iconSvgDataUri: string): string {
  return JSON.stringify({
    name: 'Asistenta',
    short_name: 'Asistenta',
    description: 'Tu asistente personal: chat, voz, objetivos, aprobaciones y estado.',
    lang: 'es',
    dir: 'ltr',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    display_override: ['standalone', 'minimal-ui'],
    orientation: 'any',
    background_color: '#0b0f14',
    theme_color: '#0b0f14',
    categories: ['productivity', 'utilities'],
    icons: [
      { src: '/icono-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icono-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/icono-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      { src: iconSvgDataUri, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
    // Puerta de llamada: atajo «Llamar» (mantener pulsado el icono en
    // Android), compartir texto/enlaces hacia /voz (share_target, solo
    // Chrome/Android) y protocolo web+asistenta:// para enlaces propios.
    // Ninguno abre el micrófono solo: /voz pide el toque (gesto del usuario).
    share_target: {
      action: '/voz',
      method: 'GET',
      params: { title: 'titulo', text: 'texto', url: 'enlace' },
    },
    protocol_handlers: [{ protocol: 'web+asistenta', url: '/voz?llamar=1&protocolo=%s' }],
    shortcuts: [
      {
        name: 'Llamar',
        short_name: 'Llamar',
        description: 'Llamar a Asistenta por voz',
        url: '/voz?llamar=1',
        icons: [{ src: '/icono-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Chat',
        short_name: 'Chat',
        description: 'Escribir a Asistenta',
        url: '/#tarjeta-chat',
        icons: [{ src: '/icono-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Objetivos',
        short_name: 'Objetivos',
        description: 'Ver tus objetivos y su avance',
        url: '/#tarjeta-objetivos',
        icons: [{ src: '/icono-192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
  });
}

export function renderServiceWorkerPwa(): string {
  return `'use strict';

// Cáscara de la PWA: panel, voz, manifest e iconos. La API nunca se cachea.
const CACHE = 'asistenta-webui-v4';
const CORE = [
  '/',
  '/voz',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/icon-180.png',
  '/icono-192.png',
  '/icono-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(function (cache) {
        // addAll es todo-o-nada: un icono que falle no debe tumbar la instalación.
        return Promise.all(
          CORE.map(function (ruta) {
            return cache.add(ruta).catch(function () {});
          })
        );
      })
      .then(function () {
        return self.skipWaiting();
      })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (claves) {
        return Promise.all(
          claves
            .filter(function (clave) {
              return clave !== CACHE;
            })
            .map(function (clave) {
              return caches.delete(clave);
            })
        );
      })
      .then(function () {
        return self.clients.claim();
      })
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.tipo === 'saltar-espera') self.skipWaiting();
});

self.addEventListener('fetch', function (event) {
  var peticion = event.request;
  if (peticion.method !== 'GET') return;

  var url = new URL(peticion.url);
  if (url.origin !== self.location.origin) return;

  // La API siempre va a la red y nunca se cachea: puede contener datos privados.
  if (url.pathname.indexOf('/api/') === 0) {
    event.respondWith(
      fetch(peticion).catch(function () {
        return new Response(JSON.stringify({ error: 'Sin conexión con el panel.' }), {
          status: 503,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
          }
        });
      })
    );
    return;
  }

  // Navegar: fresco si hay red (y se guarda la copia), cáscara cacheada si no.
  if (peticion.mode === 'navigate') {
    event.respondWith(
      fetch(peticion)
        .then(function (respuesta) {
          if (respuesta.ok) {
            var copia = respuesta.clone();
            caches.open(CACHE).then(function (cache) {
              cache.put(url.pathname, copia);
            });
          }
          return respuesta;
        })
        .catch(function () {
          return caches.match(url.pathname).then(function (copia) {
            return copia || caches.match('/');
          }).then(function (copia) {
            return (
              copia ||
              new Response('Sin conexión', {
                status: 503,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' }
              })
            );
          });
        })
    );
    return;
  }

  // Manifest e iconos: cache primero, red de reserva (y se refresca la copia).
  if (url.pathname === '/manifest.webmanifest' || url.pathname.indexOf('/icono-') === 0 ||
    url.pathname.indexOf('/icon-') === 0) {
    event.respondWith(
      caches.match(peticion).then(function (copia) {
        var red = fetch(peticion)
          .then(function (respuesta) {
            if (respuesta.ok) {
              var clon = respuesta.clone();
              caches.open(CACHE).then(function (cache) {
                cache.put(peticion, clon);
              });
            }
            return respuesta;
          })
          .catch(function () {
            return copia;
          });
        return copia || red;
      })
    );
  }
});
// Avisos push (PA_PUSH=1 en el PC): el texto llega cifrado y solo se pinta
// aquí. Sin suscripción este manejador nunca se dispara.
self.addEventListener('push', function (event) {
  var datos = { titulo: 'Asistenta', cuerpo: '', url: '/', tag: 'asistenta', tipo: 'aviso' };
  try {
    if (event.data) {
      var leido = event.data.json();
      if (leido && typeof leido === 'object') {
        if (typeof leido.titulo === 'string' && leido.titulo) datos.titulo = leido.titulo;
        if (typeof leido.cuerpo === 'string') datos.cuerpo = leido.cuerpo;
        // Solo rutas propias: «//otro-host» es URL externa disfrazada.
        if (typeof leido.url === 'string' && /^\\/(?!\\/)[^\\s\\\\]*$/.test(leido.url)) datos.url = leido.url;
        if (typeof leido.tag === 'string' && leido.tag) datos.tag = leido.tag;
        if (leido.tipo === 'llamada') datos.tipo = 'llamada';
      }
    }
  } catch (e) {}
  // Aviso de llamada: se queda en pantalla (requireInteraction), vibra y
  // ofrece «Llamar»/«Descartar». No es una llamada del sistema (sin CallKit
  // ni ConnectionService en la PWA): al tocar abre /voz y ahí se pulsa hablar.
  var esLlamada = datos.tipo === 'llamada';
  var opciones = {
    body: datos.cuerpo,
    tag: datos.tag,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    renotify: esLlamada,
    requireInteraction: esLlamada,
    data: { url: esLlamada && datos.url === '/' ? '/voz?llamar=1' : datos.url }
  };
  if (esLlamada) {
    opciones.vibrate = [200, 100, 200, 100, 400];
    opciones.actions = [
      { action: 'llamar', title: 'Llamar' },
      { action: 'descartar', title: 'Descartar' }
    ];
  }
  event.waitUntil(self.registration.showNotification(datos.titulo, opciones));
});

// El navegador puede rotar la suscripción (endpoint nuevo) sin avisar a la
// página: sin esto, el push moría en silencio hasta reactivarlo a mano. Aquí
// se recrea con la misma clave VAPID; el panel la registra en el PC en su
// siguiente apertura (el service worker no tiene el token del panel, que
// vive en localStorage, y no debe tenerlo).
self.addEventListener('pushsubscriptionchange', function (event) {
  var clave =
    event.oldSubscription && event.oldSubscription.options
      ? event.oldSubscription.options.applicationServerKey
      : null;
  if (!clave) return;
  event.waitUntil(
    self.registration.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: clave })
      .catch(function () {})
  );
});

// Tocar el aviso abre el panel (o enfoca la ventana ya abierta) en su ruta.
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  if (event.action === 'descartar') return;
  var destino = (event.notification.data && event.notification.data.url) || '/';
  if (!/^\\/(?!\\/)[^\\s\\\\]*$/.test(destino)) destino = '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (ventanas) {
      for (var i = 0; i < ventanas.length; i += 1) {
        if ('focus' in ventanas[i]) {
          if ('navigate' in ventanas[i]) ventanas[i].navigate(destino).catch(function () {});
          return ventanas[i].focus();
        }
      }
      return self.clients.openWindow(destino);
    })
  );
});
`;
}

// --- Icono PNG dibujado y codificado sin dependencias -----------------------

type Rgb = readonly [number, number, number];
const GRAFITO: Rgb = [17, 24, 39];
const BLANCO: Rgb = [255, 255, 255];
const AZUL: Rgb = [79, 140, 255];

/** Distancia de un punto al segmento (para trazar la «A» con extremos redondos). */
function distanciaSegmento(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  const cx = px - (ax + t * dx);
  const cy = py - (ay + t * dy);
  return Math.sqrt(cx * cx + cy * cy);
}

/** Cobertura suave 0..1 según la distancia al borde (antialias de 1 px). */
function cobertura(distancia: number, radio: number): number {
  return Math.max(0, Math.min(1, radio - distancia + 0.5));
}

/**
 * PNG cuadrado del logo. `maskable` pinta el fondo a sangre y encoge el dibujo
 * a la zona segura (80 % central) que Android recorta en círculo/ardilla;
 * el normal deja esquinas redondeadas transparentes como el SVG.
 */
export function iconoPng(size: number, maskable = false): Buffer {
  if (!Number.isInteger(size) || size < 16 || size > 1024) {
    throw new Error(`tamaño de icono no válido: ${size}`);
  }
  const escala = size / 512;
  const encoge = maskable ? 0.78 : 1;
  const centro = 256;
  const a = (v: number) => centro + (v - centro) * encoge;
  // La «A» del logo (rejilla 512) y su punto azul.
  const pataIzq = [a(150), a(396), a(256), a(120)] as const;
  const pataDer = [a(256), a(120), a(362), a(396)] as const;
  const trazo = 29 * encoge; // semigrosor (stroke-width 58)
  const punto = { x: a(256), y: a(318), r: 30 * encoge };
  const radioEsquina = 112;

  const crudo = Buffer.alloc(size * (1 + size * 4));
  let o = 0;
  for (let y = 0; y < size; y += 1) {
    crudo[o] = 0; // filtro PNG: ninguno
    o += 1;
    for (let x = 0; x < size; x += 1) {
      const px = (x + 0.5) / escala;
      const py = (y + 0.5) / escala;
      // Fondo: placa grafito (redondeada salvo maskable, que va a sangre).
      let alfaFondo = 1;
      if (!maskable) {
        const dx = Math.max(Math.abs(px - centro) - (centro - radioEsquina), 0);
        const dy = Math.max(Math.abs(py - centro) - (centro - radioEsquina), 0);
        const borde = Math.hypot(dx, dy);
        alfaFondo = Math.max(0, Math.min(1, radioEsquina - borde + 0.5 / escala));
      }
      let [r, g, b] = GRAFITO;
      const dA = Math.min(
        distanciaSegmento(px, py, pataIzq[0], pataIzq[1], pataIzq[2], pataIzq[3]),
        distanciaSegmento(px, py, pataDer[0], pataDer[1], pataDer[2], pataDer[3]),
      );
      const alfaA = cobertura(dA, trazo) * alfaFondo;
      r += (BLANCO[0] - r) * alfaA;
      g += (BLANCO[1] - g) * alfaA;
      b += (BLANCO[2] - b) * alfaA;
      const dPuntoX = px - punto.x;
      const dPuntoY = py - punto.y;
      const alfaPunto =
        cobertura(Math.sqrt(dPuntoX * dPuntoX + dPuntoY * dPuntoY), punto.r) * alfaFondo;
      r += (AZUL[0] - r) * alfaPunto;
      g += (AZUL[1] - g) * alfaPunto;
      b += (AZUL[2] - b) * alfaPunto;
      crudo[o] = Math.round(r);
      crudo[o + 1] = Math.round(g);
      crudo[o + 2] = Math.round(b);
      crudo[o + 3] = Math.round(255 * alfaFondo);
      o += 4;
    }
  }
  return pngDesdeCrudo(size, size, crudo);
}

const TABLA_CRC = (() => {
  const tabla = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabla[n] = c;
  }
  return tabla;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = (TABLA_CRC[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function trozoPng(tipo: string, datos: Buffer): Buffer {
  const cabecera = Buffer.alloc(8);
  cabecera.writeUInt32BE(datos.length, 0);
  cabecera.write(tipo, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([cabecera.subarray(4), datos])), 0);
  return Buffer.concat([cabecera, datos, crc]);
}

function pngDesdeCrudo(ancho: number, alto: number, crudo: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozoPng('IHDR', ihdr),
    trozoPng('IDAT', deflateSync(crudo, { level: 6 })),
    trozoPng('IEND', Buffer.alloc(0)),
  ]);
}
