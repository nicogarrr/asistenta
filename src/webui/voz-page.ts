import { type AvatarConfig, avatarConfig, escapeHtml, renderAvatarScript } from './avatar.js';
import { renderBargeInScript } from './barge-in.js';
import { renderEntornoLlamadaScript } from './entorno-llamada.js';
import { renderMiniAppReadyScript } from './miniapp.js';
import { renderSesionScript } from './sesion-cliente.js';
import { VOZ_ENCARGO_JS } from './voz-encargo.js';
import { VOZ_LLAMADA_JS } from './voz-llamada.js';
import { VOZ_WAV_JS } from './voz-wav.js';
/**
 * /voz: hablar con Asistenta desde el móvil (Mini App de Telegram con /voz, o el
 * navegador del móvil por Tailscale). Pulsas, hablas, la nota va al PC, el whisper local
 * la transcribe, responde el mismo hilo principal que Telegram y el móvil lo lee en voz
 * alta (con la voz local del PC o speechSynthesis como reserva). «Manos libres» corta
 * sola tras un silencio y vuelve a escuchar después de la respuesta; tocar el orbe
 * mientras habla interrumpe al instante (barge-in) y vuelve a escuchar.
 * Página estática sin CDN, como el panel; el micrófono exige https (Tailscale Serve).
 */
export function renderVozPage(cfg: AvatarConfig = avatarConfig(), vozLive = false): string {
  const nombre = escapeHtml(cfg.nombre);
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${cfg.fondo}" />
<meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-title" content="${nombre}" />
<title>${nombre} · Voz</title>
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
<link rel="apple-touch-icon" sizes="180x180" href="/icon-180.png" />
<style>
  :root {
    color-scheme: dark;
    --bg: #050a12;
    --surface: #0b1522;
    --surface-2: #102033;
    --border: #1b3147;
    --text: #e9f3fb;
    --muted: #92adc4;
    --accent: #38f2e6;
    --rec: #fb7185;
    --speak: #34d399;
    --think: #fbbf24;
    --nivel: 0;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 17px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background-color: var(--bg);
    background-image:
      radial-gradient(920px 520px at 50% 104%, rgba(56, 242, 230, 0.14) 0%, transparent 62%),
      radial-gradient(840px 440px at 14% -8%, rgba(56, 189, 248, 0.13) 0%, transparent 60%),
      linear-gradient(to right, rgba(56, 242, 230, 0.035) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(56, 242, 230, 0.035) 1px, transparent 1px);
    background-size: auto, auto, 32px 32px, 32px 32px;
    background-attachment: fixed;
    color: var(--text);
    display: flex;
    flex-direction: column;
    min-height: 100vh;
    min-height: 100dvh;
  }
  .cabecera-voz {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: calc(10px + env(safe-area-inset-top, 0px)) 16px 10px;
    font-weight: 700;
    background: rgba(11, 21, 34, 0.72);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border-bottom: 1px solid rgba(56, 242, 230, 0.18);
    box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);
  }
  .cabecera-voz img { border-radius: 10px; }
  .avatar-voz {
    width: 40px; height: 40px; border-radius: 13px; flex: none;
    display: grid; place-items: center;
    font-size: 20px; font-weight: 700;
    color: var(--avatar-color, var(--accent));
    border: 1px solid var(--avatar-color, rgba(56, 242, 230, 0.35));
    background: linear-gradient(145deg, var(--surface-2), var(--surface));
    box-shadow: inset 0 0 12px rgba(56, 242, 230, 0.12);
  }
  .cabecera-voz .nombre { font-weight: 700; letter-spacing: 0.01em; }
  .cabecera-voz a {
    color: var(--accent);
    text-decoration: none;
    font-size: 14px;
    font-weight: 600;
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid rgba(56, 242, 230, 0.24);
    background: rgba(16, 32, 51, 0.72);
    transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
  }
  .cabecera-voz a:first-of-type { margin-left: auto; }
  .cabecera-voz a:hover, .cabecera-voz a:focus-visible {
    background: rgba(56, 242, 230, 0.14);
    border-color: rgba(56, 242, 230, 0.55);
    box-shadow: 0 0 12px rgba(56, 242, 230, 0.2);
    outline: none;
  }
  .chip-modo {
    display: inline-flex;
    align-items: center;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid rgba(56, 242, 230, 0.34);
    background: rgba(8, 24, 38, 0.85);
    color: var(--accent);
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }
  .btn-cabecera {
    min-height: 36px;
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: rgba(11, 21, 34, 0.86);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease, color 160ms ease;
  }
  .btn-cabecera:hover, .btn-cabecera:focus-visible {
    border-color: rgba(56, 242, 230, 0.55);
    background: rgba(56, 242, 230, 0.12);
    color: var(--accent);
    box-shadow: 0 0 12px rgba(56, 242, 230, 0.18);
    outline: none;
  }
  .continuidad-voz { margin: 10px 16px 0; }
  .continuidad-voz button {
    min-height: 44px; padding: 8px 14px; border-radius: 999px;
    border: 1px solid rgba(56, 242, 230, 0.26);
    font: inherit; font-size: 14px; font-weight: 500;
    background: rgba(11, 21, 34, 0.78);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    color: var(--accent);
    cursor: pointer;
    transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
  }
  .continuidad-voz button:hover:not(:disabled), .continuidad-voz button:focus-visible {
    background: rgba(56, 242, 230, 0.12);
    border-color: rgba(56, 242, 230, 0.55);
    box-shadow: 0 0 14px rgba(56, 242, 230, 0.16);
    outline: none;
  }
  .continuidad-voz button:disabled { opacity: .65; cursor: progress; }
  #estado-ultimo-encargo { color: var(--muted); font-size: 15px; overflow-wrap: anywhere; max-width: 62ch; }
  #estado-ultimo-encargo:not(:empty) { margin-top: 6px; }
  main { flex: 1; padding: 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
  .yo, .ella {
    margin: 0; padding: 11px 15px; border-radius: 16px; max-width: 88%;
    white-space: pre-wrap; word-break: break-word;
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
  }
  .yo {
    background: linear-gradient(135deg, rgba(16, 48, 72, 0.84), rgba(11, 29, 46, 0.88));
    border: 1px solid rgba(56, 242, 230, 0.28);
    margin-left: auto;
  }
  .ella {
    background: rgba(11, 21, 34, 0.78);
    border: 1px solid var(--border);
  }
  .ella .texto-voz {
    display: block;
  }
  .btn-copiar-voz {
    display: inline-flex;
    align-items: center;
    margin-top: 8px;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid rgba(56, 242, 230, 0.28);
    background: rgba(16, 32, 51, 0.85);
    color: var(--accent);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
    cursor: pointer;
    transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
  }
  .btn-copiar-voz:hover, .btn-copiar-voz:focus-visible {
    background: rgba(56, 242, 230, 0.14);
    border-color: rgba(56, 242, 230, 0.65);
    box-shadow: 0 0 0 3px rgba(56, 242, 230, 0.16);
    outline: none;
  }
  footer {
    padding: 16px 16px calc(16px + env(safe-area-inset-bottom, 0px));
    display: grid;
    gap: 10px;
    justify-items: center;
    border-top: 1px solid rgba(56, 242, 230, 0.16);
    background: rgba(5, 10, 18, 0.82);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
  }
  .estado-fila { display: inline-flex; align-items: center; gap: 8px; min-height: 1.5em; }
  .estado-punto {
    width: 9px; height: 9px; border-radius: 50%;
    background: var(--muted);
    transition: background-color 180ms ease, box-shadow 180ms ease;
  }
  .estado-punto[data-fase="grabando"] { background: var(--rec); box-shadow: 0 0 10px var(--rec); }
  .estado-punto[data-fase="pensando"] { background: var(--think); box-shadow: 0 0 10px var(--think); }
  .estado-punto[data-fase="hablando"] { background: var(--speak); box-shadow: 0 0 10px var(--speak); }
  .orbe-caja {
    position: relative;
    width: 172px;
    height: 172px;
    display: grid;
    place-items: center;
  }
  .orbe-halo {
    position: absolute;
    inset: 8px;
    border-radius: 50%;
    pointer-events: none;
    background: radial-gradient(circle, rgba(56, 242, 230, 0.34) 0%, transparent 70%);
    transform: scale(calc(1 + var(--nivel, 0) * 0.44));
    opacity: 0.48;
    transition: transform 90ms linear, opacity 180ms ease, background 200ms ease;
  }
  .orbe-anillo {
    position: absolute;
    border-radius: 50%;
    pointer-events: none;
    transition: border-color 200ms ease, box-shadow 200ms ease, opacity 200ms ease, scale 90ms linear;
  }
  .orbe-anillo-ext {
    inset: 4px;
    border: 1.5px dashed rgba(56, 242, 230, 0.36);
    border-top-color: rgba(56, 242, 230, 0.85);
    border-right-color: rgba(56, 242, 230, 0.14);
    box-shadow: 0 0 18px rgba(56, 242, 230, 0.12);
    opacity: 0.72;
    animation: girar-anillo 18s linear infinite;
  }
  .orbe-anillo-int {
    inset: 14px;
    border: 1.5px solid transparent;
    border-top-color: rgba(56, 242, 230, 0.75);
    border-bottom-color: rgba(56, 242, 230, 0.34);
    opacity: 0.78;
    animation: girar-anillo-inv 12s linear infinite;
  }
  .orbe-caja[data-fase="grabando"] .orbe-halo {
    background: radial-gradient(circle, rgba(251, 113, 133, 0.48) 0%, transparent 72%);
    opacity: 0.96;
  }
  .orbe-caja[data-fase="grabando"] .orbe-anillo-ext {
    border-color: rgba(251, 113, 133, 0.42);
    border-top-color: rgba(251, 113, 133, 0.95);
    box-shadow: 0 0 22px rgba(251, 113, 133, 0.28);
    opacity: 0.96;
    scale: calc(1 + var(--nivel, 0) * 0.22);
    animation: girar-anillo 5s linear infinite;
  }
  .orbe-caja[data-fase="grabando"] .orbe-anillo-int {
    border-top-color: rgba(251, 113, 133, 0.92);
    border-bottom-color: rgba(251, 113, 133, 0.46);
    opacity: 0.94;
    scale: calc(1 + var(--nivel, 0) * 0.14);
    animation: girar-anillo-inv 3.5s linear infinite;
  }
  .orbe-caja[data-fase="pensando"] .orbe-halo {
    background: radial-gradient(circle, rgba(251, 191, 36, 0.42) 0%, transparent 72%);
    animation: pulso-pensar 1.3s ease-in-out infinite;
  }
  .orbe-caja[data-fase="pensando"] .orbe-anillo-ext {
    border-color: rgba(251, 191, 36, 0.36);
    border-top-color: rgba(251, 191, 36, 0.94);
    box-shadow: 0 0 20px rgba(251, 191, 36, 0.24);
    opacity: 0.92;
    animation: girar-anillo 2.6s linear infinite;
  }
  .orbe-caja[data-fase="pensando"] .orbe-anillo-int {
    border-top-color: rgba(251, 191, 36, 0.9);
    border-bottom-color: rgba(251, 191, 36, 0.42);
    opacity: 0.9;
    animation: girar-anillo-inv 1.8s linear infinite;
  }
  .orbe-caja[data-fase="hablando"] .orbe-halo {
    background: radial-gradient(circle, rgba(52, 211, 153, 0.45) 0%, transparent 72%);
    animation: pulso-hablar 1.1s ease-in-out infinite;
  }
  .orbe-caja[data-fase="hablando"] .orbe-anillo-ext {
    border-color: rgba(52, 211, 153, 0.38);
    border-top-color: rgba(52, 211, 153, 0.94);
    box-shadow: 0 0 22px rgba(52, 211, 153, 0.26);
    opacity: 0.94;
    animation: girar-anillo 7s linear infinite;
  }
  .orbe-caja[data-fase="hablando"] .orbe-anillo-int {
    border-top-color: rgba(52, 211, 153, 0.92);
    border-bottom-color: rgba(52, 211, 153, 0.45);
    opacity: 0.92;
    animation: girar-anillo-inv 4.5s linear infinite;
  }
  #boton {
    position: relative;
    z-index: 1;
    width: 128px;
    height: 128px;
    border-radius: 50%;
    border: 1.5px solid rgba(56, 242, 230, 0.55);
    font: inherit;
    font-weight: 600;
    background: radial-gradient(circle at 38% 30%, rgba(56, 242, 230, 0.32), #0f2c44 58%, #071422 100%);
    color: var(--text);
    text-shadow: 0 1px 8px rgba(5, 10, 18, 0.7);
    cursor: pointer;
    box-shadow: inset 0 0 22px rgba(56, 242, 230, 0.26), 0 0 26px rgba(56, 242, 230, 0.2), 0 10px 28px rgba(0, 0, 0, 0.55);
    transition: transform 120ms ease, background 180ms ease, border-color 180ms ease, box-shadow 180ms ease;
  }
  #boton:active { transform: scale(0.96); }
  #boton.grabando {
    border-color: rgba(251, 113, 133, 0.75);
    background: radial-gradient(circle at 35% 30%, #fb7185, #be123c 72%, #7f1d1d 100%);
    box-shadow: inset 0 0 20px rgba(255, 228, 230, 0.25), 0 0 0 6px rgba(251, 113, 133, 0.2), 0 10px 28px rgba(0, 0, 0, 0.55);
  }
  #boton.pensando {
    border-color: rgba(251, 191, 36, 0.75);
    background: radial-gradient(circle at 35% 30%, #fbbf24, #b45309 75%, #78350f 100%);
    box-shadow: inset 0 0 20px rgba(254, 243, 199, 0.22), 0 0 24px rgba(251, 191, 36, 0.24), 0 10px 28px rgba(0, 0, 0, 0.55);
  }
  #boton.hablando {
    border-color: rgba(52, 211, 153, 0.75);
    background: radial-gradient(circle at 35% 30%, #34d399, #059669 72%, #064e3b 100%);
    box-shadow: inset 0 0 20px rgba(209, 250, 229, 0.24), 0 0 0 6px rgba(52, 211, 153, 0.2), 0 10px 28px rgba(0, 0, 0, 0.55);
  }
  #boton:disabled { opacity: .55; cursor: progress; }
  #reintentar {
    padding: 8px 16px;
    border-radius: 999px;
    border: 1px solid rgba(56, 242, 230, 0.26);
    background: var(--surface-2);
    color: var(--accent);
    font: inherit;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
  }
  #estado { min-height: 1.4em; font-size: 15px; color: var(--muted); text-align: center; }
  .opciones { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 16px; }
  /* Dictado con teclado (Hex): texto ya transcrito en el iPhone, gratis y en
     local; entra por /api/chat. Hex solo dicta: no toca la pantalla. */
  .dictado { display: flex; gap: 8px; width: 100%; max-width: 560px; }
  .dictado textarea {
    flex: 1; min-height: 48px; max-height: 120px; resize: vertical;
    border-radius: 14px; border: 1px solid var(--border);
    background: rgba(11, 21, 34, 0.86);
    color: var(--text); font: inherit; padding: 10px 12px;
    transition: border-color 160ms ease, box-shadow 160ms ease;
  }
  .dictado textarea:focus {
    outline: none;
    border-color: rgba(56, 242, 230, 0.6);
    box-shadow: 0 0 0 3px rgba(56, 242, 230, 0.12);
  }
  .dictado button {
    padding: 10px 18px; border-radius: 14px;
    border: 1px solid rgba(56, 242, 230, 0.35);
    background: linear-gradient(135deg, rgba(56, 242, 230, 0.18), rgba(16, 32, 51, 0.92));
    color: var(--accent); font: inherit; font-weight: 600; cursor: pointer;
    transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
  }
  .dictado button:hover:not(:disabled), .dictado button:focus-visible {
    border-color: rgba(56, 242, 230, 0.65);
    box-shadow: 0 0 14px rgba(56, 242, 230, 0.18);
    outline: none;
  }
  .dictado button:disabled { opacity: .55; cursor: progress; }
  label { font-size: 15px; display: inline-flex; align-items: center; gap: 6px; }
  #tiempos { min-height: 1em; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
  @keyframes girar-anillo {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
  @keyframes girar-anillo-inv {
    from { transform: rotate(360deg); }
    to { transform: rotate(0deg); }
  }
  @keyframes pulso-pensar {
    0%, 100% { transform: scale(0.95); opacity: 0.45; }
    50% { transform: scale(1.22); opacity: 0.9; }
  }
  @keyframes pulso-hablar {
    0%, 100% { transform: scale(1.0); opacity: 0.55; }
    50% { transform: scale(1.28); opacity: 0.95; }
  }
  @media (prefers-reduced-motion: reduce) {
    .orbe-halo, .orbe-anillo, #boton, .estado-punto, .btn-cabecera, .btn-copiar-voz { animation: none !important; transition: none !important; }
  }
</style>
</head>
<body>
<header class="cabecera-voz">
  <span class="avatar-voz" data-avatar aria-hidden="true">${escapeHtml(cfg.inicial)}</span>
  <span class="nombre" data-avatar-nombre>${nombre}</span>
  <span id="modo-voz-chip" class="chip-modo" aria-live="polite">VOZ · PC</span>
  <a href="/">Panel</a>
  <a href="/#tarjeta-chat">Chat</a>
  <button id="limpiar-chat" type="button" class="btn-cabecera" title="Limpiar conversación visible">Limpiar</button>
</header>
<section class="continuidad-voz" aria-label="Continuidad entre dispositivos">
  <button id="ver-ultimo-encargo" type="button" aria-controls="estado-ultimo-encargo">Ver último encargo</button>
  <div id="estado-ultimo-encargo" role="status" aria-atomic="true"></div>
</section>
<main id="chat" aria-live="polite"></main>
<footer>
  <div class="estado-fila">
    <span id="estado-punto" class="estado-punto" data-fase="reposo" aria-hidden="true"></span>
    <div id="estado" role="status">Pulsa el botón y habla.</div>
  </div>
  <div id="tiempos" hidden></div>
  <div id="orbe-caja" class="orbe-caja" data-fase="reposo">
    <span class="orbe-halo" aria-hidden="true"></span>
    <span class="orbe-anillo orbe-anillo-ext" aria-hidden="true"></span>
    <span class="orbe-anillo orbe-anillo-int" aria-hidden="true"></span>
    <button id="boton" type="button" aria-keyshortcuts="Space">🎙️ Hablar</button>
  </div>
  <button id="reintentar" type="button" hidden>Reintentar</button>
  <small id="aviso-entorno" role="note" hidden></small>
  <small id="ayuda-dictado">Toca el cuadro y usa el micrófono del teclado (iPhone, Hex o Gboard). Asistenta recibe solo el texto al enviar.</small>
  <form class="dictado" id="dictado">
    <textarea id="dictado-texto" aria-describedby="ayuda-dictado" rows="2" placeholder="Dicta con Hex o escribe aquí…" aria-label="Dicta con Hex o escribe aquí"></textarea>
    <button id="dictado-enviar" type="submit">Enviar</button>
  </form>
  <div class="opciones">
    <label><input id="manos" type="checkbox"> Manos libres</label>
    <label title="Con manos libres, si hablas encima mientras respondo me callo y te escucho"><input id="barge" type="checkbox" checked> Interrumpir hablando</label>
    <label><input id="leer" type="checkbox" checked> Leer respuestas en voz alta</label>
    <label><input id="vertiempos" type="checkbox"> Ver tiempos</label>
  </div>
</footer>
<script>
${renderSesionScript()}
</script>
<script>
${renderMiniAppReadyScript()}
</script>
<script>
${renderEntornoLlamadaScript()}
</script>
<script>
${renderAvatarScript(cfg)}
${renderBargeInScript()}
</script>
<script>
(function () {
  // Sesión por cookie HttpOnly (sesion-cliente.ts): «Llamar a Asistenta»
  // abre /voz#paToken=… y el token se canjea una vez; no se guarda en
  // localStorage ni viaja en la URL. 'desconocida' = puede haber cookie de
  // otra visita (panel o Mini App) y se comprueba llamando.
  var sesion = window.asistentaSesion;
  var sesionEstado = 'desconocida';
  if (sesion) sesion.listo.then(function (estado) { sesionEstado = estado; });
  document.addEventListener('asistenta:sesion', function () { sesionEstado = 'ok'; });
  function cabeceras(extra) { return sesion ? sesion.cabeceras(extra) : Object.assign({ 'X-Asistenta-Panel': '1' }, extra || {}); }
  function sinSesion() { return sesionEstado === 'sin'; }
  var chat = document.getElementById('chat');
  var estado = document.getElementById('estado');
  var estadoPunto = document.getElementById('estado-punto');
  var orbeCaja = document.getElementById('orbe-caja');
  var tiempos = document.getElementById('tiempos');
  var boton = document.getElementById('boton');
  var barge = document.getElementById('barge');
  try { barge.checked = localStorage.getItem('asistenta.voz.barge') !== '0'; } catch (e) {}
  barge.addEventListener('change', function () {
    try { localStorage.setItem('asistenta.voz.barge', barge.checked ? '1' : '0'); } catch (e) {}
    if (!barge.checked) pararBarge();
  });
  var manos = document.getElementById('manos');
  var leer = document.getElementById('leer');
  var otraVez = document.getElementById('reintentar');
  // Tope de /api/voz: al superarlo no se puede certificar qué hizo el turno.
  var TOPE_VOZ_MS = 60000;
  var grabador = null, trozos = [], flujo = null, vigia = null, ctxNivel = null;
  var apertura = null, captura = null;
  var hablandoDirecto = false;
  var urlAudioActiva = null;
  var peticionActiva = null, convirtiendo = false;
  // Sube en cada interrupción y en cada petición nueva: los callbacks de una
  // respuesta ya interrumpida (fin de audio, resto, pendiente) no reviven.
  var generacion = 0;

  function fijarFase(fase) {
    // El GET de /resto puede terminar antes de que acabe la frase en curso.
    if (fase === 'reposo' && sonando) return;
    if (fase === 'hablando') vigilarBarge();
    else if (fase === 'grabando' || fase === 'reposo' || (!sonando && !hablandoDirecto)) pararBarge();
    if (orbeCaja) orbeCaja.setAttribute('data-fase', fase);
    if (estadoPunto) estadoPunto.setAttribute('data-fase', fase);
    boton.classList.remove('grabando', 'pensando', 'hablando');
    if (fase === 'grabando') {
      boton.classList.add('grabando');
      boton.textContent = '⏹ Enviar';
      boton.disabled = false;
    } else if (fase === 'pensando') {
      boton.classList.add('pensando');
      // Pensando también se puede interrumpir: corta la petición en vuelo.
      boton.textContent = '✋ Interrumpir';
      boton.disabled = false;
    } else if (fase === 'hablando') {
      boton.classList.add('hablando');
      boton.textContent = '✋ Interrumpir';
      boton.disabled = false;
    } else {
      boton.textContent = '🎙️ Hablar';
      boton.disabled = false;
      fijarNivel(0);
    }
  }
  function fijarNivel(rms) {
    if (!orbeCaja) return;
    var n = Math.max(0, Math.min(1, (rms || 0) * 4));
    orbeCaja.style.setProperty('--nivel', n.toFixed(2));
  }
  function decir(t) { estado.textContent = t; }
  // Sin datos o wifi en el móvil no es Asistenta rota: se dice así (Nico, 7 nov: se
  // quedó sin datos y parecía que Asistenta no contestaba).
  var SIN_CONEXION = 'Sin conexión en el móvil: revisa los datos o el wifi. Asistenta no tiene la culpa.';
  function sinRed() {
    if (navigator.onLine === false) return SIN_CONEXION;
    return 'No llego al PC: o el móvil no tiene datos/wifi, o Tailscale está apagado en el móvil, o el PC está apagado.';
  }
  window.addEventListener('offline', function () { decir(SIN_CONEXION); });
  window.addEventListener('online', function () { decir('Conexión de vuelta. Pulsa el botón y habla.'); });
  function linea(clase, t) {
    var p = document.createElement('p'); p.className = clase;
    if (clase === 'ella' && typeof t === 'string' && t.trim()) {
      var cuerpo = document.createElement('span');
      cuerpo.className = 'texto-voz';
      cuerpo.textContent = t;
      p.appendChild(cuerpo);
      var copiar = document.createElement('button');
      copiar.type = 'button';
      copiar.className = 'btn-copiar-voz';
      copiar.setAttribute('aria-label', 'Copiar respuesta');
      copiar.textContent = 'Copiar';
      var timerCopiar = null;
      copiar.addEventListener('click', function () {
        var clip = typeof navigator !== 'undefined' && navigator.clipboard;
        if (!clip || typeof clip.writeText !== 'function') return;
        try {
          Promise.resolve(clip.writeText(t)).then(function () {
            copiar.textContent = 'Copiado';
            if (timerCopiar !== null) clearTimeout(timerCopiar);
            timerCopiar = setTimeout(function () {
              copiar.textContent = 'Copiar';
              timerCopiar = null;
            }, 1400);
          }, function () {});
        } catch (e) {}
      });
      p.appendChild(copiar);
    } else {
      p.textContent = t;
    }
    chat.appendChild(p); chat.scrollTop = chat.scrollHeight;
  }

  var datos = new URLSearchParams((location.hash || '').slice(1)).get('tgWebAppData');
  if (datos) {
    // La firma de Telegram crea la cookie de sesión (sin token en el
    // WebView). Si el canje falla pero ya había sesión, se sigue con ella
    // en vez de asustar con un rechazo.
    fetch('/api/miniapp', {
      method: 'POST',
      headers: cabeceras({ 'Content-Type': 'application/json' }),
      credentials: 'same-origin',
      body: JSON.stringify({ initData: datos, enmarcado: window.self !== window.top })
    })
      .then(function (r) { return r.ok; })
      .then(function (ok) {
        if (ok) {
          sesionEstado = 'ok';
          try { localStorage.removeItem('asistenta.webui.token'); } catch (e) {}
          if (sesion) sesion.marcar();
          decir('Listo. Pulsa el botón y habla.');
        } else if (sesionEstado !== 'ok') {
          decir('Telegram no ha confirmado que seas tú. Ábrelo desde tu chat con el bot (/voz).');
        }
      })
      .catch(function () { if (sesionEstado !== 'ok') decir(sinRed()); });
  } else if (sesion) {
    sesion.listo.then(function (estado) {
      var marca = '';
      try { marca = localStorage.getItem('asistenta.webui.sesion') || ''; } catch (e) {}
      if (estado !== 'ok' && !marca) {
        decir('Abre esto desde Telegram con /voz, o abre antes el panel en este navegador.');
      }
    });
  }

${VOZ_ENCARGO_JS}
  // iOS solo deja sonar audio que nace de un toque: el primer «Hablar» desbloquea este
  // reproductor con un instante de silencio y luego se reutiliza para la voz del PC.
  var reproductor = new Audio();
  var desbloqueado = false;
  var SILENCIO = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  function desbloquear() {
    if (desbloqueado) return;
    desbloqueado = true;
    try { reproductor.src = SILENCIO; var p = reproductor.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
  }
  function liberarAudioUrl() {
    if (urlAudioActiva) {
      try { URL.revokeObjectURL(urlAudioActiva); } catch (e) {}
      urlAudioActiva = null;
    }
  }
  function descartarReintento() {
    otraVez.hidden = true;
    otraVez.onclick = null;
  }
  // Cancelar el TTS no garantiza onend. Soltar también la cola y la continuación:
  // una frase truncada no puede dejar sonando=true ni reaparecer en el siguiente turno.
  function vaciarSalida() {
    cola = [];
    alCallar = null;
    sonando = false;
    hablandoDirecto = false;
    try {
      reproductor.onended = null;
      reproductor.onerror = null;
      reproductor.pause();
      reproductor.currentTime = 0;
      reproductor.removeAttribute('src');
      reproductor.load();
    } catch (e) {}
    liberarAudioUrl();
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
  }
  function estaHablando() {
    if (sonando || hablandoDirecto) return true;
    try { return !!(window.speechSynthesis && window.speechSynthesis.speaking); } catch (e) { return false; }
  }
  // Barge-in por voz: con manos libres, el micro sigue abierto mientras hablo
  // (cancelación de eco) y si hablas encima, me callo y te escucho. El detector
  // exige voz sostenida muy por encima del eco residual para no cortarme sola.
  function cerrarContexto(ctx) {
    if (!ctx) return;
    try { var p = ctx.close(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
  }
  function soltarMicro(micro) {
    if (micro) micro.getTracks().forEach(function (t) { t.stop(); });
  }
  // En el navegador setInterval devuelve un número: no guarda el AudioContext.
  var bargeFlujo = null, bargeVigia = null, bargeDetector = null, ctxBarge = null, vigilancia = null;
  function pararBarge() {
    vigilancia = null;
    if (bargeVigia !== null) { clearInterval(bargeVigia); bargeVigia = null; }
    cerrarContexto(ctxBarge); ctxBarge = null;
    soltarMicro(bargeFlujo); bargeFlujo = null;
    bargeDetector = null;
  }
  function vigilarBarge() {
    if (document.visibilityState === 'hidden' || !manos.checked || !barge.checked || vigilancia || !window.asistentaBargeIn) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    // «Hablando» puede llegar dos veces antes de resolver el permiso (voz del móvil).
    var solicitud = {}; vigilancia = solicitud;
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then(function (flujoBarge) {
      if (vigilancia !== solicitud || document.visibilityState === 'hidden' || !estaHablando() || !manos.checked || !barge.checked) {
        if (vigilancia === solicitud) vigilancia = null;
        soltarMicro(flujoBarge);
        return;
      }
      bargeFlujo = flujoBarge;
      bargeDetector = window.asistentaBargeIn.crearDetector();
      bargeDetector.reiniciar(Date.now());
      var ctx = new (window.AudioContext || window.webkitAudioContext)();
      ctxBarge = ctx;
      var fuente = ctx.createMediaStreamSource(flujoBarge);
      var an = ctx.createAnalyser(); an.fftSize = 1024; fuente.connect(an);
      var buf = new Uint8Array(an.fftSize);
      bargeVigia = setInterval(function () {
        if (vigilancia !== solicitud) return;
        an.getByteTimeDomainData(buf);
        var suma = 0;
        for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; suma += v * v; }
        var rms = Math.sqrt(suma / buf.length);
        if (bargeDetector && bargeDetector.alimentar(rms, Date.now())) {
          decir('Te escucho…');
          interrumpir();
        }
      }, 50);
    }).catch(function () {
      if (vigilancia === solicitud) pararBarge(); // queda el toque para interrumpir
    });
  }
  // Manos libres sin que la pantalla se duerma a mitad de conversación.
  var bloqueoPantalla = null;
  function mantenerPantalla() {
    if (document.visibilityState === 'hidden' || !manos.checked || bloqueoPantalla || !navigator.wakeLock) return;
    navigator.wakeLock.request('screen').then(function (b) {
      if (document.visibilityState === 'hidden' || !manos.checked || bloqueoPantalla) return b.release();
      bloqueoPantalla = b;
      b.addEventListener('release', function () { if (bloqueoPantalla === b) bloqueoPantalla = null; });
    }).catch(function () {});
  }
  function soltarPantalla() {
    var bloqueo = bloqueoPantalla; bloqueoPantalla = null;
    if (bloqueo) {
      try { var p = bloqueo.release(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
    }
  }
  manos.addEventListener('change', function () {
    if (manos.checked) mantenerPantalla();
    else {
      if (apertura && apertura.automatica) cancelarApertura();
      if (captura && captura.automatica) cancelarCaptura();
      pararBarge(); // También sin Wake Lock o si el navegador rechazó mantener la pantalla.
      soltarPantalla();
    }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') mantenerPantalla();
    else if (document.visibilityState === 'hidden') {
      if (apertura) cancelarApertura();
      cancelarCaptura();
      pararBarge();
      soltarPantalla();
    }
  });
  // Tap-to-Interrupt (barge-in): corta el audio en curso al instante, libera el blob URL
  // y vuelve a escuchar para que puedas hablar encima sin esperar.
  function interrumpir(soloParar) {
    pararBarge();
    generacion += 1;
    if (convirtiendo) cancelarCaptura();
    descartarReintento();
    if (peticionActiva) {
      try { peticionActiva.abort(); } catch (e) {}
      peticionActiva = null;
    }
    vaciarSalida();
    fijarFase('reposo');
    if (!soloParar) empezar();
  }

  // /stop en Telegram no es un toque para hablar: tampoco en manos libres.
  function detenido(d) {
    if (!d || d.detenido !== true) return false;
    // No tocar una grabación nueva si llega tarde el cierre del dictado anterior.
    if (grabador && grabador.state === 'recording') return true;
    interrumpir(true);
    decir('Turno detenido.');
    linea('ella', 'Turno detenido.');
    return true;
  }
  // La voz del móvil para lo que el PC no pudo decir, o si no llega al PC: nunca callada.
  function vozSistema(t, fin) {
    fin = fin || siguiente;
    if (!window.speechSynthesis || !t) { fin(); return; }
    fijarFase('hablando');
    var gen = generacion;
    var u = new SpeechSynthesisUtterance(t); u.lang = 'es-ES';
    // Tras interrumpir, el onend tardío de la frase cortada no debe seguir la cola.
    u.onend = function () { if (gen === generacion) fin(); };
    u.onerror = u.onend;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  }
  function sonar(audio, fin, falla) {
    try {
      liberarAudioUrl();
      var bin = atob(audio.data); var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var url = URL.createObjectURL(new Blob([bytes], { type: audio.mime || 'audio/mpeg' }));
      urlAudioActiva = url;
      reproductor.src = url;
      // Un play() rechazado tarde tampoco debe revocar la URL del nuevo turno.
      function cerrar(fn) { if (urlAudioActiva === url) { liberarAudioUrl(); fn(); } }
      reproductor.onended = function () { cerrar(fin); };
      reproductor.onerror = function () { cerrar(falla); };
      var p = reproductor.play(); if (p && p.catch) p.catch(function () { cerrar(falla); });
    } catch (e) { liberarAudioUrl(); falla(); }
  }
  // Cola de frases del flujo: suenan en orden según llegan, mientras el PC sigue pensando;
  // cada una con la voz del PC si llegó con audio, si no con la del móvil.
  var cola = [], sonando = false, alCallar = null;
  function encolar(texto, audio) {
    if (!leer.checked || !texto) return;
    cola.push({ t: texto, a: audio });
    if (!sonando) tocar();
  }
  function tocar() {
    var f = cola.shift();
    if (!f) {
      sonando = false;
      fijarFase(peticionActiva ? 'pensando' : 'reposo');
      if (alCallar) { var fn = alCallar; alCallar = null; fn(); }
      return;
    }
    sonando = true;
    fijarFase('hablando');
    decir('Hablando… (toca para interrumpir)');
    var hecho = false;
    var gen = generacion;
    function fin() { if (!hecho && gen === generacion) { hecho = true; tocar(); } }
    function falla() { if (!hecho && gen === generacion) { hecho = true; vozSistema(f.t, tocar); } }
    if (f.a && f.a.data) sonar(f.a, fin, falla); else vozSistema(f.t, fin);
  }
  /** Cuando acabe lo que suena (o ya, si no suena nada). */
  function cuandoCalle(fn) { if (sonando || cola.length) alCallar = fn; else fn(); }
  // resto: promesa con el audio del resto de la respuesta (o null), pedida en cuanto llega
  // la primera frase para que suene seguido. (Respuesta JSON: PC sin flujo.)
  function hablar(t, audio, resto) {
    if (!leer.checked) { siguiente(); return; }
    hablandoDirecto = true;
    var gen = generacion;
    if (resto) resto.then(function (r) { if (gen === generacion && hablandoDirecto) detenido(r); });
    fijarFase('hablando');
    decir('Hablando… (toca para interrumpir)');
    if (!audio || !audio.data) {
      vozSistema(t, function () { hablandoDirecto = false; fijarFase('reposo'); siguiente(); });
      return;
    }
    var hecho = false;
    function fin() { if (!hecho && gen === generacion) { hecho = true; hablandoDirecto = false; fijarFase('reposo'); siguiente(); } }
    function falla() { if (!hecho && gen === generacion) { hecho = true; vozSistema(t, function () { hablandoDirecto = false; fijarFase('reposo'); siguiente(); }); } }
    sonar(audio, function () {
      if (!resto) { fin(); return; }
      resto.then(function (r) { if (r && r.data && hablandoDirecto && gen === generacion) sonar(r, fin, fin); else fin(); }, fin);
    }, falla);
  }
  function pedirResto(id, corte) {
    if (!id) return null;
    return fetch('/api/voz/resto?id=' + encodeURIComponent(id), { headers: cabeceras(), credentials: 'same-origin', signal: corte ? corte.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }
  // La respuesta que el PC sigue pensando tras su tope: se pide y se dice al llegar.
  function esperarPendiente(id) {
    if (!sonando) fijarFase('pensando');
    cuandoCalle(function () { decir('Sigo pensando…'); });
    var gen = generacion;
    var corte = typeof AbortController === 'function' ? new AbortController() : null;
    peticionActiva = corte;
    pedirResto(id, corte).then(function (d) {
      if (gen !== generacion) return; // interrumpido mientras esperaba
      if (peticionActiva === corte) peticionActiva = null;
      if (detenido(d)) return;
      fijarFase('reposo');
      if (!d || typeof d.text !== 'string' || !d.text.trim()) {
        // El GET es de un solo uso. Perder la respuesta no implica que la orden
        // no se ejecutase: no repetirla ni hablar por encima de la frase anterior.
        var aviso = 'No recibí el resultado. Comprueba qué pasó antes de repetir la orden.';
        linea('ella', aviso);
        cuandoCalle(function () {
          encolar(aviso, null); // respetar «Leer» incluso si cambió durante la frase
          cuandoCalle(function () { decir(aviso); });
        });
        return;
      }
      linea('ella', d.text);
      // Una cadena vacía indica que ya sonó todo. Si falta el campo es una respuesta anterior.
      encolar(typeof d.decir === 'string' ? d.decir : d.text, d.audio);
      cuandoCalle(siguiente);
    });
  }
  // Tiempos de cada etapa, en una línea, solo con «Ver tiempos».
  // Manos libres y leer en voz alta se recuerdan entre visitas (como los tiempos).
  try {
    manos.checked = localStorage.getItem('asistenta.voz.manos') === '1';
    leer.checked = localStorage.getItem('asistenta.voz.leer') !== '0';
  } catch (e) {}
  manos.addEventListener('change', function () {
    try { localStorage.setItem('asistenta.voz.manos', manos.checked ? '1' : '0'); } catch (e) {}
  });
  // Dictado Hex/teclado: texto transcrito en el teléfono -> /api/chat -> respuesta
  // pintada y leída si «Leer respuestas» está activo. No controla la pantalla.
  var dictado = document.getElementById('dictado');
  var dictadoTexto = document.getElementById('dictado-texto');
  var dictadoEnviar = document.getElementById('dictado-enviar');
  if (dictado && dictadoTexto && dictadoEnviar) {
    dictado.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (dictadoEnviar.disabled) return;
      var texto = (dictadoTexto.value || '').trim();
      if (!texto) { dictadoTexto.focus(); return; }
      if (sinSesion()) { decir('Abre esto desde Telegram con /voz, o abre antes el panel en este navegador.'); return; }
      descartarReintento();
      dictadoTexto.value = '';
      dictadoEnviar.disabled = true;
      linea('yo', texto);
      fijarFase('pensando'); decir('Pensando…');
      var gen = generacion;
      fetch('/api/chat', { method: 'POST',
        headers: cabeceras({ 'Content-Type': 'application/json' }),
        credentials: 'same-origin',
        body: JSON.stringify({ text: texto })
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (d) {
          if (!r.ok) throw new Error('chat');
          return d;
        });
      }).then(function (d) {
        dictadoEnviar.disabled = false;
        if (gen !== generacion) return;
        if (detenido(d)) return;
        var respuesta = d && typeof d.text === 'string' && d.text.trim() ? d.text : '(Sin respuesta de texto.)';
        linea('ella', respuesta);
        fijarFase('reposo'); decir('Habla o dicta desde el teclado.');
        encolar(respuesta, null);
      }).catch(function () {
        dictadoEnviar.disabled = false;
        if (gen !== generacion) return;
        fijarFase('reposo'); decir(sinRed());
      });
    });
  }

  leer.addEventListener('change', function () {
    try { localStorage.setItem('asistenta.voz.leer', leer.checked ? '1' : '0'); } catch (e) {}
  });
  var verTiempos = document.getElementById('vertiempos');
  try { verTiempos.checked = localStorage.getItem('asistenta.voz.tiempos') === '1'; } catch (e) {}
  function mostrarTiempos() {
    tiempos.hidden = !verTiempos.checked;
    try { localStorage.setItem('asistenta.voz.tiempos', verTiempos.checked ? '1' : '0'); } catch (e) {}
  }
  verTiempos.addEventListener('change', mostrarTiempos);
  mostrarTiempos();
  function pintarTiempos(tm) {
    if (!tm) return;
    var texto = tm.transcripcionMs === null ? 'sin transcripción' : 'transcripción ' + seg(tm.transcripcionMs);
    var audio = tm.primerAudioPcMs === null ? 'sin audio en el envío inicial' : seg(tm.primerAudioPcMs);
    tiempos.textContent = 'PC desde la recepción: ' + texto + ' · 1.ª frase ' + seg(tm.primeraVozMs) +
      ' · 1.er audio listo: ' + audio + ' · total ' + seg(tm.totalMs) +
      '. Etapas: recibir ' + seg(tm.recibirMs) + ' · oír ' + seg(tm.oirMs) +
      ' · pensar ' + seg(tm.pensarMs) + ' · síntesis ' + seg(tm.vozMs);
  }
  function seg(ms) {
    if (!Number.isFinite(ms) || ms < 0) return 'sin medir';
    return (Math.round(ms) / 1000).toString().replace('.', ',') + ' s';
  }
  function siguiente() {
    fijarFase('reposo');
    if (manos.checked) empezar(true); else decir('Pulsa el botón y habla.');
  }

  function pararNivel() {
    if (vigia !== null) { clearInterval(vigia); vigia = null; }
    cerrarContexto(ctxNivel); ctxNivel = null;
  }
  function vigilarNivelYSilencio(autoParar) {
    try {
      var ctx = new (window.AudioContext || window.webkitAudioContext)();
      ctxNivel = ctx;
      var fuente = ctx.createMediaStreamSource(flujo);
      var an = ctx.createAnalyser(); an.fftSize = 1024; fuente.connect(an);
      var buf = new Uint8Array(an.fftSize), habla = false, callado = 0, t0 = Date.now();
      vigia = setInterval(function () {
        if (ctxNivel !== ctx) return;
        an.getByteTimeDomainData(buf);
        var s = 0; for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; s += v * v; }
        var rms = Math.sqrt(s / buf.length);
        fijarNivel(rms);
        if (autoParar) {
          if (rms > 0.04) { habla = true; callado = 0; } else if (habla) { callado += 100; }
          if (habla && callado >= 1400) parar();
          else if (Date.now() - t0 >= 60000) parar(!habla);
        }
      }, 100);
    } catch (e) { pararNivel(); } // si no hay medidor, aún se puede enviar a mano
  }

  function liberarEntrada() {
    pararNivel();
    soltarMicro(flujo); flujo = null;
    fijarNivel(0);
  }
  function cerrarConversion(nota) {
    var ctx = nota.contexto; nota.contexto = null;
    cerrarContexto(ctx);
  }
  function cancelarCaptura(mensaje) {
    if (!captura) return;
    var nota = captura, actual = grabador;
    // stop() y la conversión pueden avisar tarde. Invalidar la nota antes.
    captura = null; grabador = null; trozos = []; convirtiendo = false;
    cerrarConversion(nota);
    try { if (actual && actual.state !== 'inactive') actual.stop(); } catch (e) {}
    liberarEntrada();
    fijarFase('reposo');
    decir(mensaje || 'Grabación cancelada.');
  }
  function falloGrabador() {
    cancelarCaptura('No se ha podido grabar. Prueba otra vez.');
  }
  function cancelarApertura() {
    apertura = null; fijarFase('reposo'); decir('Grabación cancelada.');
  }
  function empezar(automatica) {
    if (sinSesion() || apertura || captura || document.visibilityState === 'hidden') return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { decir('Este navegador no deja grabar. Prueba en Chrome o Safari.'); return; }
    var solicitud = { automatica: !!automatica || manos.checked, contexto: null, envioSolicitado: false }; apertura = solicitud;
    fijarFase('pensando'); boton.textContent = '✕ Cancelar'; decir('Abriendo el micrófono…');
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then(function (s) {
      if (apertura !== solicitud) { soltarMicro(s); return; }
      if (document.visibilityState === 'hidden') { soltarMicro(s); cancelarApertura(); return; }
      apertura = null; captura = solicitud;
      flujo = s; trozos = [];
      try {
        var actual = new MediaRecorder(s);
        grabador = actual;
        actual.ondataavailable = function (e) { if (grabador === actual && e.data && e.data.size) trozos.push(e.data); };
        actual.onstop = function () {
          if (grabador !== actual) return;
          if (solicitud.envioSolicitado) enviar();
          else cancelarCaptura('El micrófono se desconectó. No he enviado la grabación.');
        };
        actual.onerror = function () { if (grabador === actual) falloGrabador(); };
        actual.start();
      } catch (e) { falloGrabador(); return; }
      fijarFase('grabando');
      decir(solicitud.automatica ? 'Escuchando… (corto solo al callarte)' : 'Escuchando… pulsa para enviar.');
      vigilarNivelYSilencio(solicitud.automatica);
    }, function () {
      if (apertura !== solicitud) return;
      apertura = null; fijarFase('reposo');
      decir('Sin permiso para el micrófono. Actívalo para Telegram o el navegador en los ajustes del móvil.');
    });
  }

  ${VOZ_WAV_JS}
  ${VOZ_LLAMADA_JS}
  var enlaceLlamada = new URLSearchParams(location.search).get('llamar') === '1';
  var usarLlamada = ${vozLive} && enlaceLlamada;
  var modoVozChip = document.getElementById('modo-voz-chip');
  if (modoVozChip) modoVozChip.textContent = usarLlamada ? 'VOZ · EN VIVO' : 'VOZ · PC';

  function parar(sinVoz, aMano) {
    if (sinVoz) { cancelarCaptura('No he detectado voz. Pulsa para hablar.'); return; }
    if (aMano && captura) captura.automatica = false; // El toque «Enviar» es explícito.
    try {
      if (grabador && grabador.state !== 'inactive') {
        if (flujo && flujo.getTracks().every(function (t) { return t.readyState === 'ended'; })) {
          cancelarCaptura('El micrófono se desconectó. No he enviado la grabación.');
          return;
        }
        if (captura) captura.envioSolicitado = true;
        grabador.stop();
      }
    }
    catch (e) { falloGrabador(); return; }
    liberarEntrada();
    fijarFase('reposo');
  }

  function enviar() {
    if (document.visibilityState === 'hidden') { cancelarCaptura(); return; }
    var nota = captura;
    liberarEntrada(); // onstop también puede llegar al terminar la pista por sí sola
    var tipo = (grabador && grabador.mimeType) || 'audio/webm';
    var audio = new Blob(trozos, { type: tipo });
    grabador = null; trozos = [];
    if (!audio.size) { cancelarCaptura('No ha llegado audio.'); return; }
    fijarFase('pensando'); decir('Pensando…');
    // El móvil decodifica su propio mp4/webm y manda WAV: el PC no necesita ffmpeg.
    var gen = generacion;
    convirtiendo = true;
    function mandarSiVigente(datos, mime) {
      if (captura !== nota || gen !== generacion) return;
      if (document.visibilityState === 'hidden') { cancelarCaptura(); return; }
      captura = null;
      mandar(datos, mime);
    }
    aWav(audio, nota).then(function (wav) {
      mandarSiVigente(wav, 'audio/wav');
    }, function () {
      mandarSiVigente(audio, tipo.split(';')[0]);
    });
  }

  function aWav(blob, nota) {
    var C = window.AudioContext || window.webkitAudioContext;
    if (!C || !blob.arrayBuffer) return Promise.reject(new Error('sin WebAudio'));
    return blob.arrayBuffer().then(function (buf) {
      if (captura !== nota || document.visibilityState === 'hidden') throw new Error('grabación cancelada');
      var ctx = new C(); nota.contexto = ctx;
      return new Promise(function (ok, ko) { ctx.decodeAudioData(buf, ok, ko); }).then(function (ab) {
        var canales = [];
        for (var i = 0; i < ab.numberOfChannels; i++) canales.push(ab.getChannelData(i));
        return new Blob([wavMono16k(canales, ab.sampleRate)], { type: 'audio/wav' });
      }).finally(function () { cerrarConversion(nota); });
    });
  }

  /** Lee la respuesta en flujo: una línea JSON por evento. */
  function leerFlujo(r, alEvento) {
    var lector = r.body.getReader(), dec = new TextDecoder(), buf = '';
    function trozo(l) { if (l.trim()) { try { alEvento(JSON.parse(l)); } catch (e) {} } }
    function paso() {
      return lector.read().then(function (x) {
        if (x.done) { trozo(buf); return; }
        buf += dec.decode(x.value, { stream: true });
        var i;
        while ((i = buf.indexOf('\\n')) >= 0) { var l = buf.slice(0, i); buf = buf.slice(i + 1); trozo(l); }
        return paso();
      });
    }
    return paso();
  }

  function mandar(audio, mime) {
    convirtiendo = false;
    tiempos.textContent = '';
    generacion += 1;
    var gen = generacion;
    descartarReintento();
    var corte = typeof AbortController === 'function' ? new AbortController() : null;
    peticionActiva = corte;
    var reloj = null, acabado = false, porTiempo = false, entendido = false;
    // La actividad real renueva el plazo de inactividad, no el límite total de la llamada.
    var limiteLlamada = usarLlamada ? performance.now() + 2 * TOPE_VOZ_MS : Infinity;
    var SIN_CONFIRMAR = 'No he podido confirmar el resultado. Comprueba qué pasó antes de repetir la orden.';
    // El tope cuenta desde la última noticia del PC: mientras va diciendo frases, no corta.
    function vigilar() {
      if (!corte) return;
      if (reloj) clearTimeout(reloj);
      var espera = usarLlamada ? Math.min(TOPE_VOZ_MS, limiteLlamada - performance.now()) : TOPE_VOZ_MS;
      reloj = setTimeout(function () { porTiempo = true; corte.abort(); }, Math.max(0, espera));
    }
    vigilar();
    function cortarIntento() {
      generacion += 1; // invalidar callbacks antes de pausar/cancelar
      vaciarSalida();
      fijarFase('reposo');
    }
    function reintentable() {
      var intento = generacion;
      otraVez.hidden = false;
      otraVez.onclick = function () {
        if (otraVez.hidden || intento !== generacion) return;
        cortarIntento();
        decir('Reintentando…'); fijarFase('pensando'); mandar(audio, mime);
      };
    }
    function finConFallo(fin) {
      // Un fallo de reconocimiento anterior al agente sí permite reenviar la nota.
      // «pensar» no basta: puede haber habido una herramienta antes del error.
      var seguro = fin.fallo === 'oir' && !fin.oido && !entendido;
      if (seguro) reintentable();
      cuandoCalle(function () {
        fijarFase('reposo');
        decir(seguro ? 'Pulsa el botón y habla.' : SIN_CONFIRMAR);
      });
    }
    // Nunca callada: el motivo se ve y se oye (con la voz del móvil: el PC no ha contestado).
    function fallo(texto, hablado, noEnviado) {
      acabado = true;
      if (reloj) clearTimeout(reloj);
      if (peticionActiva === corte) peticionActiva = null;
      cortarIntento();
      decir(texto);
      linea('ella', texto);
      if (noEnviado) reintentable();
      if (leer.checked) vozSistema(hablado || texto, function () { fijarFase('reposo'); });
    }
    function sinConfirmacion(causa) {
      fallo(causa ? causa + ' ' + SIN_CONFIRMAR : SIN_CONFIRMAR, SIN_CONFIRMAR);
    }
    function alEvento(e) {
      if (gen !== generacion || acabado) return;
      vigilar();
      if (e.tipo === 'estado') {
        if (e.estado === 'pensando') {
          entendido = true;
          if (!sonando) decir('Pensando…');
        } else if (e.estado === 'oyendo') decir('Oyendo lo que has dicho…');
      } else if (e.tipo === 'oido') {
        entendido = true;
        linea('yo', e.oido);
      } else if (e.tipo === 'frase') encolar(e.texto, e.audio);
      else if (e.tipo === 'fin') {
        acabado = true;
        if (reloj) clearTimeout(reloj);
        if (peticionActiva === corte) peticionActiva = null;
        if (detenido(e)) return;
        if (!sonando) fijarFase('reposo');
        linea('ella', e.text || '');
        pintarTiempos(e.tiempos);
        if (e.pendiente) { esperarPendiente(e.pendiente); return; }
        if (e.fallo) { finConFallo(e); return; }
        cuandoCalle(siguiente);
      }
    }
    if (navigator.onLine === false) { fallo(SIN_CONEXION, 'Sin conexión en el móvil.', true); return; }
    if (usarLlamada && corte) {
      enviarLlamadaV1(audio, mime, cabeceras(), corte.signal, alEvento)
        .catch(function (e) {
          if (gen !== generacion || acabado || (corte.signal.aborted && !porTiempo)) return;
          sinConfirmacion(porTiempo ? 'Se agotó el tiempo de la llamada.' : e.message);
        });
      return;
    }
    fetch('/api/voz', { method: 'POST', headers: cabeceras({ 'Content-Type': mime, Accept: 'application/x-ndjson' }), credentials: 'same-origin', body: audio, signal: corte ? corte.signal : undefined })
      .then(function (r) {
        var tipo = r.headers.get('content-type') || '';
        if (r.ok && tipo.indexOf('ndjson') >= 0 && r.body && r.body.getReader && window.TextDecoder) {
          return leerFlujo(r, alEvento).then(function () {
            if (gen === generacion && !acabado) sinConfirmacion('Se ha cortado la respuesta.');
          });
        }
        return r.json().then(function (d) { return { ok: r.ok, d: d }; }).then(function (x) {
          if (gen !== generacion || acabado) return;
          if (reloj) clearTimeout(reloj);
          if (peticionActiva === corte) peticionActiva = null;
          if (!x.ok) { sinConfirmacion(x.d && x.d.error); return; }
          if (!x.d || (typeof x.d.text !== 'string' && !x.d.pendiente && x.d.detenido !== true)) {
            sinConfirmacion('La respuesta del PC no ha llegado completa.');
            return;
          }
          acabado = true;
          if (detenido(x.d)) return;
          fijarFase('reposo');
          if (x.d.oido) linea('yo', x.d.oido);
          linea('ella', x.d.text || '');
          pintarTiempos(x.d.tiempos);
          if (x.d.pendiente) { esperarPendiente(x.d.pendiente); return; }
          if (x.d.fallo) { encolar(x.d.text, x.d.audio); finConFallo(x.d); return; }
          hablar(x.d.text || '', x.d.audio, pedirResto(x.d.audioResto));
        });
      })
      .catch(function () {
        if (reloj) clearTimeout(reloj);
        if (peticionActiva === corte) peticionActiva = null;
        if (gen !== generacion || acabado) return;
        // Si fue interrumpido por el usuario, ya estamos escuchando de nuevo.
        if (corte && corte.signal.aborted && !porTiempo) return;
        if (porTiempo) sinConfirmacion('La respuesta se ha demorado más de ' + Math.round(TOPE_VOZ_MS / 1000) + ' s.');
        else if (navigator.onLine === false) sinConfirmacion('Se perdió la conexión durante el turno.');
        else sinConfirmacion('No ha llegado la respuesta del PC.');
      });
  }

  // Con la página abierta, el PC mantiene whisper y la voz cargados (recargar el
  // whisper grande tardaba hasta 2 min: la primera nota se quedaba sin respuesta).
  setInterval(function () {
    if (sinSesion() || document.visibilityState === 'hidden') return;
    fetch('/api/voz/calentar', { headers: cabeceras(), credentials: 'same-origin' }).catch(function () {});
  }, 120000);

  // Puerta de llamada (?llamar=1: atajo PWA, push, Mini App, protocolo
  // web+asistenta://) y compartir hacia /voz (share_target: titulo/texto/
  // enlace). El micrófono nunca se abre solo —los navegadores exigen un
  // toque—: se enfoca el botón y se dice. Lo compartido se deja escrito en
  // el cuadro (value, nunca HTML) para enviarlo o decirlo por voz.
  (function () {
    var q = new URLSearchParams(location.search || '');
    var compartido = [q.get('titulo'), q.get('texto'), q.get('enlace')]
      .filter(function (t) { return t && t.trim(); })
      .join('\\n')
      .slice(0, 2000);
    if (compartido && dictadoTexto && !dictadoTexto.value) {
      dictadoTexto.value = compartido;
      decir('Te han compartido esto: envíalo con el botón o pulsa Hablar y dímelo por voz.');
    } else if (q.get('llamar') === '1') {
      decir(usarLlamada
        ? 'Toca Hablar para empezar la llamada: el micrófono no se abre solo. Mantén esta pantalla abierta.'
        : 'La llamada no está disponible. Puedes usar la voz por turnos con Hablar.');
    }
    if (q.get('llamar') === '1' && boton.focus) boton.focus();
  })();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    });
  }

  boton.addEventListener('click', function () {
    descartarReintento();
    desbloquear();
    if (apertura) { cancelarApertura(); return; }
    if (grabador && grabador.state === 'recording') parar(false, true);
    else if (estaHablando() || peticionActiva || convirtiendo) interrumpir();
    else empezar();
  });

  var limpiarChat = document.getElementById('limpiar-chat');
  if (limpiarChat) {
    limpiarChat.addEventListener('click', function () {
      chat.replaceChildren();
      estado.textContent = 'Conversación limpiada. Pulsa el botón o Espacio para hablar.';
    });
  }

  function esEntradaTexto(el) {
    if (!el) return false;
    var tag = (el.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  }
  document.addEventListener('keydown', function (ev) {
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if ((ev.code === 'Space' || ev.key === ' ') && !ev.repeat) {
      if (esEntradaTexto(ev.target) || esEntradaTexto(document.activeElement)) return;
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      ev.preventDefault();
      if (!boton.disabled) boton.click();
      return;
    }
    // Escape también para desde una casilla, sin tomar el control del dictado.
    if (ev.key === 'Escape' && !ev.defaultPrevented && !ev.isComposing) {
      var capturaTexto = function (el) { return esEntradaTexto(el) && el.type !== 'checkbox'; };
      if (capturaTexto(ev.target) || capturaTexto(document.activeElement)) return;
      if (apertura) {
        ev.preventDefault();
        cancelarApertura();
      } else if (captura) {
        ev.preventDefault();
        cancelarCaptura('Grabación cancelada.');
        if (estaHablando() || peticionActiva) interrumpir(true);
      } else if (estaHablando() || peticionActiva || convirtiendo) {
        ev.preventDefault();
        interrumpir(true);
        decir('Turno cancelado.');
      }
    }
  });
})();
</script>
</body>
</html>`;
}
