/**
 * Página Orbit: webcam a pantalla completa con paneles flotantes encima.
 * Voz con Web Speech API si el navegador la ofrece, texto siempre, y manos
 * con MediaPipe Tasks Vision cargado desde CDN (gratis, corre en el
 * navegador; la imagen no sale del equipo). Sin MediaPipe o sin cámara,
 * ratón y tacto hacen lo mismo: clic abre, botón cierra.
 */
export function orbitPage(): string {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orbit · Asistenta</title>
<style>
  html,body{margin:0;height:100%;background:#05070d;color:#e8f4ff;font:16px system-ui,sans-serif;overflow:hidden}
  #cam{position:fixed;inset:0;width:100%;height:100%;object-fit:cover;transform:scaleX(-1);opacity:.55}
  #cursor{position:fixed;width:22px;height:22px;border:2px solid #5eead4;border-radius:50%;pointer-events:none;transform:translate(-50%,-50%);display:none;z-index:30}
  #paneles{position:fixed;inset:64px 16px 120px;display:flex;flex-wrap:wrap;gap:14px;align-content:flex-start;justify-content:center;z-index:10}
  .panel{background:rgba(10,20,35,.82);border:1px solid rgba(94,234,212,.45);border-radius:16px;padding:14px 16px;min-width:230px;max-width:340px;backdrop-filter:blur(6px)}
  .panel h2{margin:0 0 8px;font-size:15px;letter-spacing:.08em;text-transform:uppercase;color:#5eead4}
  .panel p{margin:4px 0;line-height:1.45}
  .panel button{margin-top:8px;background:#134e4a;color:#e8f4ff;border:0;border-radius:10px;padding:9px 14px;cursor:pointer}
  #barra{position:fixed;left:50%;transform:translateX(-50%);bottom:22px;display:flex;gap:8px;z-index:20;width:min(680px,92vw)}
  #orden{flex:1;padding:13px 16px;border-radius:999px;border:1px solid rgba(94,234,212,.5);background:rgba(10,20,35,.9);color:#e8f4ff;font-size:16px}
  #barra button{padding:13px 18px;border-radius:999px;border:0;background:#0f766e;color:white;cursor:pointer;font-size:15px}
  #estado{position:fixed;top:14px;left:50%;transform:translateX(-50%);background:rgba(10,20,35,.85);padding:8px 16px;border-radius:999px;z-index:20;max-width:92vw;text-align:center}
</style></head><body>
<video id="cam" autoplay playsinline muted></video>
<div id="estado">Orbit listo. Di o escribe: «tareas, correo, resultados y música».</div>
<div id="paneles"></div><div id="cursor"></div>
<div id="barra">
  <input id="orden" placeholder="Orbit, revisa mis tareas, correo, resultados y pon música" aria-label="Orden para Orbit">
  <button id="hablar" type="button">Hablar</button>
  <button id="enviar" type="button">Abrir</button>
  <button id="cerrar" type="button">Cerrar todo</button>
</div>
<script>
(function(){
  var tk = new URLSearchParams(location.search).get('t') || '';
  var estado = document.getElementById('estado');
  var paneles = document.getElementById('paneles');
  var cursor = document.getElementById('cursor');
  var video = document.getElementById('cam');

  function decir(texto){
    estado.textContent = texto;
    try { var u = new SpeechSynthesisUtterance(texto); u.lang = 'es-ES'; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch(e) {}
  }
  function pintar(lista){
    paneles.innerHTML = '';
    lista.forEach(function(p){
      var d = document.createElement('section'); d.className = 'panel';
      var h = document.createElement('h2'); h.textContent = p.titulo; d.appendChild(h);
      (p.lineas || []).forEach(function(l){ var par = document.createElement('p'); par.textContent = l; d.appendChild(par); });
      if (p.url) {
        var b = document.createElement('button'); b.textContent = 'Abrir';
        b.onclick = function(){ window.open(p.url, '_blank', 'noopener'); };
        d.appendChild(b); d.dataset.url = p.url;
      }
      paneles.appendChild(d);
    });
  }
  function cerrarTodo(){ paneles.innerHTML = ''; decir('Cierro todo.'); }
  function ordenar(texto){
    if (!texto.trim()) return;
    estado.textContent = 'Orbit está en ello…';
    fetch('/api/orbit/orden?t=' + encodeURIComponent(tk), {
      method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({ orden: texto })
    }).then(function(r){ return r.json(); }).then(function(r){
      if (r.cerrarTodo) { cerrarTodo(); return; }
      pintar(r.paneles || []); decir(r.resumen || 'Listo.');
    }).catch(function(){ decir('No he podido hablar con Asistenta en este PC.'); });
  }
  document.getElementById('enviar').onclick = function(){ ordenar(document.getElementById('orden').value); };
  document.getElementById('orden').addEventListener('keydown', function(e){ if (e.key === 'Enter') ordenar(e.target.value); });
  document.getElementById('cerrar').onclick = cerrarTodo;

  var Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  document.getElementById('hablar').onclick = function(){
    if (!Rec) { decir('Este navegador no transcribe voz; escribe la orden o usa el dictado del teclado.'); return; }
    var rec = new Rec(); rec.lang = 'es-ES'; rec.interimResults = false;
    rec.onresult = function(e){ var t = e.results[0][0].transcript; document.getElementById('orden').value = t; ordenar(t); };
    rec.onerror = function(){ decir('No te he oído bien; inténtalo otra vez o escribe la orden.'); };
    rec.start(); estado.textContent = 'Escuchando…';
  };

  // Cámara local: la imagen nunca sale de este equipo.
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      .then(function(s){ video.srcObject = s; manos(); })
      .catch(function(){ estado.textContent = 'Sin cámara: Orbit funciona igual con ratón, tacto y voz.'; });
  }

  // Manos con MediaPipe (gratis, en el navegador). Pinza = clic, barrido = cerrar.
  var pinzando = false, historial = [], ultimoBarrido = 0;
  function manos(){
    import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs')
      .then(function(v){
        return v.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm')
          .then(function(fileset){
            return v.HandLandmarker.createFromOptions(fileset, {
              baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task' },
              runningMode: 'VIDEO', numHands: 1
            });
          });
      })
      .then(function(landmarker){
        estado.textContent = 'Manos activas: pinza para clicar, barrido para cerrar todo.';
        (function frame(){
          try {
            var r = landmarker.detectForVideo(video, performance.now());
            var lm = r.landmarks && r.landmarks[0];
            if (lm && lm[4] && lm[8]) {
              var x = 1 - lm[8].x, y = lm[8].y;
              cursor.style.display = 'block';
              cursor.style.left = (x * innerWidth) + 'px';
              cursor.style.top = (y * innerHeight) + 'px';
              var pinza = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y) < 0.045;
              if (pinza && !pinzando) {
                var el = document.elementFromPoint(x * innerWidth, y * innerHeight);
                if (el) el.click();
              }
              pinzando = pinza;
              var ahora = performance.now();
              historial.push({ x: x, t: ahora });
              historial = historial.filter(function(h){ return ahora - h.t <= 400; });
              if (historial.length && Math.abs(x - historial[0].x) >= 0.5 && ahora - ultimoBarrido > 1000) {
                ultimoBarrido = ahora; historial = []; cerrarTodo();
              }
            } else { cursor.style.display = 'none'; pinzando = false; historial = []; }
          } catch(e) {}
          requestAnimationFrame(frame);
        })();
      })
      .catch(function(){ estado.textContent = 'Sin gestos (no cargó MediaPipe): ratón, tacto y voz siguen funcionando.'; });
  }
})();
</script></body></html>`;
}
