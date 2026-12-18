/**
 * Entorno desde el que se abre /voz (puerta de llamada): PWA instalada,
 * Mini App de Telegram, app Capacitor o pestaña normal del navegador.
 *
 * Detección pura y testeable: recibe señales ya leídas, no toca `window`.
 * El script de cliente (`renderEntornoLlamadaScript`) lee las señales reales
 * y reutiliza estas mismas funciones (serializadas con `toString`, igual que
 * page.ts hace con client-format), así que no hay dos lógicas que diverjan.
 *
 * Honestidad sobre segundo plano: ninguna de estas puertas mantiene el
 * micrófono abierto con la app cerrada o en segundo plano. Eso exige app
 * nativa con CallKit (iOS) / ConnectionService (Android) y push VoIP, que
 * aquí no hay: un aviso push abre /voz al tocarlo, no suena como llamada
 * entrante del sistema. /voz lo dice en pantalla según el entorno.
 */

export type EntornoLlamada = 'telegram' | 'capacitor' | 'pwa-standalone' | 'navegador';

export interface SenalesEntorno {
  /** `location.hash` tal cual (Telegram abre con `#tgWebAppData=...`). */
  hash?: string;
  /** Hay puente de Telegram (`TelegramWebviewProxy` o `Telegram.WebApp`). */
  telegramWebApp?: boolean;
  /** Hay puente de Capacitor (`window.Capacitor`). */
  capacitor?: boolean;
  /** `matchMedia('(display-mode: standalone)').matches` (PWA instalada). */
  standaloneMedia?: boolean;
  /** `navigator.standalone === true` (iOS, app en pantalla de inicio). */
  navigatorStandalone?: boolean;
}

/**
 * Prioridad: Telegram y Capacitor son contenedores con reglas propias (el
 * micrófono vive lo que vive su WebView en primer plano) y ganan a
 * standalone, que dentro de ellos también puede dar positivo.
 */
export function detectarEntornoLlamada(senales: SenalesEntorno): EntornoLlamada {
  const hash = typeof senales.hash === 'string' ? senales.hash : '';
  if (senales.telegramWebApp || /(^|[#&])tgWebAppData=/.test(hash)) return 'telegram';
  if (senales.capacitor) return 'capacitor';
  if (senales.standaloneMedia || senales.navigatorStandalone) return 'pwa-standalone';
  return 'navegador';
}

/** Ninguna puerta web mantiene el micro en segundo plano; ver cabecera. */
export function microEnSegundoPlano(entorno: EntornoLlamada): boolean {
  void entorno;
  return false;
}

/** Aviso corto y honesto para pintar en /voz según el entorno. */
export function avisoEntornoLlamada(entorno: EntornoLlamada): string {
  switch (entorno) {
    case 'telegram':
      return 'Estás en Telegram: la llamada vive mientras esta pantalla esté abierta. Si la cierras o cambias de app, el micrófono se corta.';
    case 'capacitor':
      return 'Estás en la app: deja esta pantalla abierta durante la llamada; en segundo plano el micrófono puede cortarse.';
    case 'pwa-standalone':
      return 'App instalada: deja esta pantalla abierta durante la llamada; si la cierras, el micrófono se corta (no suena como llamada del sistema).';
    case 'navegador':
      return 'Estás en el navegador: deja esta pestaña visible durante la llamada; si la cierras o cambias de app, el micrófono se corta.';
  }
}

/**
 * Script de cliente para /voz: lee las señales reales, expone
 * `window.asistentaEntornoLlamada = { entorno, aviso, microEnSegundoPlano }`
 * y pinta el aviso en `#aviso-entorno` si la página lo trae. Sin red ni
 * token: solo lee `location.hash` y puentes ya presentes.
 */
export function renderEntornoLlamadaScript(): string {
  return `(function () {
  'use strict';
  var detectarEntornoLlamada = ${detectarEntornoLlamada.toString()};
  var avisoEntornoLlamada = ${avisoEntornoLlamada.toString()};
  var standalone = false;
  try {
    standalone = !!(
      window.matchMedia && window.matchMedia('(display-mode: standalone)').matches
    );
  } catch (error) {}
  var entorno = detectarEntornoLlamada({
    hash: window.location.hash || '',
    telegramWebApp: !!(
      window.TelegramWebviewProxy ||
      (window.Telegram && window.Telegram.WebApp)
    ),
    capacitor: !!window.Capacitor,
    standaloneMedia: standalone,
    navigatorStandalone: !!(
      window.navigator && window.navigator.standalone === true
    )
  });
  var aviso = avisoEntornoLlamada(entorno);
  window.asistentaEntornoLlamada = {
    entorno: entorno,
    aviso: aviso,
    microEnSegundoPlano: false
  };
  var caja = document.getElementById('aviso-entorno');
  if (caja) {
    caja.textContent = aviso;
    caja.hidden = false;
  }
})();`;
}
