/**
 * Orbit funciona con texto y teclado desde el primer momento. La cámara
 * y el detector de manos solo se inician a petición de la persona.
 */
export function orbitPage(opts: { vozLive?: boolean } = {}): string {
  const vozLive = opts.vozLive === true;
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Orbit · Asistenta</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;height:100vh;height:100dvh;display:grid;grid-template-rows:auto minmax(0,1fr) auto;
    gap:14px;padding:max(14px,env(safe-area-inset-top)) max(14px,env(safe-area-inset-right))
    max(16px,env(safe-area-inset-bottom)) max(14px,env(safe-area-inset-left));
    background:radial-gradient(ellipse at top,#11293b,#05070d 75%);color:#e8f4ff;font:16px system-ui,sans-serif}
  #cam{position:fixed;inset:0;width:100%;height:100%;object-fit:cover;transform:scaleX(-1);opacity:.55;pointer-events:none}
  #cursor{position:fixed;width:22px;height:22px;border:2px solid #5eead4;border-radius:50%;pointer-events:none;transform:translate(-50%,-50%);display:none;z-index:30}
  header,#paneles,#barra{position:relative;width:100%;min-width:0;max-width:1120px;justify-self:center}
  header{display:grid;grid-template-columns:1fr auto;gap:6px 12px;align-items:center;padding:12px 16px;background:rgba(8,20,33,.94);border-radius:16px}
  h1{font-size:20px;font-weight:650;letter-spacing:.02em;margin:0;color:#5eead4}
  #estado,#estado-camara{margin:0;overflow-wrap:anywhere}
  #estado{grid-column:1/-1;max-height:19vh;overflow:auto;line-height:1.4}
  #estado-camara{grid-column:1/-1;color:#b1cbd9;font-size:14px}
  #estado-camara:empty{display:none}
  #cuentas{grid-column:1/-1;color:#c6dbea;min-width:0}
  #cuentas summary{width:fit-content;min-height:44px;padding:10px 0;color:#5eead4;cursor:pointer}
  .cuentas-panel{max-height:34vh;overflow:auto;overscroll-behavior:contain}
  .cuentas-app{padding:10px 12px;border:1px solid #49717c;border-radius:12px;margin:6px 0}
  .cuentas-app summary{padding:10px 0}
  .cuentas-app p{margin:4px 0 8px;line-height:1.45}
  .cuentas-app a{display:inline-block;padding:8px 0;color:#5eead4}
  #paneles{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,245px),1fr));gap:14px;
    align-content:start;align-items:start;min-height:0;overflow:auto;overscroll-behavior:contain;padding:3px}
  .panel{min-width:0;overflow-wrap:anywhere;background:rgba(10,20,35,.94);border:1px solid rgba(94,234,212,.45);border-radius:16px;padding:16px}
  .panel h2{margin:0 0 8px;font-size:15px;letter-spacing:.08em;text-transform:uppercase;color:#5eead4}
  .panel p{margin:4px 0;line-height:1.45}
  .panel button{margin-top:8px}
  #barra{max-width:820px;display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:8px}
  #orden{min-width:0;width:100%;padding:12px 16px;border-radius:15px;border:1px solid #507c88;background:#0b1927;color:#e8f4ff;font:inherit}
  #orden::placeholder{color:#aec0d3}
  button{min-height:44px;padding:10px 15px;border:1px solid #49717c;border-radius:14px;background:#102835;color:#ebf7fa;cursor:pointer;font:inherit;font-size:15px}
  #enviar,.panel button{background:#5eead4;border-color:#5eead4;color:#062e32;font-weight:650}
  button[aria-pressed="true"]{background:#13534e;border-color:#5eead4}
  button:disabled{color:#9fb0b7;cursor:not-allowed}
  button:hover:not(:disabled){filter:brightness(1.15)}
  :focus-visible{outline:3px solid #facc15;outline-offset:2px}
  @media(max-width:650px){
    body{gap:10px}
    header{padding:10px 12px}
    #barra{grid-template-columns:1fr 1fr auto}
    #orden{grid-column:1/-1}
    button{padding:10px 8px;font-size:14px}
  }
  @media(max-height:450px){
    body{gap:6px;padding-block:6px}
    header{padding-block:4px;gap:3px 8px}
    #estado{font-size:14px;max-height:12vh}
    #estado-camara{max-height:8vh;overflow:auto}
  }
</style></head><body>
<video id="cam" autoplay playsinline muted aria-hidden="true"></video>
<header>
  <h1>Orbit</h1>
  <button id="camara" type="button" aria-pressed="false" aria-describedby="estado-camara">Activar cámara</button>
  <p id="estado" role="status" aria-live="polite" aria-atomic="true">Prueba: «tareas, correo, resultados y música».</p>
  <p id="estado-camara" role="status"></p>
  <details id="cuentas">
    <summary>Conectar cuentas</summary>
    <div class="cuentas-panel">
      <p>Esto no conecta nada automáticamente. Elige la app para ver qué acceso pide y cómo autorizarlo.</p>
      <details class="cuentas-app">
        <summary>Gmail</summary>
        <p>Solo lectura. Conexiones te indica el paso de autorización en tu PC. Das permiso en Google; Orbit solo muestra cabeceras cuando le pides tu correo.</p>
        <p>En el chat privado de Asistenta: <strong>/conexiones → Conectar una app → Gmail</strong>. Después abre Orbit con los conectores activados.</p>
        <a href="https://github.com/nicogarrr/asistenta/blob/main/docs/conectores-1-paso.md#google-gmail-calendar-drive--una-vez-en-el-pc" target="_blank" rel="noopener noreferrer">Preparar Google por primera vez</a>
      </details>
      <details class="cuentas-app">
        <summary>GitHub</summary>
        <p>Solo lectura de PRs en los repositorios que elijas. Hoy usa un token limitado a esos repositorios, no un inicio de sesión con GitHub. No pegues el token en Orbit ni en el chat.</p>
        <p>En el chat privado de Asistenta: <strong>/conexiones → Conectar una app → GitHub</strong>. La cuenta se usa en Asistenta; Orbit no muestra PRs todavía.</p>
        <a href="https://github.com/nicogarrr/asistenta/blob/main/docs/conectores-1-paso.md" target="_blank" rel="noopener noreferrer">Ver los pasos de GitHub</a>
      </details>
      <details class="cuentas-app">
        <summary>Calendario, Drive y Telegram</summary>
        <p>En el chat privado de Asistenta, abre <strong>/conexiones → Conectar una app</strong> y elige qué quieres autorizar.</p>
      </details>
    </div>
  </details>
</header>
<main id="paneles" aria-label="Paneles de Orbit" aria-busy="false" tabindex="0"></main>
<div id="cursor" aria-hidden="true"></div>
<div id="barra" role="group" aria-label="Controles de Orbit">
  <input id="orden" autocomplete="off" placeholder="¿Qué quieres abrir?" aria-label="Orden para Orbit" enterkeyhint="go">
  <button id="enviar" type="button" aria-controls="paneles">Abrir</button>
  <button id="hablar" type="button" aria-pressed="false">Hablar</button>
  <button id="cerrar" type="button" aria-controls="paneles" aria-keyshortcuts="Escape">Cerrar todo</button>
</div>
<script>
(function(){
  var tk = new URLSearchParams(location.search).get('t') || '';
  var VOZ_LIVE = ${vozLive ? 'true' : 'false'};
  var estado = document.getElementById('estado');
  var bienvenida = estado.textContent;
  var paneles = document.getElementById('paneles');
  var entrada = document.getElementById('orden');
  var hablar = document.getElementById('hablar');
  var cursor = document.getElementById('cursor');
  var video = document.getElementById('cam');
  var botonCamara = document.getElementById('camara');
  var estadoCamara = document.getElementById('estado-camara');
  var pendiente = null, escucha = null, camara = null;

  function silenciar(){
    try { speechSynthesis.cancel(); } catch(e) {}
  }
  function decir(texto){
    estado.textContent = texto;
    silenciar();
    try {
      var u = new SpeechSynthesisUtterance(texto);
      u.lang = 'es-ES';
      speechSynthesis.speak(u);
    } catch(e) {}
  }
  var canvasActual = null;
  function accionCanvas(panelId, actionId){
    var eventId = 'orbit-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    fetch('/api/orbit/canvas/action?t=' + encodeURIComponent(tk), {
      method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({ canvasId: canvasActual ? canvasActual.canvasId : 'orbit', panelId: panelId, actionId: actionId, eventId: eventId })
    }).then(function(r){ return r.json(); }).then(function(d){
      if (d && !d.duplicate && typeof d.url === 'string') window.open(d.url, '_blank', 'noopener,noreferrer');
    }).catch(function(){ estado.textContent = 'No he podido ejecutar esa acción.'; });
  }
  // Render A2UI: componentes de la lista cerrada de Canvas, texto plano siempre.
  function pintarComponente(d, c, panel){
    var el;
    if (c.kind === 'heading') { el = document.createElement(c.level === 1 ? 'h3' : 'h4'); el.textContent = c.text; }
    else if (c.kind === 'text' || c.kind === 'badge') { el = document.createElement('p'); el.textContent = c.text; if (c.kind === 'badge') el.className = 'badge'; }
    else if (c.kind === 'metric') { el = document.createElement('p'); el.textContent = c.label + ': ' + c.value + (c.detail ? ' (' + c.detail + ')' : ''); }
    else if (c.kind === 'list') {
      el = document.createElement(c.ordered ? 'ol' : 'ul');
      c.items.forEach(function(item){ var li = document.createElement('li'); li.textContent = item; el.appendChild(li); });
    }
    else if (c.kind === 'table') {
      el = document.createElement('table');
      var cab = document.createElement('tr');
      c.columns.forEach(function(col){ var th = document.createElement('th'); th.textContent = col; cab.appendChild(th); });
      el.appendChild(cab);
      c.rows.forEach(function(fila){
        var tr = document.createElement('tr');
        fila.forEach(function(celda){ var td = document.createElement('td'); td.textContent = celda; tr.appendChild(td); });
        el.appendChild(tr);
      });
    }
    else if (c.kind === 'progress') {
      el = document.createElement('p');
      var barra = document.createElement('progress'); barra.max = 100; barra.value = Math.max(0, Math.min(100, c.value));
      el.textContent = c.label + ' '; el.appendChild(barra);
    }
    else if (c.kind === 'divider') { el = document.createElement('hr'); }
    else if (c.kind === 'button') {
      el = document.createElement('button'); el.type = 'button';
      var accion = (panel.actions || []).find(function(a){ return a.id === c.actionId; });
      el.textContent = c.label || (accion && accion.label) || 'Abrir';
      el.onclick = function(){ accionCanvas(panel.id, c.actionId); };
    }
    else return;
    d.appendChild(el);
  }
  function pintar(lista, canvas){
    canvasActual = canvas || null;
    var fragmento = document.createDocumentFragment();
    lista.forEach(function(p, i){
      var d = document.createElement('section'); d.className = 'panel';
      var h = document.createElement('h2'); h.id = 'panel-' + i; h.textContent = p.titulo;
      d.setAttribute('aria-labelledby', h.id); d.appendChild(h);
      if (p.canvas && Array.isArray(p.canvas.components)) {
        p.canvas.components.forEach(function(c){ pintarComponente(d, c, p.canvas); });
      } else {
        p.lineas.forEach(function(l){ var par = document.createElement('p'); par.textContent = l; d.appendChild(par); });
        if (typeof p.url === 'string' && (p.url.startsWith('https://') || p.url.startsWith('http://'))) {
          var b = document.createElement('button'); b.type = 'button'; b.textContent = 'Abrir ' + p.titulo;
          b.onclick = function(){ window.open(p.url, '_blank', 'noopener,noreferrer'); };
          d.appendChild(b); d.dataset.url = p.url;
        }
      }
      fragmento.appendChild(d);
    });
    paneles.replaceChildren(fragmento);
    paneles.scrollTop = 0;
  }

  function terminarOrden(abortar){
    var anterior = pendiente;
    pendiente = null;
    if (anterior) {
      clearTimeout(anterior.plazo);
      if (abortar) anterior.control.abort();
    }
    paneles.setAttribute('aria-busy', 'false');
  }
  function cerrarTodo(){
    terminarOrden(true);
    terminarEscucha(true);
    if (llamada) terminarLlamada();
    paneles.replaceChildren();
    decir('Cierro todo.');
  }
  // El navegador puede conservar el DOM al volver con Atrás. Al salir o
  // perder la sesión no dejamos ni el resultado anterior ni la orden escrita.
  function limpiarVista(){
    terminarOrden(true);
    terminarEscucha(true);
    silenciar();
    paneles.replaceChildren();
    entrada.value = '';
    estado.textContent = bienvenida;
    apagarCamara();
  }
  function fallo(mensaje){
    decir(mensaje + (paneles.children.length ? ' Se muestran los paneles anteriores.' : ''));
  }
  function resultadoValido(datos){
    return datos && typeof datos === 'object' && !('error' in datos) &&
      typeof datos.cerrarTodo === 'boolean' &&
      typeof datos.resumen === 'string' && datos.resumen.trim() &&
      Array.isArray(datos.paneles) && datos.paneles.every(function(p){
        return p && typeof p.titulo === 'string' && p.titulo.trim() &&
          Array.isArray(p.lineas) && p.lineas.every(function(l){ return typeof l === 'string'; });
      });
  }
  async function ordenar(texto){
    texto = texto.trim();
    if (!texto || (pendiente && pendiente.texto === texto)) return;
    terminarEscucha(true);
    terminarOrden(true);
    silenciar();
    // Abortar ahorra trabajo del navegador. La identidad también protege
    // tras cada await si ya venía una respuesta o se estaba leyendo el JSON.
    var actual = { texto: texto, control: new AbortController() };
    pendiente = actual;
    paneles.setAttribute('aria-busy', 'true');
    estado.textContent = 'Consultando…';
    actual.plazo = setTimeout(function(){
      if (pendiente !== actual) return;
      terminarOrden(true);
      fallo('La consulta tarda demasiado. Inténtalo de nuevo.');
    }, 20000);
    try {
      var respuesta = await fetch('/api/orbit/orden?t=' + encodeURIComponent(tk), {
        method: 'POST', headers: {'content-type':'application/json'},
        body: JSON.stringify({ orden: texto }), signal: actual.control.signal
      });
      if (pendiente !== actual) return;
      if (!respuesta.ok) {
        if (respuesta.status === 401 || respuesta.status === 403) {
          limpiarVista();
          var motivo = respuesta.status === 401 ? 'Sesión no válida.' : 'Acceso denegado.';
          decir(motivo + ' Abre el último enlace de Orbit que muestra Asistenta.');
        } else if (respuesta.status === 400) {
          fallo('No he entendido la orden. Prueba con «tareas» o «música».');
        } else {
          fallo('No he podido actualizar los paneles. Inténtalo de nuevo.');
        }
        return;
      }
      var datos = await respuesta.json();
      if (pendiente !== actual) return;
      if (!resultadoValido(datos)) { fallo('La respuesta de Orbit no es válida.'); return; }
      if (datos.cerrarTodo) { cerrarTodo(); return; }
      pintar(datos.paneles, datos.canvas);
      decir(datos.resumen);
    } catch(e) {
      if (pendiente === actual) fallo('No he podido hablar con Asistenta en este PC.');
    } finally {
      if (pendiente === actual) terminarOrden(false);
    }
  }
  document.getElementById('enviar').onclick = function(){ ordenar(entrada.value); };
  entrada.addEventListener('keydown', function(e){
    if (e.key === 'Enter' && !e.repeat && !e.isComposing) ordenar(entrada.value);
  });
  document.getElementById('cerrar').onclick = cerrarTodo;
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !e.repeat && !e.isComposing) cerrarTodo();
  });


  // Voz en vivo: Hablar abre /api/voz/live contra Orbit (mismo origen); el
  // puente de Orbit habla con el panel. Micrófono en PCM16 16 kHz por chunks
  // del protocolo v1; la respuesta llega en texto y audio-tts reensamblado.
  var llamada = null;
  function terminarLlamada(mensaje){
    var anterior = llamada;
    llamada = null;
    hablar.textContent = 'Hablar';
    hablar.setAttribute('aria-pressed','false');
    if (!anterior) return;
    if (anterior.stream) anterior.stream.getTracks().forEach(function(t){ t.stop(); });
    if (anterior.ctx) { try { anterior.ctx.close(); } catch(e) {} }
    if (anterior.ws && anterior.ws.readyState <= 1) { try { anterior.ws.close(); } catch(e) {} }
    if (mensaje) estado.textContent = mensaje;
  }
  function hablarVozLive(){
    if (llamada) {
      // Segundo toque: fin de habla; la respuesta llega por el mismo socket.
      var actual = llamada;
      if (actual.grabando) {
        actual.grabando = false;
        if (actual.stream) actual.stream.getTracks().forEach(function(t){ t.stop(); });
        hablar.textContent = 'Pensando…';
        estado.textContent = 'Pensando…';
        actual.ws.send(JSON.stringify({ v: 1, tipo: 'fin-de-habla', llamadaId: actual.id, ts: Date.now(), ultimaSeq: actual.seq - 1 }));
      } else {
        actual.ws.send(JSON.stringify({ v: 1, tipo: 'interrumpir', llamadaId: actual.id, ts: Date.now(), motivo: 'boton' }));
        terminarLlamada('Llamada interrumpida.');
      }
      return;
    }
    terminarOrden(true);
    silenciar();
    var id = 'orbit-' + Date.now();
    var ws = new WebSocket('ws://' + location.host + '/api/voz/live?t=' + encodeURIComponent(tk), 'asistenta.voz-live.v1');
    var sesion = { ws: ws, id: id, seq: 0, grabando: false, respuesta: '', audio: [], codec: 'wav' };
    llamada = sesion;
    hablar.textContent = 'Conectando…';
    hablar.setAttribute('aria-pressed','true');
    estado.textContent = 'Conectando la voz en vivo…';
    ws.onopen = function(){
      if (llamada !== sesion) return;
      // Token de marcador: el puente de Orbit lo sustituye por el de sesión.
      ws.send(JSON.stringify({ v: 1, tipo: 'hola', tokenSesion: 'orbit-puente-local-0000', cliente: { plataforma: 'pc', nombre: 'orbit' }, ts: Date.now() }));
    };
    ws.onerror = function(){ if (llamada === sesion) terminarLlamada('La voz en vivo no responde. Escribe la orden.'); };
    ws.onclose = function(){ if (llamada === sesion && !sesion.respuesta) terminarLlamada(); };
    ws.onmessage = async function(evento){
      if (llamada !== sesion) return;
      var m;
      try { m = JSON.parse(evento.data); } catch(e) { return; }
      if (m.tipo === 'bienvenida') {
        ws.send(JSON.stringify({ v: 1, tipo: 'iniciar-llamada', llamadaId: id, ts: Date.now(), modo: 'pulsar-para-hablar', idioma: 'es-ES' }));
        try {
          var stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          if (llamada !== sesion) { stream.getTracks().forEach(function(t){ t.stop(); }); return; }
          sesion.stream = stream;
          var ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
          sesion.ctx = ctx;
          var fuente = ctx.createMediaStreamSource(stream);
          var procesador = ctx.createScriptProcessor(4096, 1, 1);
          sesion.grabando = true;
          hablar.textContent = 'Parar';
          estado.textContent = 'Escuchando… pulsa Parar al terminar.';
          procesador.onaudioprocess = function(e){
            if (llamada !== sesion || !sesion.grabando) return;
            var entradaAudio = e.inputBuffer.getChannelData(0);
            var ratio = ctx.sampleRate / 16000;
            var muestras = Math.floor(entradaAudio.length / ratio);
            var pcm = new Int16Array(muestras);
            for (var i = 0; i < muestras; i++) {
              var v = Math.max(-1, Math.min(1, entradaAudio[Math.floor(i * ratio)]));
              pcm[i] = v < 0 ? v * 32768 : v * 32767;
            }
            var bytes = new Uint8Array(pcm.buffer);
            var binario = '';
            for (var j = 0; j < bytes.length; j += 8192) binario += String.fromCharCode.apply(null, bytes.subarray(j, j + 8192));
            ws.send(JSON.stringify({ v: 1, tipo: 'audio', llamadaId: id, seq: sesion.seq++, ts: Date.now(), sampleRate: 16000, codec: 'pcm16', canales: 1, duracionMs: Math.max(10, Math.round(muestras / 16)), datosBase64: btoa(binario) }));
          };
          fuente.connect(procesador);
          procesador.connect(ctx.destination);
        } catch(e) {
          terminarLlamada('Sin acceso al micrófono. Escribe la orden.');
        }
      } else if (m.tipo === 'final') {
        entrada.value = m.texto;
        estado.textContent = '«' + m.texto + '»';
      } else if (m.tipo === 'respuesta-texto') {
        if (m.delta) { sesion.respuesta += m.delta; estado.textContent = sesion.respuesta; }
      } else if (m.tipo === 'audio-tts') {
        sesion.codec = m.codec;
        sesion.audio.push(m.datosBase64 || '');
      } else if (m.tipo === 'fin-respuesta') {
        var textoFinal = sesion.respuesta;
        var trozos = sesion.audio;
        var codec = sesion.codec;
        terminarLlamada();
        if (textoFinal) estado.textContent = textoFinal;
        if (trozos.length) {
          try {
            var partes = trozos.map(function(b64){
              var bin = atob(b64); var arr = new Uint8Array(bin.length);
              for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
              return arr;
            });
            var mime = codec === 'mp3' ? 'audio/mpeg' : codec === 'aac' ? 'audio/aac' : codec === 'opus' ? 'audio/ogg' : 'audio/wav';
            var urlAudio = URL.createObjectURL(new Blob(partes, { type: mime }));
            var reproductor = new Audio(urlAudio);
            reproductor.onended = function(){ URL.revokeObjectURL(urlAudio); };
            reproductor.play();
          } catch(e) { if (textoFinal) decir(textoFinal); }
        } else if (textoFinal) decir(textoFinal);
      } else if (m.tipo === 'error') {
        terminarLlamada(m.mensaje || 'La voz en vivo ha fallado. Escribe la orden.');
      }
    };
  }

  var Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  function terminarEscucha(abortar){
    var previa = escucha;
    escucha = null;
    hablar.textContent = 'Hablar';
    hablar.setAttribute('aria-pressed','false');
    if (abortar && previa) { try { previa.abort(); } catch(e) {} }
  }
  hablar.onclick = function(){
    if (document.hidden) return;
    if (VOZ_LIVE) { hablarVozLive(); return; }
    if (escucha) { terminarEscucha(true); estado.textContent = 'Dictado cancelado.'; return; }
    if (!Rec) { decir('Este navegador no transcribe voz; escribe la orden o usa el dictado del teclado.'); return; }
    terminarOrden(true);
    silenciar();
    try {
      var rec = new Rec();
      escucha = rec;
      rec.lang = 'es-ES'; rec.interimResults = false;
      hablar.textContent = 'Parar';
      hablar.setAttribute('aria-pressed','true');
      estado.textContent = 'Escuchando…';
      rec.onresult = function(e){
        if (escucha !== rec) return;
        terminarEscucha(false);
        var texto = (e.results?.[0]?.[0]?.transcript || '').trim();
        if (!texto) { estado.textContent = 'No se detectó voz.'; return; }
        entrada.value = texto;
        ordenar(texto);
      };
      rec.onerror = function(e){
        if (escucha !== rec) return;
        terminarEscucha(false);
        estado.textContent = e.error === 'not-allowed'
          ? 'Micrófono no disponible. Escribe la orden o revisa los permisos.'
          : 'No te he oído bien. Prueba otra vez o escribe la orden.';
      };
      rec.onend = function(){
        if (escucha !== rec) return;
        terminarEscucha(false);
        estado.textContent = 'No se detectó voz.';
      };
      rec.start();
    } catch(e) {
      terminarEscucha(true);
      estado.textContent = 'No se pudo iniciar el dictado. Escribe la orden.';
    }
  };

  // La captura y la descarga del detector empiezan únicamente al pulsar el botón.
  function apagarCamara(mensaje){
    var anterior = camara;
    camara = null;
    cursor.style.display = 'none';
    botonCamara.textContent = 'Activar cámara';
    botonCamara.setAttribute('aria-pressed','false');
    estadoCamara.textContent = mensaje || '';
    if (!anterior) return;
    if (anterior.frame != null) cancelAnimationFrame(anterior.frame);
    if (anterior.stream) anterior.stream.getTracks().forEach(function(pista){ pista.stop(); });
    video.srcObject = null;
    if (anterior.detector) anterior.detector.close();
  }
  botonCamara.onclick = async function(){
    if (document.hidden) return;
    if (camara) { apagarCamara('Cámara apagada.'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      estadoCamara.textContent = 'Sin cámara disponible. Usa el teclado o el ratón.';
      return;
    }
    var actual = {};
    camara = actual;
    botonCamara.textContent = 'Cancelar';
    estadoCamara.textContent = 'Esperando permiso para la cámara…';
    try {
      var stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      // El diálogo de permisos puede terminar después de cancelar o cerrar.
      if (camara !== actual) { stream.getTracks().forEach(function(t){ t.stop(); }); return; }
      actual.stream = stream;
      stream.getTracks().forEach(function(pista){
        pista.onended = function(){ if (camara === actual) apagarCamara('Cámara desconectada.'); };
      });
      video.srcObject = stream;
      botonCamara.textContent = 'Apagar cámara';
      botonCamara.setAttribute('aria-pressed','true');
      estadoCamara.textContent = 'Cámara activa. Preparando gestos…';
      manos(actual);
    } catch(e) {
      if (camara === actual) apagarCamara('Sin acceso a la cámara. Puedes seguir escribiendo.');
    }
  };
  document.addEventListener('visibilitychange', function(){
    if (!document.hidden) return;
    if (escucha) {
      terminarEscucha(true);
      estado.textContent = 'Dictado cancelado al ocultar esta pestaña.';
    }
    if (camara) apagarCamara('Cámara apagada al ocultar esta pestaña.');
  });
  window.addEventListener('pagehide', limpiarVista);

  async function manos(actual){
    try {
      var v = await import('/mediapipe/vision_bundle.mjs');
      if (camara !== actual) return;
      var fileset = await v.FilesetResolver.forVisionTasks('/mediapipe/wasm');
      if (camara !== actual) return;
      var detector = await v.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: '/mediapipe/hand_landmarker.task' },
        runningMode: 'VIDEO', numHands: 1
      });
      if (camara !== actual) { detector.close(); return; }
      actual.detector = detector;
      estadoCamara.textContent = 'Pinza para pulsar. Barrido para cerrar los paneles.';
    } catch(e) {
      if (camara === actual) estadoCamara.textContent = 'Cámara activa sin gestos (MediaPipe local no disponible). Usa el ratón o el teclado.';
      return;
    }
    var pinzando = false, historial = [], ultimoBarrido = -Infinity, ultimoFrame = -1;
    function frame(){
      if (camara !== actual) return;
      actual.frame = requestAnimationFrame(frame);
      if (video.readyState < 2 || video.currentTime === ultimoFrame) return;
      ultimoFrame = video.currentTime;
      try {
        var ahora = performance.now();
        var r = detector.detectForVideo(video, ahora);
        var lm = r.landmarks && r.landmarks[0];
        if (!lm || !lm[4] || !lm[8]) {
          cursor.style.display = 'none'; pinzando = false; historial = []; return;
        }
        var x = 1 - lm[8].x, y = lm[8].y;
        // El vídeo está en espejo y recortado con object-fit: cover.
        var escala = Math.max(innerWidth / video.videoWidth, innerHeight / video.videoHeight);
        var px = innerWidth / 2 + (x - 0.5) * video.videoWidth * escala;
        var py = innerHeight / 2 + (y - 0.5) * video.videoHeight * escala;
        cursor.style.display = 'block';
        cursor.style.left = px + 'px';
        cursor.style.top = py + 'px';
        var pinza = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y) < 0.045;
        if (pinza && !pinzando) {
          var el = document.elementFromPoint(px, py);
          if (el) el.click();
        }
        pinzando = pinza;
        // La pinza no inicia un barrido ni debe cerrar lo que acaba de abrir.
        if (pinza) { historial = []; return; }
        historial.push({ x: x, t: ahora });
        historial = historial.filter(function(h){ return ahora - h.t <= 400; });
        if (ahora - ultimoBarrido > 1000 && historial.some(function(h){ return Math.abs(x - h.x) >= 0.5; })) {
          ultimoBarrido = ahora; historial = []; cerrarTodo();
        }
      } catch(e) {
        apagarCamara('El detector de gestos se ha detenido. Puedes seguir escribiendo.');
      }
    }
    frame();
  }
})();
</script></body></html>`;
}
