import { type AvatarConfig, avatarConfig, escapeHtml, renderAvatarScript } from './avatar.js';
import { renderBargeInScript } from './barge-in.js';
import { renderEntornoLlamadaScript } from './entorno-llamada.js';
import { renderMiniAppReadyScript } from './miniapp.js';
import { VOZ_ENCARGO_JS } from './voz-encargo.js';
import { renderVozLiveClientScript } from './voz-live-client.js';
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
export function renderVozPage(cfg: AvatarConfig = avatarConfig()): string {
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
    --bg: #0b1118;
    --surface: #131d28;
    --surface-2: #1a2a3a;
    --border: #223447;
    --text: #e8eef3;
    --muted: #93a7b9;
    --accent: #38bdf8;
    --rec: #ef4444;
    --speak: #34d399;
    --think: #f59e0b;
    --nivel: 0;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 17px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: radial-gradient(900px 460px at 50% 100%, #10253a 0%, var(--bg) 65%);
    color: var(--text);
    display: flex;
    flex-direction: column;
    min-height: 100vh;
    min-height: 100dvh;
  }
  .cabecera-voz {
    display: flex; align-items: center; gap: 10px;
    padding: calc(10px + env(safe-area-inset-top, 0px)) 16px 6px;
    font-weight: 700;
  }
  .cabecera-voz img { border-radius: 10px; }
  .cabecera-voz a { margin-left: auto; color: var(--accent); text-decoration: none; font-weight: 400; }
  .avatar-voz {
    width: 40px; height: 40px; border-radius: 13px; flex: none;
    display: grid; place-items: center;
    font-size: 20px; font-weight: 700;
    color: var(--avatar-color, var(--accent));
    border: 1px solid var(--avatar-color, var(--border));
    background: var(--surface);
  }
  .cabecera-voz .nombre { font-weight: 700; }
  .cabecera-voz a { margin-left: auto; color: var(--accent); font-size: 15px; }
  .continuidad-voz { margin: 0 16px; }
  .continuidad-voz button {
    min-height: 44px; padding: 6px 12px; border-radius: 10px; border: 1px solid var(--border);
    font: inherit; font-size: 15px; background: var(--surface); color: var(--accent);
    cursor: pointer;
  }
  .continuidad-voz button:disabled { opacity: .65; cursor: progress; }
  #estado-ultimo-encargo { color: var(--muted); font-size: 15px; overflow-wrap: anywhere; max-width: 62ch; }
  #estado-ultimo-encargo:not(:empty) { margin-top: 6px; }
  main { flex: 1; padding: 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
  .yo, .ella { margin: 0; padding: 10px 14px; border-radius: 14px; max-width: 88%; white-space: pre-wrap; word-break: break-word; }
  .yo { background: #1c3a54; border: 1px solid #2a5579; margin-left: auto; }
  .ella { background: var(--surface); border: 1px solid var(--border); }
  footer {
    padding: 16px 16px calc(16px + env(safe-area-inset-bottom, 0px));
    display: grid;
    gap: 10px;
    justify-items: center;
    border-top: 1px solid var(--border);
    background: rgba(11, 17, 24, 0.85);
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
    width: 156px;
    height: 156px;
    display: grid;
    place-items: center;
  }
  .orbe-halo {
    position: absolute;
    inset: 10px;
    border-radius: 50%;
    pointer-events: none;
    background: radial-gradient(circle, rgba(56, 189, 248, 0.34) 0%, transparent 70%);
    transform: scale(calc(1 + var(--nivel, 0) * 0.42));
    opacity: 0.45;
    transition: transform 90ms linear, opacity 180ms ease, background 200ms ease;
  }
  .orbe-caja[data-fase="grabando"] .orbe-halo {
    background: radial-gradient(circle, rgba(239, 68, 68, 0.48) 0%, transparent 72%);
    opacity: 0.95;
  }
  .orbe-caja[data-fase="pensando"] .orbe-halo {
    background: radial-gradient(circle, rgba(245, 158, 11, 0.42) 0%, transparent 72%);
    animation: pulso-pensar 1.3s ease-in-out infinite;
  }
  .orbe-caja[data-fase="hablando"] .orbe-halo {
    background: radial-gradient(circle, rgba(52, 211, 153, 0.45) 0%, transparent 72%);
    animation: pulso-hablar 1.1s ease-in-out infinite;
  }
  #boton {
    position: relative;
    z-index: 1;
    width: 132px;
    height: 132px;
    border-radius: 50%;
    border: 2px solid rgba(255, 255, 255, 0.14);
    font: inherit;
    font-weight: 600;
    background: radial-gradient(circle at 35% 30%, #3b9ad9, #1f5f94);
    color: #fff;
    cursor: pointer;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
    transition: transform 120ms ease, background 180ms ease, box-shadow 180ms ease;
  }
  #boton:active { transform: scale(0.96); }
  #boton.grabando {
    background: radial-gradient(circle at 35% 30%, #ef4444, #b91c1c);
    box-shadow: 0 0 0 6px rgba(239, 68, 68, 0.22), 0 10px 28px rgba(0, 0, 0, 0.5);
  }
  #boton.pensando {
    background: radial-gradient(circle at 35% 30%, #f59e0b, #b45309);
  }
  #boton.hablando {
    background: radial-gradient(circle at 35% 30%, #34d399, #059669);
    box-shadow: 0 0 0 6px rgba(52, 211, 153, 0.22), 0 10px 28px rgba(0, 0, 0, 0.5);
  }
  #boton:disabled { opacity: .55; cursor: progress; }
  #reintentar {
    padding: 8px 16px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 15px;
    cursor: pointer;
  }
  #estado { min-height: 1.4em; font-size: 15px; color: var(--muted); text-align: center; }
  .opciones { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 16px; }
  /* Dictado con teclado (Hex): texto ya transcrito en el iPhone, gratis y en
     local; entra por /api/chat. Hex solo dicta: no toca la pantalla. */
  .dictado { display: flex; gap: 8px; width: 100%; max-width: 560px; }
  .dictado textarea { flex: 1; min-height: 48px; max-height: 120px; resize: vertical;
    border-radius: 12px; border: 1px solid var(--border); background: var(--surface);
    color: var(--text); font: inherit; padding: 10px 12px; }
  .dictado button { padding: 10px 16px; border-radius: 12px; border: 1px solid var(--border);
    background: var(--surface-2); color: var(--text); font: inherit; cursor: pointer; }
  .dictado button:disabled { opacity: .55; cursor: progress; }
  label { font-size: 15px; display: inline-flex; align-items: center; gap: 6px; }
  #tiempos { min-height: 1em; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .voz-live-hud {
    width: 100%;
    max-width: 560px;
    display: grid;
    gap: 8px;
    justify-items: center;
  }
  .voz-live-fila {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }
  .voz-live-btn {
    min-height: 44px;
    padding: 8px 14px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 15px;
    cursor: pointer;
  }
  .voz-live-btn.voz-live-principal {
    border-color: rgba(56, 189, 248, 0.45);
    color: var(--accent);
    font-weight: 600;
  }
  .voz-live-btn.voz-live-colgar {
    border-color: rgba(239, 68, 68, 0.5);
    color: #fca5a5;
  }
  .voz-live-estado {
    font-size: 14px;
    color: var(--accent);
    text-align: center;
  }
  .voz-live-parcial {
    width: 100%;
    padding: 8px 12px;
    border-radius: 10px;
    border: 1px dashed var(--border);
    background: var(--surface);
    color: var(--muted);
    font-size: 14px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .voz-live-aprobacion {
    width: 100%;
    padding: 10px 12px;
    border-radius: 12px;
    border: 1px solid var(--think);
    background: rgba(245, 158, 11, 0.1);
    display: grid;
    gap: 8px;
  }
  .voz-live-aprobacion-texto { margin: 0; font-size: 14px; color: var(--text); }
  .voz-live-aprobacion-acciones { display: flex; flex-wrap: wrap; gap: 6px; }
  .voz-live-aprobacion-acciones button {
    min-height: 38px;
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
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
    .orbe-halo, #boton, .estado-punto { animation: none !important; transition: none !important; }
  }
</style>
</head>
<body>
<header class="cabecera-voz">
  <span class="avatar-voz" data-avatar aria-hidden="true">${escapeHtml(cfg.inicial)}</span>
  <span class="nombre" data-avatar-nombre>${nombre}</span>
  <a href="/">Panel</a>
  <a href="/#tarjeta-chat" style="margin-left:0">Chat</a>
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
    <button id="boton" type="button">🎙️ Hablar</button>
  </div>
  <button id="reintentar" type="button" hidden>Reintentar</button>
  <section id="voz-live-hud" class="voz-live-hud" aria-label="Llamada en vivo">
    <div class="voz-live-fila">
      <button id="voz-live-llamar" type="button" class="voz-live-btn voz-live-principal">📞 Llamar en vivo</button>
      <button id="voz-live-enviar" type="button" class="voz-live-btn" hidden>⏹ Enviar turno</button>
      <button id="voz-live-interrumpir" type="button" class="voz-live-btn" hidden>✋ Interrumpir</button>
      <button id="voz-live-silenciar" type="button" class="voz-live-btn" aria-pressed="false" hidden>🔇 Silenciar</button>
      <button id="voz-live-colgar" type="button" class="voz-live-btn voz-live-colgar" hidden>📵 Colgar</button>
    </div>
    <div id="voz-live-estado" class="voz-live-estado" role="status" aria-live="polite" hidden></div>
    <div id="voz-live-parcial" class="voz-live-parcial" aria-live="polite" hidden></div>
    <div id="voz-live-aprobacion" class="voz-live-aprobacion" role="region" aria-label="Aprobación en llamada" hidden>
      <p id="voz-live-aprobacion-texto" class="voz-live-aprobacion-texto"></p>
      <div class="voz-live-aprobacion-acciones">
        <button id="voz-live-aprobar-once" type="button" data-decision="once">Permitir una vez</button>
        <button id="voz-live-aprobar-session" type="button" data-decision="session">Esta sesión</button>
        <button id="voz-live-aprobar-always" type="button" data-decision="always">Siempre</button>
        <button id="voz-live-aprobar-deny" type="button" data-decision="deny">Denegar</button>
      </div>
    </div>
  </section>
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
  var CLAVE = 'asistenta.webui.token';
  // «Llamar a Asistenta» (bandeja de Windows) abre /voz#paToken=… igual que
  // «Abrir panel» abre el panel: el fragmento no viaja al servidor, el token
  // se guarda una vez y desaparece de la barra de direcciones. El ?token=
  // antiguo sigue valiendo y un ancla ajena (Telegram) se conserva. Sin esto,
  // la primera llamada en un navegador nuevo pedía abrir antes el panel.
  var parametros = new URLSearchParams(location.search);
  var ancla = location.hash || '';
  var desdeLanzador = ancla.indexOf('#paToken=') === 0;
  var tokenDeLanzador = desdeLanzador ? new URLSearchParams(ancla.slice(1)).get('paToken') : '';
  var token = (tokenDeLanzador || parametros.get('token') || '').trim();
  if (desdeLanzador || parametros.has('token')) {
    if (token) { try { localStorage.setItem(CLAVE, token); } catch (e) {} }
    parametros.delete('token');
    var resto = parametros.toString();
    try {
      history.replaceState(null, '', location.pathname + (resto ? '?' + resto : '') + (desdeLanzador ? '' : ancla));
    } catch (e) {}
  }
  if (!token) { try { token = (localStorage.getItem(CLAVE) || '').trim(); } catch (e) {} }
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
    var p = document.createElement('p'); p.className = clase; p.textContent = t;
    chat.appendChild(p); chat.scrollTop = chat.scrollHeight;
  }

  var datos = new URLSearchParams((location.hash || '').slice(1)).get('tgWebAppData');
  if (datos) {
    // Como en el panel: la firma de Telegram renueva también un token guardado
    // viejo (PA_WEB_TOKEN cambiado); si el canje falla pero había token, se
    // sigue con él en vez de asustar con un rechazo.
    var habiaToken = !!token;
    fetch('/api/miniapp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ initData: datos }) })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && d.token) { token = d.token; try { localStorage.setItem(CLAVE, token); } catch (e) {} decir('Listo. Pulsa el botón y habla.'); }
        else if (!habiaToken) decir('Telegram no ha confirmado que seas tú. Ábrelo desde tu chat con el bot (/voz).');
      })
      .catch(function () { if (!habiaToken) decir(sinRed()); });
  } else if (!token) {
    decir('Abre esto desde Telegram con /voz, o abre antes el panel con tu token en este navegador.');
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
    return fetch('/api/voz/resto?id=' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + token }, signal: corte ? corte.signal : undefined })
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
      if (!token) { decir('Abre esto desde Telegram con /voz, o abre antes el panel con tu token en este navegador.'); return; }
      descartarReintento();
      dictadoTexto.value = '';
      dictadoEnviar.disabled = true;
      linea('yo', texto);
      fijarFase('pensando'); decir('Pensando…');
      var gen = generacion;
      fetch('/api/chat', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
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
    if (!token || apertura || captura || document.visibilityState === 'hidden') return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { decir('Este navegador no deja grabar. Prueba en Chrome o Safari.'); return; }
    var solicitud = { automatica: !!automatica || manos.checked, contexto: null }; apertura = solicitud;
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
        actual.onstop = function () { if (grabador === actual) enviar(); };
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

  function parar(sinVoz, aMano) {
    if (sinVoz) { cancelarCaptura('No he detectado voz. Pulsa para hablar.'); return; }
    if (aMano && captura) captura.automatica = false; // El toque «Enviar» es explícito.
    try { if (grabador && grabador.state !== 'inactive') grabador.stop(); }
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
    var SIN_CONFIRMAR = 'No he podido confirmar el resultado. Comprueba qué pasó antes de repetir la orden.';
    // El tope cuenta desde la última noticia del PC: mientras va diciendo frases, no corta.
    function vigilar() {
      if (!corte) return;
      if (reloj) clearTimeout(reloj);
      reloj = setTimeout(function () { porTiempo = true; corte.abort(); }, TOPE_VOZ_MS);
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
    fetch('/api/voz', { method: 'POST', headers: { 'Content-Type': mime, Accept: 'application/x-ndjson', Authorization: 'Bearer ' + token }, body: audio, signal: corte ? corte.signal : undefined })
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
    if (!token || document.visibilityState === 'hidden') return;
    fetch('/api/voz/calentar', { headers: { Authorization: 'Bearer ' + token } }).catch(function () {});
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
      decir('Toca Hablar para empezar la llamada: el micrófono no se abre solo.');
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
})();
</script>
<script>
${renderVozLiveClientScript()}
</script>
</body>
</html>`;
}
