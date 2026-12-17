/**
 * Orbit funciona con texto y teclado desde el primer momento. La cámara
 * y el detector de manos solo se inician a petición de la persona.
 */
export function orbitPage(): string {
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
  function pintar(lista){
    var fragmento = document.createDocumentFragment();
    lista.forEach(function(p, i){
      var d = document.createElement('section'); d.className = 'panel';
      var h = document.createElement('h2'); h.id = 'panel-' + i; h.textContent = p.titulo;
      d.setAttribute('aria-labelledby', h.id); d.appendChild(h);
      p.lineas.forEach(function(l){ var par = document.createElement('p'); par.textContent = l; d.appendChild(par); });
      if (typeof p.url === 'string' && (p.url.startsWith('https://') || p.url.startsWith('http://'))) {
        var b = document.createElement('button'); b.type = 'button'; b.textContent = 'Abrir ' + p.titulo;
        b.onclick = function(){ window.open(p.url, '_blank', 'noopener,noreferrer'); };
        d.appendChild(b); d.dataset.url = p.url;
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
      pintar(datos.paneles);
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
      var v = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      if (camara !== actual) return;
      var fileset = await v.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
      if (camara !== actual) return;
      var detector = await v.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task' },
        runningMode: 'VIDEO', numHands: 1
      });
      if (camara !== actual) { detector.close(); return; }
      actual.detector = detector;
      estadoCamara.textContent = 'Pinza para pulsar. Barrido para cerrar los paneles.';
    } catch(e) {
      if (camara === actual) estadoCamara.textContent = 'Cámara activa sin gestos. Usa el ratón o el teclado.';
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
