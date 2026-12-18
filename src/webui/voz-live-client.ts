/**
 * Cliente ligero en navegador para la llamada de voz en vivo (full-duplex) sobre
 * WebSocket (`/api/voz/live`) en `/voz`.
 *
 * Reglas de seguridad y compatibilidad:
 * - JavaScript vanilla sin dependencias ni CDN.
 * - 100% compatible con CSP estricta (solo DOM seguro con textContent/createElement).
 * - Token leído únicamente desde `localStorage` (`asistenta.webui.token`) o desde
 *   el fragmento `#paToken=`, nunca desde parámetros de consulta.
 * - Captura micrófono a PCM16 mono 16 kHz en frames binarios, VAD en cliente con
 *   corte manual, barge-in, cola secuencial de TTS y fallback limpio a `/api/voz`.
 */
export function renderVozLiveClientScript(): string {
  return `(function () {
  'use strict';

  var CLAVE_TOKEN = 'asistenta.webui.token';
  var SAMPLE_RATE_OBJETIVO = 16000;
  var UMBRAL_VAD = 0.02;
  var SILENCIO_FIN_MS = 1200;
  var PING_CADA_MS = 20000;
  var TIMEOUT_CONEXION_MS = 5000;
  var SILENCIO_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

  var doc = typeof document !== 'undefined' ? document : null;
  var win = typeof window !== 'undefined' ? window : null;
  if (!doc || !win) return;

  var btnLlamar = doc.getElementById('voz-live-llamar');
  var btnEnviar = doc.getElementById('voz-live-enviar');
  var btnInterrumpir = doc.getElementById('voz-live-interrumpir');
  var btnSilenciar = doc.getElementById('voz-live-silenciar');
  var btnColgar = doc.getElementById('voz-live-colgar');
  var cajaEstado = doc.getElementById('voz-live-estado');
  var cajaParcial = doc.getElementById('voz-live-parcial');
  var tarjetaAprobacion = doc.getElementById('voz-live-aprobacion');
  var textoAprobacion = doc.getElementById('voz-live-aprobacion-texto');
  var chat = doc.getElementById('chat');
  var estadoPrincipal = doc.getElementById('estado');
  var estadoPunto = doc.getElementById('estado-punto');
  var orbeCaja = doc.getElementById('orbe-caja');
  var botonClasico = doc.getElementById('boton');
  var chkBarge = doc.getElementById('barge');
  var chkLeer = doc.getElementById('leer');

  if (!btnLlamar) return;

  var ws = null;
  var enLlamada = false;
  var conectado = false;
  var silenciado = false;
  var faseActual = 'reposo';
  var turnoAbierto = false;
  var hablaDetectada = false;
  var silencioDesde = 0;
  var temporizadorConexion = null;
  var temporizadorPing = null;

  var ctxAudio = null;
  var flujoMicro = null;
  var fuenteMicro = null;
  var procesadorMicro = null;
  var gananciaCero = null;

  var reproductor = typeof Audio === 'function' ? new Audio() : null;
  var desbloqueado = false;
  var urlTtsActiva = null;
  var colaTts = [];
  var sonandoTts = false;
  var ttsGen = 0;
  var detectorBarge = null;
  var burbujaElla = null;
  var aprobacionId = null;

  function leerToken() {
    try {
      var ancla = typeof location !== 'undefined' && location.hash ? location.hash : '';
      if (ancla.indexOf('#paToken=') === 0 && typeof URLSearchParams === 'function') {
        var deAncla = (new URLSearchParams(ancla.slice(1)).get('paToken') || '').trim();
        if (deAncla) return deAncla;
      }
    } catch (e) {}
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        return (localStorage.getItem(CLAVE_TOKEN) || '').trim();
      }
    } catch (e) {}
    return '';
  }

  function leerInitData() {
    try {
      var ancla = typeof location !== 'undefined' && location.hash ? location.hash : '';
      if (ancla && typeof URLSearchParams === 'function') {
        var tg = (new URLSearchParams(ancla.slice(1)).get('tgWebAppData') || '').trim();
        if (tg) return tg;
      }
    } catch (e) {}
    try {
      if (win.Telegram && win.Telegram.WebApp && win.Telegram.WebApp.initData) {
        return String(win.Telegram.WebApp.initData).trim();
      }
    } catch (e) {}
    return '';
  }

  function esModoLlamar() {
    try {
      if (typeof location === 'undefined' || typeof URLSearchParams !== 'function') return false;
      return new URLSearchParams(location.search || '').get('llamar') === '1';
    } catch (e) {
      return false;
    }
  }

  function etiquetaEstado(fase) {
    if (fase === 'conectando') return 'Conectando';
    if (fase === 'escuchando') return silenciado ? 'Silenciada' : 'Escuchando';
    if (fase === 'pensando') return 'Pensando';
    if (fase === 'hablando') return 'Hablando';
    return '';
  }

  function fijarEstado(fase, detalle) {
    faseActual = fase;
    var etiqueta = detalle || etiquetaEstado(fase);
    if (cajaEstado) {
      cajaEstado.textContent = etiqueta;
      cajaEstado.hidden = !etiqueta;
    }
    if (estadoPrincipal && etiqueta) {
      estadoPrincipal.textContent = etiqueta;
    }
    var faseOrbe = fase === 'escuchando' ? 'grabando' : (fase === 'conectando' ? 'pensando' : fase);
    if (orbeCaja) orbeCaja.setAttribute('data-fase', faseOrbe);
    if (estadoPunto) estadoPunto.setAttribute('data-fase', faseOrbe);
    if (fase === 'hablando' && win.asistentaBargeIn && !detectorBarge) {
      detectorBarge = win.asistentaBargeIn.crearDetector();
      detectorBarge.reiniciar(Date.now());
    } else if (fase !== 'hablando') {
      detectorBarge = null;
    }
    actualizarControles();
  }

  function fijarNivel(rms) {
    if (!orbeCaja || !orbeCaja.style || !orbeCaja.style.setProperty) return;
    var n = Math.max(0, Math.min(1, (rms || 0) * 4));
    orbeCaja.style.setProperty('--nivel', n.toFixed(2));
  }

  function actualizarControles() {
    btnLlamar.hidden = enLlamada;
    if (btnColgar) btnColgar.hidden = !enLlamada;
    if (btnSilenciar) {
      btnSilenciar.hidden = !enLlamada;
      btnSilenciar.setAttribute('aria-pressed', silenciado ? 'true' : 'false');
      btnSilenciar.textContent = silenciado ? '🎙️ Activar micro' : '🔇 Silenciar';
    }
    if (btnEnviar) {
      btnEnviar.hidden = !enLlamada || (faseActual !== 'escuchando');
    }
    if (btnInterrumpir) {
      btnInterrumpir.hidden = !enLlamada || (faseActual !== 'pensando' && faseActual !== 'hablando');
    }
  }

  function agregarLinea(clase, texto) {
    if (!chat || !texto) return null;
    var p = doc.createElement('p');
    p.className = clase;
    p.textContent = texto;
    chat.appendChild(p);
    chat.scrollTop = chat.scrollHeight;
    return p;
  }

  function pintarParcial(texto) {
    if (!cajaParcial) return;
    cajaParcial.textContent = texto || '';
    cajaParcial.hidden = !texto;
  }

  function desbloquearAudio() {
    if (!desbloqueado && reproductor) {
      desbloqueado = true;
      try {
        reproductor.src = SILENCIO_WAV;
        var p = reproductor.play();
        if (p && p.catch) p.catch(function () {});
      } catch (e) {}
    }
    var Ctx = win.AudioContext || win.webkitAudioContext;
    if (!ctxAudio && typeof Ctx === 'function') {
      try {
        ctxAudio = new Ctx();
      } catch (e) {}
    }
    if (ctxAudio && ctxAudio.state === 'suspended' && ctxAudio.resume) {
      try {
        var r = ctxAudio.resume();
        if (r && r.catch) r.catch(function () {});
      } catch (e) {}
    }
  }

  function liberarUrlTts() {
    if (urlTtsActiva) {
      try { URL.revokeObjectURL(urlTtsActiva); } catch (e) {}
      urlTtsActiva = null;
    }
  }

  function pararTts() {
    ttsGen += 1;
    colaTts = [];
    sonandoTts = false;
    if (reproductor) {
      try {
        reproductor.onended = null;
        reproductor.onerror = null;
        reproductor.pause();
        reproductor.currentTime = 0;
        reproductor.removeAttribute('src');
        reproductor.load();
      } catch (e) {}
    }
    liberarUrlTts();
    try {
      if (win.speechSynthesis) win.speechSynthesis.cancel();
    } catch (e) {}
  }

  function leerEnabled() {
    return !chkLeer || chkLeer.checked !== false;
  }

  function hablarSistema(texto, alFin) {
    if (!win.speechSynthesis || !texto || typeof SpeechSynthesisUtterance !== 'function') {
      alFin();
      return;
    }
    var gen = ttsGen;
    try {
      var u = new SpeechSynthesisUtterance(texto);
      u.lang = 'es-ES';
      u.onend = function () { if (gen === ttsGen) alFin(); };
      u.onerror = u.onend;
      win.speechSynthesis.cancel();
      win.speechSynthesis.speak(u);
    } catch (e) {
      alFin();
    }
  }

  function reproducirSiguienteTts() {
    if (!enLlamada || !leerEnabled()) {
      colaTts = [];
      sonandoTts = false;
      return;
    }
    var item = colaTts.shift();
    if (!item) {
      sonandoTts = false;
      if (enLlamada && faseActual === 'hablando') {
        fijarEstado('escuchando');
      }
      return;
    }
    sonandoTts = true;
    fijarEstado('hablando');
    var gen = ttsGen;
    var hecho = false;
    function fin() {
      if (hecho || gen !== ttsGen) return;
      hecho = true;
      reproducirSiguienteTts();
    }
    if (item.data && reproductor && typeof atob === 'function' && typeof Blob === 'function') {
      try {
        liberarUrlTts();
        var bin = atob(item.data);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        var url = URL.createObjectURL(new Blob([bytes], { type: item.mime || 'audio/wav' }));
        urlTtsActiva = url;
        var cerrar = function (cb) {
          if (urlTtsActiva === url) liberarUrlTts();
          cb();
        };
        reproductor.onended = function () { cerrar(fin); };
        reproductor.onerror = function () {
          cerrar(function () { hablarSistema(item.text, fin); });
        };
        reproductor.src = url;
        var p = reproductor.play();
        if (p && p.catch) {
          p.catch(function () {
            cerrar(function () { hablarSistema(item.text, fin); });
          });
        }
        return;
      } catch (e) {
        liberarUrlTts();
      }
    }
    hablarSistema(item.text, fin);
  }

  function encolarTts(msg) {
    if (!leerEnabled()) return;
    if (!msg || (!msg.data && !msg.text)) return;
    colaTts.push({ data: msg.data || '', mime: msg.mime || 'audio/wav', text: msg.text || '' });
    if (!sonandoTts) reproducirSiguienteTts();
  }

  function aPcm16Mono16k(entrada, tasaEntrada) {
    if (!entrada || !entrada.length) return new Int16Array(0);
    if (tasaEntrada === SAMPLE_RATE_OBJETIVO) {
      var directo = new Int16Array(entrada.length);
      for (var i = 0; i < entrada.length; i++) {
        var s = entrada[i];
        if (s > 1) s = 1; else if (s < -1) s = -1;
        directo[i] = s < 0 ? s * 32768 : s * 32767;
      }
      return directo;
    }
    var paso = tasaEntrada / SAMPLE_RATE_OBJETIVO;
    var largo = Math.max(0, Math.floor(entrada.length / paso));
    var salida = new Int16Array(largo);
    for (var j = 0; j < largo; j++) {
      var pos = j * paso;
      var a = Math.floor(pos);
      var f = pos - a;
      var v0 = entrada[a] || 0;
      var v1 = a + 1 < entrada.length ? entrada[a + 1] : v0;
      var muestra = v0 + (v1 - v0) * f;
      if (muestra > 1) muestra = 1; else if (muestra < -1) muestra = -1;
      salida[j] = muestra < 0 ? muestra * 32768 : muestra * 32767;
    }
    return salida;
  }

  function calcularRms(muestras) {
    if (!muestras || !muestras.length) return 0;
    var suma = 0;
    for (var i = 0; i < muestras.length; i++) {
      var v = muestras[i];
      suma += v * v;
    }
    return Math.sqrt(suma / muestras.length);
  }

  function enviarJson(obj) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;
    }
  }

  function cerrarTurnoManual() {
    if (!enLlamada || !conectado) return;
    if (turnoAbierto) {
      turnoAbierto = false;
      hablaDetectada = false;
      silencioDesde = 0;
      enviarJson({ type: 'end_utterance' });
      fijarEstado('pensando');
    }
  }

  function interrumpirLlamada() {
    if (!enLlamada || !conectado) return;
    pararTts();
    turnoAbierto = false;
    hablaDetectada = false;
    silencioDesde = 0;
    enviarJson({ type: 'interrupt' });
    fijarEstado('escuchando');
  }

  function procesarFrameAudio(muestras, tasa) {
    if (!enLlamada || !conectado || silenciado) {
      fijarNivel(0);
      return;
    }
    var rms = calcularRms(muestras);
    fijarNivel(rms);

    if (faseActual === 'hablando' || sonandoTts) {
      var bargeActivo = !chkBarge || chkBarge.checked !== false;
      if (bargeActivo && detectorBarge && detectorBarge.alimentar(rms, Date.now())) {
        interrumpirLlamada();
      }
      return;
    }

    if (faseActual !== 'escuchando') return;

    var ahora = Date.now();
    if (rms >= UMBRAL_VAD) {
      hablaDetectada = true;
      silencioDesde = 0;
      if (!turnoAbierto) {
        turnoAbierto = true;
        enviarJson({ type: 'start_utterance', sampleRate: SAMPLE_RATE_OBJETIVO });
      }
    } else if (turnoAbierto && hablaDetectada) {
      if (!silencioDesde) silencioDesde = ahora;
      else if (ahora - silencioDesde >= SILENCIO_FIN_MS) {
        cerrarTurnoManual();
        return;
      }
    }

    if (turnoAbierto && ws && ws.readyState === 1) {
      var pcm = aPcm16Mono16k(muestras, tasa);
      if (pcm.length > 0) {
        try {
          ws.send(pcm.buffer);
        } catch (e) {}
      }
    }
  }

  function iniciarCapturaMicro() {
    var nav = typeof navigator !== 'undefined' ? navigator : null;
    if (!nav || !nav.mediaDevices || typeof nav.mediaDevices.getUserMedia !== 'function') {
      return Promise.reject(new Error('sin-microfono'));
    }
    return nav.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then(function (flujo) {
      if (!enLlamada) {
        flujo.getTracks().forEach(function (t) { t.stop(); });
        return;
      }
      flujoMicro = flujo;
      if (!ctxAudio) {
        var Ctx = win.AudioContext || win.webkitAudioContext;
        if (typeof Ctx === 'function') ctxAudio = new Ctx();
      }
      if (!ctxAudio || typeof ctxAudio.createScriptProcessor !== 'function') {
        throw new Error('sin-audio-context');
      }
      fuenteMicro = ctxAudio.createMediaStreamSource(flujo);
      procesadorMicro = ctxAudio.createScriptProcessor(4096, 1, 1);
      gananciaCero = ctxAudio.createGain ? ctxAudio.createGain() : null;
      if (gananciaCero && gananciaCero.gain) gananciaCero.gain.value = 0;

      procesadorMicro.onaudioprocess = function (ev) {
        if (!enLlamada) return;
        var canal = ev.inputBuffer.getChannelData(0);
        procesarFrameAudio(canal, ctxAudio ? ctxAudio.sampleRate : SAMPLE_RATE_OBJETIVO);
      };

      fuenteMicro.connect(procesadorMicro);
      if (gananciaCero) {
        procesadorMicro.connect(gananciaCero);
        gananciaCero.connect(ctxAudio.destination);
      } else {
        procesadorMicro.connect(ctxAudio.destination);
      }
    });
  }

  function ocultarAprobacion() {
    aprobacionId = null;
    if (tarjetaAprobacion) tarjetaAprobacion.hidden = true;
    if (textoAprobacion) textoAprobacion.textContent = '';
  }

  function mostrarAprobacion(id, resumen) {
    aprobacionId = id;
    if (textoAprobacion) textoAprobacion.textContent = resumen || 'Acción pendiente de aprobar';
    if (tarjetaAprobacion) tarjetaAprobacion.hidden = false;
  }

  function limpiarLlamada(mensajeEstado) {
    enLlamada = false;
    conectado = false;
    silenciado = false;
    turnoAbierto = false;
    hablaDetectada = false;
    silencioDesde = 0;
    burbujaElla = null;
    ocultarAprobacion();
    pintarParcial('');
    pararTts();
    fijarNivel(0);

    if (temporizadorConexion !== null) { clearTimeout(temporizadorConexion); temporizadorConexion = null; }
    if (temporizadorPing !== null) { clearInterval(temporizadorPing); temporizadorPing = null; }

    if (procesadorMicro) {
      try { procesadorMicro.onaudioprocess = null; procesadorMicro.disconnect(); } catch (e) {}
      procesadorMicro = null;
    }
    if (fuenteMicro) {
      try { fuenteMicro.disconnect(); } catch (e) {}
      fuenteMicro = null;
    }
    if (gananciaCero) {
      try { gananciaCero.disconnect(); } catch (e) {}
      gananciaCero = null;
    }
    if (flujoMicro) {
      try { flujoMicro.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      flujoMicro = null;
    }
    if (ctxAudio) {
      try { var cp = ctxAudio.close(); if (cp && cp.catch) cp.catch(function () {}); } catch (e) {}
      ctxAudio = null;
    }
    if (ws) {
      var actual = ws;
      ws = null;
      try {
        actual.onopen = null;
        actual.onmessage = null;
        actual.onerror = null;
        actual.onclose = null;
        if (actual.readyState === 0 || actual.readyState === 1) actual.close(1000, 'hangup');
      } catch (e) {}
    }
    fijarEstado('reposo', mensajeEstado || '');
  }

  function usarFallbackHttp(motivo) {
    limpiarLlamada(motivo || 'Modo en vivo no disponible; usando /api/voz.');
    if (botonClasico && !botonClasico.disabled && typeof botonClasico.click === 'function') {
      botonClasico.click();
    }
  }

  function alMensajeWs(ev) {
    var msg = null;
    try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ready') {
      conectado = true;
      if (temporizadorConexion !== null) { clearTimeout(temporizadorConexion); temporizadorConexion = null; }
      fijarEstado('escuchando');
      return;
    }
    if (msg.type === 'state') {
      if (msg.state === 'listening' && !sonandoTts) fijarEstado('escuchando');
      else if (msg.state === 'transcribing' || msg.state === 'thinking') fijarEstado('pensando');
      else if (msg.state === 'speaking') fijarEstado('hablando');
      return;
    }
    if (msg.type === 'partial') {
      pintarParcial(msg.text || '');
      return;
    }
    if (msg.type === 'transcript') {
      pintarParcial('');
      agregarLinea('yo', msg.text || '');
      burbujaElla = null;
      return;
    }
    if (msg.type === 'delta') {
      if (!burbujaElla) burbujaElla = agregarLinea('ella', msg.text || '');
      else {
        burbujaElla.textContent = (burbujaElla.textContent || '') + (msg.text || '');
        if (chat) chat.scrollTop = chat.scrollHeight;
      }
      return;
    }
    if (msg.type === 'audio') {
      encolarTts(msg);
      return;
    }
    if (msg.type === 'interrupted') {
      pararTts();
      fijarEstado('escuchando');
      return;
    }
    if (msg.type === 'turn_done') {
      if (burbujaElla) {
        if (msg.text) burbujaElla.textContent = msg.text;
        burbujaElla = null;
      } else if (msg.text) {
        agregarLinea('ella', msg.text);
      }
      if (!sonandoTts) fijarEstado('escuchando');
      return;
    }
    if (msg.type === 'approval') {
      mostrarAprobacion(msg.id, msg.summary);
      return;
    }
    if (msg.type === 'approval_resolved') {
      if (!aprobacionId || aprobacionId === msg.id) ocultarAprobacion();
      return;
    }
    if (msg.type === 'error') {
      if (!conectado) {
        if (msg.retryable === false) {
          limpiarLlamada(msg.message || 'No autorizado para llamada en vivo.');
        } else {
          usarFallbackHttp(msg.message || 'No se pudo iniciar la llamada en vivo.');
        }
        return;
      }
      if (cajaEstado && msg.message) {
        cajaEstado.textContent = msg.message;
        cajaEstado.hidden = false;
      }
    }
  }

  function iniciarLlamada() {
    if (enLlamada) return;
    desbloquearAudio();

    var token = leerToken();
    var initData = leerInitData();
    if (!token && !initData) {
      fijarEstado('reposo', 'Falta el token de acceso.');
      return;
    }
    if (typeof WebSocket !== 'function') {
      usarFallbackHttp('WebSocket no disponible; usando /api/voz.');
      return;
    }

    enLlamada = true;
    conectado = false;
    silenciado = false;
    fijarEstado('conectando');

    var proto = typeof location !== 'undefined' && location.protocol === 'https:' ? 'wss:' : 'ws:';
    var host = typeof location !== 'undefined' ? location.host : '';
    var wsUrl = proto + '//' + host + '/api/voz/live';

    var socket = null;
    try {
      socket = new WebSocket(wsUrl, 'asistenta.voz-live.v1');
    } catch (e) {
      try {
        socket = new WebSocket(wsUrl);
      } catch (e2) {
        usarFallbackHttp('No se pudo abrir WebSocket; usando /api/voz.');
        return;
      }
    }
    ws = socket;

    socket.onopen = function () {
      if (!enLlamada || ws !== socket) return;
      var authMsg = token ? { type: 'auth', token: token } : { type: 'auth', initData: initData };
      enviarJson(authMsg);
      temporizadorPing = setInterval(function () {
        if (enLlamada && conectado) enviarJson({ type: 'ping' });
      }, PING_CADA_MS);
    };

    socket.onmessage = alMensajeWs;
    socket.onerror = function () {
      if (enLlamada && !conectado) {
        usarFallbackHttp('Fallo de WebSocket; usando /api/voz.');
      }
    };
    socket.onclose = function (ev) {
      if (!enLlamada) return;
      if (!conectado) {
        if (ev && ev.code === 4401) {
          limpiarLlamada('No autorizado para llamada en vivo.');
        } else {
          usarFallbackHttp('Conexión en vivo cerrada; usando /api/voz.');
        }
        return;
      }
      limpiarLlamada('Llamada terminada.');
    };

    temporizadorConexion = setTimeout(function () {
      if (enLlamada && !conectado) {
        usarFallbackHttp('Tiempo de conexión agotado; usando /api/voz.');
      }
    }, TIMEOUT_CONEXION_MS);

    iniciarCapturaMicro().catch(function (err) {
      if (!enLlamada) return;
      if (err && err.message === 'sin-audio-context') {
        usarFallbackHttp('Captura PCM no disponible; usando /api/voz.');
      } else {
        limpiarLlamada('Sin permiso para el micrófono.');
      }
    });
  }

  function colgarLlamada() {
    if (!enLlamada) return;
    enviarJson({ type: 'hangup' });
    limpiarLlamada('Llamada terminada.');
  }

  function alternarSilencio() {
    if (!enLlamada) return;
    silenciado = !silenciado;
    if (flujoMicro) {
      try {
        flujoMicro.getAudioTracks().forEach(function (t) { t.enabled = !silenciado; });
      } catch (e) {}
    }
    if (silenciado && turnoAbierto) {
      cerrarTurnoManual();
    }
    fijarEstado(faseActual);
  }

  btnLlamar.addEventListener('click', iniciarLlamada);
  if (btnColgar) btnColgar.addEventListener('click', colgarLlamada);
  if (btnEnviar) btnEnviar.addEventListener('click', cerrarTurnoManual);
  if (btnInterrumpir) btnInterrumpir.addEventListener('click', interrumpirLlamada);
  if (btnSilenciar) btnSilenciar.addEventListener('click', alternarSilencio);

  if (tarjetaAprobacion) {
    var botonesAprob = tarjetaAprobacion.querySelectorAll('[data-decision]');
    for (var i = 0; i < botonesAprob.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          if (!aprobacionId || !conectado) return;
          var decision = btn.getAttribute('data-decision');
          if (decision !== 'once' && decision !== 'session' && decision !== 'always' && decision !== 'deny') return;
          enviarJson({ type: 'approval_reply', id: aprobacionId, decision: decision });
          ocultarAprobacion();
        });
      })(botonesAprob[i]);
    }
  }

  doc.addEventListener('visibilitychange', function () {
    if (doc.visibilityState === 'hidden' && enLlamada) {
      colgarLlamada();
    }
  });

  if (esModoLlamar() && typeof WebSocket === 'function' && btnLlamar.focus) {
    btnLlamar.focus();
  }

  actualizarControles();

  win.asistentaVozLive = {
    iniciar: iniciarLlamada,
    colgar: colgarLlamada,
    interrumpir: interrumpirLlamada,
    silenciar: alternarSilencio,
    estado: function () { return faseActual; },
    enLlamada: function () { return enLlamada; }
  };
})();`;
}
