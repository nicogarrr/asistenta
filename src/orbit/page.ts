/**
 * Orbit funciona con texto y teclado desde el primer momento. La cámara
 * y el detector de manos solo se inician a petición de la persona.
 */
export function orbitPage(
  opts: { vozLive?: boolean; asistente?: boolean; stardive?: boolean; conectores?: boolean } = {},
): string {
  const vozLive = opts.vozLive === true;
  const asistente = opts.asistente === true;
  const stardive = opts.stardive === true;
  const conectores = opts.conectores === true;

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Orbit · Asistenta</title>
<style>
  :root{
    --bg:#030812;
    --glass:rgba(7,17,29,.78);
    --glass-strong:rgba(6,14,24,.9);
    --cyan:#38f2e6;
    --sky:#0ea5e9;
    --amber:#fbbf24;
    --emerald:#34d399;
    --crimson:#fb7185;
    --text:#e6f6ff;
    --muted:#9bc2d6;
    --border:rgba(56,242,230,.34);
    --mono:ui-monospace,'Cascadia Code',Consolas,monospace;
    --sans:system-ui,-apple-system,'Segoe UI',sans-serif;
  }
  *{box-sizing:border-box}
  [hidden]{display:none!important}
  body{
    margin:0;height:100vh;height:100dvh;overflow:hidden;
    display:grid;grid-template-rows:auto minmax(0,1fr) auto;gap:12px;
    padding:max(12px,env(safe-area-inset-top)) max(14px,env(safe-area-inset-right))
      max(14px,env(safe-area-inset-bottom)) max(14px,env(safe-area-inset-left));
    background:radial-gradient(ellipse at 50% 0%,rgba(14,165,233,.2),var(--bg) 70%);
    color:var(--text);font:15px/1.45 var(--sans);
  }
  #cam{
    position:fixed;inset:0;width:100%;height:100%;object-fit:cover;
    transform:scaleX(-1);opacity:.6;
    filter:contrast(1.08) saturate(.82) brightness(.85);
    pointer-events:none;z-index:0;
  }
  .hud-grid{
    position:fixed;inset:0;pointer-events:none;z-index:1;
    background-image:
      linear-gradient(to right,rgba(56,242,230,.045) 1px,transparent 1px),
      linear-gradient(to bottom,rgba(56,242,230,.045) 1px,transparent 1px);
    background-size:48px 48px;
  }
  .hud-scanlines{
    position:fixed;inset:0;pointer-events:none;z-index:2;
    background:repeating-linear-gradient(to bottom,transparent 0,transparent 3px,rgba(3,8,18,.18) 4px);
    opacity:.55;
  }
  .hud-reticles{
    position:fixed;inset:10px;pointer-events:none;z-index:3;
  }
  .hud-reticles::before,.hud-reticles::after{
    content:'';position:absolute;inset:0;
    background:
      linear-gradient(var(--cyan),var(--cyan)) top left / 22px 2px no-repeat,
      linear-gradient(var(--cyan),var(--cyan)) top left / 2px 22px no-repeat,
      linear-gradient(var(--cyan),var(--cyan)) top right / 22px 2px no-repeat,
      linear-gradient(var(--cyan),var(--cyan)) top right / 2px 22px no-repeat,
      linear-gradient(var(--cyan),var(--cyan)) bottom left / 22px 2px no-repeat,
      linear-gradient(var(--cyan),var(--cyan)) bottom left / 2px 22px no-repeat,
      linear-gradient(var(--cyan),var(--cyan)) bottom right / 22px 2px no-repeat,
      linear-gradient(var(--cyan),var(--cyan)) bottom right / 2px 22px no-repeat;
    opacity:.45;
  }
  #hud-canvas{
    position:fixed;inset:0;width:100%;height:100%;
    pointer-events:none;z-index:25;
  }
  #cursor{
    position:fixed;width:36px;height:36px;pointer-events:none;
    transform:translate(-50%,-50%);display:none;z-index:40;
  }
  #cursor::before{
    content:'';position:absolute;inset:0;border-radius:50%;
    border:1.5px dashed var(--cyan);
    box-shadow:0 0 12px rgba(56,242,230,.55);
    animation:hud-spin 6s linear infinite;
  }
  #cursor::after{
    content:'';position:absolute;left:50%;top:50%;width:8px;height:8px;
    border-radius:50%;background:var(--cyan);
    transform:translate(-50%,-50%);
    box-shadow:0 0 10px var(--cyan);
    transition:transform .1s ease,background-color .1s ease;
  }
  #cursor.pinzando::before{
    border-color:var(--amber);box-shadow:0 0 16px rgba(251,191,36,.8);
    transform:scale(.76);
  }
  #cursor.pinzando::after{
    background:var(--amber);box-shadow:0 0 14px var(--amber);
    transform:translate(-50%,-50%) scale(1.35);
  }
  .hud-hover{
    outline:2px solid var(--cyan)!important;
    box-shadow:0 0 16px rgba(56,242,230,.45)!important;
  }
  header,#paneles,#barra{
    position:relative;width:100%;min-width:0;max-width:1240px;justify-self:center;z-index:10;
  }
  header{
    display:grid;grid-template-columns:minmax(0,1fr);gap:8px;
    padding:12px 16px;border-radius:16px;
    background:var(--glass);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
    border:1px solid var(--border);
    box-shadow:0 0 32px rgba(14,165,233,.14),inset 0 1px 0 rgba(56,242,230,.18);
  }
  .hud-top{
    display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 14px;
  }
  .hud-brand{display:flex;align-items:center;gap:12px;min-width:0}
  #jarvis-core{
    --rms:0;
    position:relative;width:54px;height:54px;min-height:54px;padding:0;
    border-radius:50%;border:1px solid rgba(56,242,230,.5);
    background:radial-gradient(circle,rgba(56,242,230,.16),rgba(3,8,18,.92) 72%);
    display:grid;place-items:center;flex:0 0 auto;cursor:pointer;
    box-shadow:0 0 18px rgba(56,242,230,.28);
    transition:border-color .2s ease,box-shadow .2s ease;
  }
  #jarvis-core svg{width:46px;height:46px;overflow:visible}
  #jarvis-core circle{fill:none;transform-origin:50px 50px}
  .core-halo{stroke:rgba(56,242,230,.22);stroke-width:1.5}
  .core-ring-ext{
    stroke:var(--cyan);stroke-width:2.2;stroke-dasharray:10 6 4 6;
    animation:hud-spin 16s linear infinite;
  }
  .core-ring-mid{
    stroke:var(--sky);stroke-width:2.6;stroke-dasharray:26 10;
    animation:hud-spin-rev 10s linear infinite;
  }
  .core-ring-int{
    stroke:var(--cyan);stroke-width:1.8;stroke-dasharray:8 5;
    animation:hud-spin 7s linear infinite;
  }
  .core-center{
    fill:rgba(56,242,230,.32)!important;stroke:var(--cyan);stroke-width:2;
    transform:scale(calc(1 + var(--rms) * .35));
    transition:transform .07s linear,fill .2s ease,stroke .2s ease;
  }
  #jarvis-core.fase-escuchando{border-color:var(--emerald);box-shadow:0 0 24px rgba(52,211,153,.45)}
  #jarvis-core.fase-escuchando .core-ring-ext,
  #jarvis-core.fase-escuchando .core-ring-int{stroke:var(--emerald);animation-duration:5s}
  #jarvis-core.fase-escuchando .core-center{fill:rgba(52,211,153,.48)!important;stroke:var(--emerald)}
  #jarvis-core.fase-pensando{border-color:var(--amber);box-shadow:0 0 24px rgba(251,191,36,.45)}
  #jarvis-core.fase-pensando .core-ring-ext,
  #jarvis-core.fase-pensando .core-ring-mid{stroke:var(--amber);animation-duration:2.6s}
  #jarvis-core.fase-pensando .core-center{fill:rgba(251,191,36,.42)!important;stroke:var(--amber)}
  #jarvis-core.fase-hablando{border-color:var(--cyan);box-shadow:0 0 28px rgba(56,242,230,.65)}
  #jarvis-core.fase-hablando .core-center{fill:rgba(230,246,255,.72)!important;stroke:#fff}
  #jarvis-core.fase-alerta{border-color:var(--crimson);box-shadow:0 0 26px rgba(251,113,133,.55)}
  #jarvis-core.fase-alerta .core-ring-ext,
  #jarvis-core.fase-alerta .core-center{stroke:var(--crimson)}
  #jarvis-core.manos-libres .core-halo{stroke:rgba(52,211,153,.6);stroke-width:2.4}
  .hud-title-wrap{display:flex;flex-direction:column;min-width:0}
  h1{font-size:19px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;margin:0;color:var(--cyan)}
  .hud-sub{font:600 10px/1.2 var(--mono);letter-spacing:.16em;color:var(--muted);text-transform:uppercase}
  #telemetria{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
  .chip,.chip-btn{
    display:inline-flex;align-items:center;gap:5px;padding:5px 9px;border-radius:999px;
    font:600 11px/1.1 var(--mono);letter-spacing:.05em;text-transform:uppercase;
    border:1px solid rgba(56,242,230,.28);background:rgba(9,24,40,.78);color:#c7ecf7;
  }
  .chip-online{border-color:rgba(52,211,153,.55);color:var(--emerald);background:rgba(16,60,46,.35)}
  .chip-standby{border-color:rgba(155,194,214,.3);color:var(--muted)}
  .chip-clock{font-variant-numeric:tabular-nums;color:var(--cyan)}
  .chip-btn{min-height:44px;padding:8px 12px;cursor:pointer}
  #estado,#estado-camara{margin:0;overflow-wrap:anywhere}
  #estado{max-height:14vh;overflow:auto;font-size:14px;color:#e6f6ff}
  #estado-camara{color:var(--muted);font:500 12.5px/1.35 var(--mono)}
  #estado-camara:empty{display:none}
  #aprobaciones{display:grid;gap:8px}
  #aprobaciones:empty{display:none}
  .aprobacion-card{
    display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;
    padding:10px 12px;border-radius:12px;
    background:rgba(48,30,8,.78);border:1px solid rgba(251,191,36,.68);
    box-shadow:0 0 18px rgba(251,191,36,.2);
  }
  .aprobacion-info{min-width:200px;flex:1 1 260px}
  .aprobacion-tag{
    display:inline-block;padding:2px 7px;border-radius:999px;margin-bottom:4px;
    font:700 10px/1.2 var(--mono);letter-spacing:.08em;text-transform:uppercase;
    background:rgba(251,191,36,.22);color:var(--amber);border:1px solid rgba(251,191,36,.5);
  }
  .aprobacion-titulo{margin:0;font-weight:650;color:#fff}
  .aprobacion-detalle{margin:2px 0 0;font:12px/1.35 var(--mono);color:#fde68a}
  .aprobacion-acciones{display:flex;flex-wrap:wrap;gap:8px}
  .btn-aprobar-si{background:rgba(16,185,129,.22);border-color:var(--emerald);color:#d1fae5;font-weight:700}
  .btn-aprobar-no{background:rgba(244,63,94,.2);border-color:var(--crimson);color:#ffe4e6;font-weight:700}
  #cuentas{color:#c6dbea;min-width:0}
  #cuentas summary{width:fit-content;min-height:44px;padding:8px 0;color:var(--cyan);cursor:pointer;font-weight:600}
  .cuentas-panel{max-height:28vh;overflow:auto;overscroll-behavior:contain}
  .cuentas-app{padding:10px 12px;border:1px solid rgba(56,242,230,.28);border-radius:12px;margin:6px 0;background:rgba(5,14,26,.6)}
  .cuentas-app summary{padding:8px 0}
  .cuentas-app p{margin:4px 0 8px;line-height:1.45}
  .cuentas-app a{display:inline-block;padding:8px 0;color:var(--cyan)}
  #accesos{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .chip-accion{
    min-height:36px;padding:6px 11px;border-radius:10px;
    font:600 12px/1.1 var(--mono);letter-spacing:.04em;text-transform:uppercase;
    border:1px solid rgba(56,242,230,.32);background:rgba(10,27,44,.72);color:#d6f5ff;
  }
  .chip-util{margin-left:auto;border-color:rgba(14,165,233,.4);color:var(--sky)}
  .chip-util + .chip-util{margin-left:0}
  #manos-libres[aria-pressed="true"]{background:rgba(16,185,129,.22);border-color:var(--emerald);color:#d1fae5;box-shadow:0 0 12px rgba(52,211,153,.35)}
  #paneles{
    display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:14px;
    align-content:start;align-items:start;min-height:0;overflow:auto;overscroll-behavior:contain;padding:4px;
  }
  .panel{
    --panel-scale:1;
    position:relative;min-width:0;overflow-wrap:anywhere;
    background:var(--glass);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
    border:1px solid rgba(56,242,230,.42);border-radius:16px;padding:14px 16px;
    box-shadow:0 12px 32px rgba(2,8,20,.65),inset 0 0 18px rgba(56,242,230,.06);
    animation:holo-in .22s ease-out;
  }
  .panel.panel-streaming{border-color:var(--amber);box-shadow:0 0 24px rgba(251,191,36,.22),inset 0 0 18px rgba(56,242,230,.08)}
  .panel::before,.panel::after{
    content:'';position:absolute;width:12px;height:12px;pointer-events:none;
    border-color:var(--cyan);border-style:solid;opacity:.75;
  }
  .panel::before{top:6px;left:6px;border-width:2px 0 0 2px;border-top-left-radius:4px}
  .panel::after{bottom:6px;right:6px;border-width:0 2px 2px 0;border-bottom-right-radius:4px}
  .panel.arrastrando{box-shadow:0 18px 42px rgba(56,242,230,.28);border-color:var(--amber)}
  .panel-head{
    display:flex;align-items:center;gap:8px;margin-bottom:10px;padding-bottom:8px;
    border-bottom:1px solid rgba(56,242,230,.18);cursor:grab;touch-action:none;user-select:none;
  }
  .panel-head:active{cursor:grabbing}
  .panel h2{
    margin:0;flex:1 1 auto;min-width:0;font-size:14px;font-weight:700;
    letter-spacing:.09em;text-transform:uppercase;color:var(--cyan);
  }
  .panel-badge{
    padding:2px 7px;border-radius:999px;font:700 10px/1.2 var(--mono);letter-spacing:.08em;
    border:1px solid rgba(56,242,230,.35);background:rgba(14,165,233,.15);color:#bae6fd;
  }
  .panel-cerrar{
    min-height:32px;min-width:32px;padding:2px 8px;margin:0;border-radius:8px;
    font-size:16px;line-height:1;background:rgba(15,34,52,.75);border-color:rgba(56,242,230,.28);color:var(--muted);
  }
  .panel p{margin:5px 0;line-height:1.45}
  .panel-correo{grid-column:1/-1}
  .correo-lista{list-style:none;padding:0;margin:0}
  .correo-fila{display:grid;grid-template-columns:minmax(0,1fr) max-content;gap:2px 12px;padding:11px 0;border-top:1px solid rgba(56,242,230,.16)}
  .correo-asunto{font-size:15px;line-height:1.35;min-width:0;font-weight:560}
  .correo-fila.no-leido .correo-asunto{font-weight:730}
  .correo-meta{grid-column:1/-1;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
  .correo-estado{font-size:12px;color:var(--cyan);font-weight:650;align-self:start}
  .bandeja-link{display:inline-flex;align-items:center;min-height:44px;margin-top:6px;color:var(--cyan);text-underline-offset:3px}
  .panel h3,.panel h4{margin:8px 0 4px;color:#bae6fd;letter-spacing:.04em}
  .panel .badge{
    display:inline-block;padding:3px 9px;border-radius:999px;font:600 11px/1.2 var(--mono);
    border:1px solid rgba(56,242,230,.4);background:rgba(56,242,230,.12);color:var(--cyan);
  }
  .metric-tile{
    display:inline-flex;flex-direction:column;gap:2px;margin:4px 6px 4px 0;padding:8px 12px;
    border-radius:12px;border:1px solid rgba(56,242,230,.28);background:rgba(5,16,30,.72);
  }
  .metric-lbl{font:600 10px/1.2 var(--mono);letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}
  .metric-val{font:700 20px/1.15 var(--mono);color:var(--cyan);font-variant-numeric:tabular-nums}
  .metric-det{font:500 11px/1.2 var(--mono);color:#bae6fd}
  .panel ul,.panel ol{margin:6px 0;padding-left:18px;display:grid;gap:5px}
  .panel li{line-height:1.4}
  .pill-unread{
    display:inline-block;padding:1px 6px;margin-right:6px;border-radius:999px;
    font:700 10px/1.3 var(--mono);letter-spacing:.06em;
    background:rgba(56,242,230,.18);border:1px solid rgba(56,242,230,.6);color:var(--cyan);
    vertical-align:baseline;
  }
  .panel table{width:100%;border-collapse:collapse;margin:6px 0;font:13px/1.35 var(--mono)}
  .panel th,.panel td{padding:5px 7px;border-bottom:1px solid rgba(56,242,230,.16);text-align:left}
  .panel th{color:var(--cyan);text-transform:uppercase;font-size:11px;letter-spacing:.06em}
  .panel progress{width:100%;height:8px;accent-color:var(--cyan)}
  .panel hr{border:0;border-top:1px solid rgba(56,242,230,.2);margin:8px 0}
  .panel-media{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
  .panel-img-btn{padding:3px;border-radius:10px;background:rgba(4,12,24,.85);border:1px solid rgba(56,242,230,.38);min-height:44px}
  .panel-img-btn img{display:block;max-width:140px;max-height:110px;border-radius:7px;object-fit:cover}
  .panel-archivos{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
  .panel-file{
    display:inline-flex;align-items:center;padding:6px 10px;border-radius:9px;
    border:1px solid rgba(56,242,230,.35);background:rgba(9,25,42,.82);
    color:var(--cyan);text-decoration:none;font:600 12px/1.2 var(--mono);
  }
  .stardive-bar{
    display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:10px;padding-top:8px;
    border-top:1px solid rgba(56,242,230,.18);
  }
  .stardive-bar button{min-height:36px;padding:6px 10px;font-size:12px}
  .stardive-plat[aria-pressed="true"]{background:rgba(56,242,230,.22);border-color:var(--cyan);color:#fff}
  .panel-accion{margin-top:8px}
  #barra{
    max-width:960px;display:grid;grid-template-columns:auto minmax(0,1fr) auto auto auto auto;gap:8px;
    padding:8px;border-radius:18px;
    background:var(--glass-strong);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
    border:1px solid var(--border);box-shadow:0 8px 28px rgba(2,8,20,.65);
  }
  #cancelar-stream{background:rgba(244,63,94,.22);border-color:var(--crimson);color:#ffe4e6;font-weight:700}
  #orden{
    min-width:0;width:100%;padding:11px 14px;border-radius:12px;
    border:1px solid rgba(56,242,230,.35);background:rgba(4,12,24,.9);color:var(--text);font:inherit;
  }
  #orden::placeholder{color:#94b7ca}
  #modo-orden{font:600 12px/1.1 var(--mono);letter-spacing:.05em;text-transform:uppercase;color:var(--cyan)}
  button{
    min-height:44px;padding:10px 14px;border:1px solid rgba(56,242,230,.36);border-radius:12px;
    background:rgba(12,33,50,.85);color:#eaf8ff;cursor:pointer;font:inherit;font-size:14.5px;
    transition:filter .15s ease,border-color .15s ease,transform .1s ease;
  }
  #enviar,.panel .panel-accion{background:var(--cyan);border-color:var(--cyan);color:#04242b;font-weight:700}
  button[aria-pressed="true"]{background:#0f4c4a;border-color:var(--cyan)}
  button:disabled{color:#8fa6b2;cursor:not-allowed;opacity:.65}
  button:hover:not(:disabled){filter:brightness(1.14)}
  :focus-visible{outline:3px solid #facc15;outline-offset:2px}
  #lightbox{
    position:fixed;inset:0;z-index:50;display:grid;place-items:center;padding:18px;
    background:rgba(2,6,14,.86);backdrop-filter:blur(10px);
  }
  .lightbox-caja{
    display:grid;gap:10px;justify-items:center;max-width:94vw;max-height:92vh;
    padding:14px;border-radius:16px;background:var(--glass-strong);border:1px solid var(--cyan);
  }
  #lightbox-img{max-width:88vw;max-height:78vh;border-radius:10px;object-fit:contain}
  @keyframes hud-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
  @keyframes hud-spin-rev{from{transform:rotate(360deg)}to{transform:rotate(0deg)}}
  @keyframes holo-in{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
  @media(max-width:720px){
    body{gap:8px}
    header{padding:10px 12px}
    #barra{grid-template-columns:1fr 1fr 1fr}
    #modo-orden{grid-column:1}
    #orden{grid-column:1/-1;order:-1}
    button{padding:9px 8px;font-size:13.5px}
  }
  @media(max-height:480px){
    body{gap:6px;padding-block:6px}
    header{padding-block:6px;gap:4px}
    #estado{font-size:13px;max-height:11vh}
    #estado-camara{max-height:7vh;overflow:auto}
  }
</style></head><body>
<video id="cam" autoplay playsinline muted aria-hidden="true" hidden></video>
<div class="hud-grid" aria-hidden="true"></div>
<div class="hud-scanlines" aria-hidden="true"></div>
<div class="hud-reticles" aria-hidden="true"></div>
<canvas id="hud-canvas" aria-hidden="true"></canvas>
<header>
  <div class="hud-top">
    <div class="hud-brand">
      <button id="jarvis-core" type="button" class="fase-reposo" aria-label="Núcleo J.A.R.V.I.S. Pulsa para hablar" title="Núcleo J.A.R.V.I.S. · Pulsa para hablar">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle class="core-halo" cx="50" cy="50" r="46" />
          <circle class="core-ring-ext" cx="50" cy="50" r="41" />
          <circle class="core-ring-mid" cx="50" cy="50" r="31" />
          <circle class="core-ring-int" cx="50" cy="50" r="21" />
          <circle class="core-center" cx="50" cy="50" r="10" />
        </svg>
      </button>
      <div class="hud-title-wrap">
        <h1>Orbit</h1>
        <span class="hud-sub">J.A.R.V.I.S. SPATIAL AR HUD</span>
      </div>
    </div>
    <div id="telemetria" role="status" aria-label="Telemetría de Orbit">
      <span id="chip-asistente" class="chip chip-standby">ASISTENTA · LOCAL</span>
      <span id="chip-voz" class="chip">VOZ · WEB</span>
      <span id="chip-stardive" class="chip chip-standby">STARDIVE · STANDBY</span>
      <span id="hud-reloj" class="chip chip-clock">--:--:--</span>
      <button id="voz-tts" type="button" class="chip-btn" aria-pressed="true">Voz ON</button>
      <button id="camara" type="button" aria-pressed="false" aria-describedby="estado-camara">Activar cámara</button>
    </div>
  </div>
  <p id="estado" role="status" aria-live="polite" aria-atomic="true">Prueba: «tareas, correo, resultados y música».</p>
  <p id="estado-camara" role="status"></p>
  <section id="aprobaciones" aria-label="Aprobaciones pendientes" aria-live="polite"></section>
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
        <p>En el chat privado de Asistenta: <strong>/conexiones → Conectar una app → GitHub</strong>. Con conectores activos, di «github» o «mis PRs» para ver las PR abiertas.</p>
        <a href="https://github.com/nicogarrr/asistenta/blob/main/docs/conectores-1-paso.md" target="_blank" rel="noopener noreferrer">Ver los pasos de GitHub</a>
      </details>
      <details class="cuentas-app">
        <summary>Calendario, Drive y Telegram</summary>
        <p>En el chat privado de Asistenta, abre <strong>/conexiones → Conectar una app</strong> y elige qué quieres autorizar.</p>
      </details>
    </div>
  </details>
  <nav id="accesos" aria-label="Accesos rápidos de Orbit">
    <button type="button" class="chip-accion" data-orden="hazme un resumen rápido de mi estado">Resumen</button>
    <button type="button" class="chip-accion" data-orden="tareas">Tareas</button>
    <button type="button" class="chip-accion" data-orden="correo">Correo</button>
    <button type="button" class="chip-accion" data-orden="calendario">Calendario</button>
    <button type="button" class="chip-accion" data-orden="github">GitHub</button>
    <button type="button" class="chip-accion" data-orden="música">Música</button>
    <button type="button" class="chip-accion" data-orden="stardive">Stardive</button>
    <button type="button" id="acceso-asistenta" class="chip-accion">Asistenta</button>
    <button type="button" id="manos-libres" class="chip-accion chip-util" aria-pressed="false">Manos libres</button>
    <button type="button" id="reordenar" class="chip-accion chip-util">Reordenar</button>
  </nav>
</header>
<main id="paneles" aria-label="Paneles de Orbit" aria-busy="false" tabindex="0"></main>
<div id="cursor" aria-hidden="true"></div>
<div id="lightbox" role="dialog" aria-modal="true" aria-label="Vista ampliada" hidden>
  <div class="lightbox-caja">
    <img id="lightbox-img" alt="Captura ampliada">
    <button id="lightbox-cerrar" type="button">Cerrar</button>
  </div>
</div>
<div id="barra" role="group" aria-label="Controles de Orbit">
  <button id="modo-orden" type="button" aria-label="Modo de orden: Auto" title="Cambiar modo: Auto / Asistenta / Paneles">Auto</button>
  <input id="orden" autocomplete="off" placeholder="¿Qué quieres abrir?" aria-label="Orden para Orbit" enterkeyhint="go">
  <button id="enviar" type="button" aria-controls="paneles">Abrir</button>
  <button id="cancelar-stream" type="button" hidden>Detener</button>
  <button id="hablar" type="button" aria-pressed="false">Hablar</button>
  <button id="cerrar" type="button" aria-controls="paneles" aria-keyshortcuts="Escape">Cerrar todo</button>
</div>
<script>
(function(){
  var tk = new URLSearchParams(location.search).get('t') || '';
  var VOZ_LIVE = ${vozLive ? 'true' : 'false'};
  var ASISTENTE = ${asistente ? 'true' : 'false'};
  var STARDIVE = ${stardive ? 'true' : 'false'};
  var CONECTORES = ${conectores ? 'true' : 'false'};
  var EN_NAVEGADOR = typeof location !== 'undefined' && Boolean(location.host);

  var estado = document.getElementById('estado');
  var bienvenida = estado.textContent;
  var paneles = document.getElementById('paneles');
  var entrada = document.getElementById('orden');
  var hablar = document.getElementById('hablar');
  var cursor = document.getElementById('cursor');
  var video = document.getElementById('cam');
  var botonCamara = document.getElementById('camara');
  var estadoCamara = document.getElementById('estado-camara');
  var coreBtn = document.getElementById('jarvis-core');
  var chipAsistente = document.getElementById('chip-asistente');
  var chipVoz = document.getElementById('chip-voz');
  var chipStardive = document.getElementById('chip-stardive');
  var hudReloj = document.getElementById('hud-reloj');
  var botonTts = document.getElementById('voz-tts');
  var aprobacionesEl = document.getElementById('aprobaciones');
  var modoOrdenBtn = document.getElementById('modo-orden');
  var cancelarStreamBtn = document.getElementById('cancelar-stream');
  var manosLibresBtn = document.getElementById('manos-libres');
  var hudCanvas = document.getElementById('hud-canvas');
  var hudCtx = hudCanvas && typeof hudCanvas.getContext === 'function' ? hudCanvas.getContext('2d') : null;
  var lightbox = document.getElementById('lightbox');
  var lightboxImg = document.getElementById('lightbox-img');
  var lightboxCerrar = document.getElementById('lightbox-cerrar');

  var pendiente = null, escucha = null, camara = null, grabacion = null, pendienteVoz = null;
  var llamada = null, audioPcActual = null, urlAudioPcActual = null;
  var streamAbort = null, manosLibres = false, ultimaFirmaCanvasDaemon = '', zoomBimanual = null, rearmTimer = null;
  var WAKE_RE = /^\\s*(?:okey\\s+|oye\\s+|hey\\s+)?(?:jarvis|asistenta|orbit)[\\s,:]+(.+)$/i;
  var ttsActivo = true;
  var modoActual = 'auto';
  var modos = ['auto', 'asistenta', 'paneles'];
  var modoEtiquetas = { auto: 'Auto', asistenta: 'Asistenta', paneles: 'Paneles' };
  var topZ = 1;
  var firmaAprobaciones = '';
  var sesionRevocada = false;

  function interpretarAprobacion(texto){
    var t = String(texto || '').trim().replace(/[.!¡¿?]+$/g, '').trim();
    if (!t) return null;
    if (/^(?:aprueba(?:\\s+una\\s+vez)?|acepta|permite)$/i.test(t)) return 'once';
    if (/^(?:deniega|rechaza|cancela|no\\s+apruebes)$/i.test(t)) return 'deny';
    return null;
  }

  function aplicarTransformPanel(el){
    if (!el || !el.style) return;
    var x = el._hudX || 0, y = el._hudY || 0, s = el._hudScale || 1;
    if (typeof el.style.setProperty === 'function') el.style.setProperty('--panel-scale', s.toFixed(3));
    if (x === 0 && y === 0 && s === 1) { el.style.transform = ''; return; }
    el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)' + (s !== 1 ? ' scale(' + s.toFixed(3) + ')' : '');
  }

  function fijarFase(fase){
    if (!coreBtn || !coreBtn.classList) return;
    coreBtn.classList.remove('fase-reposo','fase-escuchando','fase-pensando','fase-hablando','fase-alerta');
    coreBtn.classList.add('fase-' + (fase || 'reposo'));
  }
  function fijarRms(rms){
    if (!coreBtn || !coreBtn.style || typeof coreBtn.style.setProperty !== 'function') return;
    var val = Math.max(0, Math.min(1, Number(rms) || 0));
    coreBtn.style.setProperty('--rms', val.toFixed(3));
  }
  function actualizarChipVoz(){
    if (!chipVoz) return;
    if (VOZ_LIVE) chipVoz.textContent = 'VOZ · LIVE';
    else if (ASISTENTE && EN_NAVEGADOR && typeof MediaRecorder === 'function') chipVoz.textContent = 'VOZ · PC';
    else chipVoz.textContent = 'VOZ · WEB';
  }
  actualizarChipVoz();
  if (chipAsistente && ASISTENTE) {
    chipAsistente.textContent = 'ASISTENTA · ENLAZADA';
    if (chipAsistente.classList) { chipAsistente.classList.remove('chip-standby'); chipAsistente.classList.add('chip-online'); }
  }
  if (chipStardive && STARDIVE) {
    chipStardive.textContent = 'STARDIVE · ACTIVO';
    if (chipStardive.classList) { chipStardive.classList.remove('chip-standby'); chipStardive.classList.add('chip-online'); }
  }
  if (CONECTORES && chipAsistente && !ASISTENTE) {
    chipAsistente.textContent = 'CONECTORES · LOCAL';
  }

  function actualizarReloj(){
    if (!hudReloj) return;
    try {
      var d = new Date();
      var hh = String(d.getHours()).padStart(2, '0');
      var mm = String(d.getMinutes()).padStart(2, '0');
      var ss = String(d.getSeconds()).padStart(2, '0');
      hudReloj.textContent = hh + ':' + mm + ':' + ss;
    } catch(e) {}
  }
  if (EN_NAVEGADOR) {
    actualizarReloj();
    if (typeof setInterval === 'function') setInterval(actualizarReloj, 1000);
  }

  function liberarAudioPc(){
    if (audioPcActual) {
      try { audioPcActual.pause(); } catch(e) {}
      audioPcActual = null;
    }
    if (urlAudioPcActual && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(urlAudioPcActual); } catch(e) {}
      urlAudioPcActual = null;
    }
  }
  function silenciar(){
    liberarAudioPc();
    try { speechSynthesis.cancel(); } catch(e) {}
    fijarRms(0);
  }
  function decir(texto){
    estado.textContent = texto;
    silenciar();
    if (!ttsActivo) {
      if (manosLibres && VOZ_LIVE) rearmarManosLibres();
      return;
    }
    try {
      var u = new SpeechSynthesisUtterance(texto);
      u.lang = 'es-ES';
      if (manosLibres && VOZ_LIVE) u.onend = function(){ rearmarManosLibres(); };
      speechSynthesis.speak(u);
    } catch(e) {}
  }
  function reproducirAudioPc(audio, textoRespaldo){
    if (!ttsActivo) { fijarFase('reposo'); return; }
    if (!audio || typeof Audio === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof atob !== 'function') {
      if (textoRespaldo) decir(textoRespaldo);
      return;
    }
    try {
      silenciar();
      var urlAudio = null;
      if (typeof audio === 'string' && /^data:audio\\/[a-z0-9.+-]+;base64,/i.test(audio)) {
        urlAudio = audio;
      } else if (typeof audio === 'object') {
        var b64 = typeof audio.data === 'string' ? audio.data : (typeof audio.datosBase64 === 'string' ? audio.datosBase64 : '');
        if (!b64) { if (textoRespaldo) decir(textoRespaldo); return; }
        var mime = typeof audio.mime === 'string' && audio.mime ? audio.mime :
          (audio.codec === 'mp3' ? 'audio/mpeg' : audio.codec === 'aac' ? 'audio/aac' : audio.codec === 'opus' ? 'audio/ogg' : 'audio/wav');
        var bin = atob(b64);
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        urlAudio = URL.createObjectURL(new Blob([arr], { type: mime }));
        urlAudioPcActual = urlAudio;
      }
      if (!urlAudio) { if (textoRespaldo) decir(textoRespaldo); return; }
      var rep = new Audio(urlAudio);
      audioPcActual = rep;
      fijarFase('hablando');
      rep.onended = function(){
        if (audioPcActual === rep) { liberarAudioPc(); fijarFase('reposo'); }
      };
      rep.onerror = function(){
        if (audioPcActual === rep) { liberarAudioPc(); fijarFase('reposo'); if (textoRespaldo) decir(textoRespaldo); }
      };
      var p = rep.play();
      if (p && typeof p.catch === 'function') {
        p.catch(function(){
          if (audioPcActual === rep) { liberarAudioPc(); fijarFase('reposo'); if (textoRespaldo) decir(textoRespaldo); }
        });
      }
    } catch(e) {
      fijarFase('reposo');
      if (textoRespaldo) decir(textoRespaldo);
    }
  }

  if (botonTts) {
    botonTts.onclick = function(){
      ttsActivo = !ttsActivo;
      botonTts.textContent = ttsActivo ? 'Voz ON' : 'Voz OFF';
      botonTts.setAttribute('aria-pressed', ttsActivo ? 'true' : 'false');
      if (!ttsActivo) silenciar();
    };
  }
  if (coreBtn) {
    coreBtn.onclick = function(){ hablar.click(); };
  }

  function abrirLightbox(src, alt){
    if (!lightbox || !lightboxImg) return;
    lightboxImg.src = src;
    lightboxImg.alt = alt || 'Captura ampliada';
    lightbox.hidden = false;
  }
  function cerrarLightbox(){
    if (!lightbox) return;
    lightbox.hidden = true;
    if (lightboxImg) lightboxImg.removeAttribute('src');
  }
  if (lightboxCerrar) lightboxCerrar.onclick = cerrarLightbox;
  if (lightbox) {
    lightbox.onclick = function(e){ if (e.target === lightbox) cerrarLightbox(); };
  }

  var canvasActual = null;
  function accionCanvas(panelId, actionId, canvasIdOverride){
    var eventId = 'orbit-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    var cid = canvasIdOverride || (canvasActual ? canvasActual.canvasId : 'orbit');
    fetch('/api/orbit/canvas/action?t=' + encodeURIComponent(tk), {
      method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({ canvasId: cid, panelId: panelId, actionId: actionId, eventId: eventId })
    }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); }).then(function(res){
      var d = res.d;
      if (!res.ok || (d && d.ok === false)) {
        estado.textContent = (d && typeof d.error === 'string' && d.error) || 'No he podido ejecutar esa acción.';
        return;
      }
      if (d && !d.duplicate && typeof d.url === 'string') window.open(d.url, '_blank', 'noopener,noreferrer');
      else if (canvasIdOverride) { estado.textContent = 'Acción enviada.'; consultarEstado(); }
    }).catch(function(){ estado.textContent = 'No he podido ejecutar esa acción.'; });
  }

  function formatearMarcasTiempo(texto){
    return texto.replace(/\\b(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2})?(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?)\\b/g, function(iso){
      try {
        var f = new Date(iso);
        if (!Number.isFinite(f.getTime())) return iso;
        return f.toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
      } catch(e) { return iso; }
    });
  }
  function agregarTextoHolografico(contenedor, texto){
    var limpio = formatearMarcasTiempo(String(texto || ''));
    var partes = limpio.split('(sin leer)');
    for (var i = 0; i < partes.length; i++) {
      if (i > 0) {
        var pill = document.createElement('span');
        pill.className = 'pill-unread';
        pill.textContent = 'SIN LEER';
        contenedor.appendChild(pill);
      }
      if (partes[i]) contenedor.appendChild(document.createTextNode(partes[i]));
    }
  }

  // Render A2UI: componentes de la lista cerrada de Canvas, texto plano siempre.
  function pintarComponente(d, c, panel, canvasIdOverride){
    var el;
    if (c.kind === 'heading') { el = document.createElement(c.level === 1 ? 'h3' : 'h4'); el.textContent = c.text; }
    else if (c.kind === 'text') { el = document.createElement('p'); agregarTextoHolografico(el, c.text); }
    else if (c.kind === 'badge') { el = document.createElement('span'); el.className = 'badge'; el.textContent = c.text; }
    else if (c.kind === 'metric') {
      el = document.createElement('div'); el.className = 'metric-tile';
      var lbl = document.createElement('span'); lbl.className = 'metric-lbl'; lbl.textContent = c.label;
      var val = document.createElement('strong'); val.className = 'metric-val'; val.textContent = c.value;
      el.appendChild(lbl); el.appendChild(val);
      if (c.detail) {
        var det = document.createElement('span'); det.className = 'metric-det'; det.textContent = c.detail;
        el.appendChild(det);
      }
    }
    else if (c.kind === 'list') {
      el = document.createElement(c.ordered ? 'ol' : 'ul');
      c.items.forEach(function(item){
        var li = document.createElement('li');
        agregarTextoHolografico(li, item);
        el.appendChild(li);
      });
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
      var pct = Math.max(0, Math.min(100, c.value));
      var barra = document.createElement('progress'); barra.max = 100; barra.value = pct;
      el.textContent = c.label + ' (' + Math.round(pct) + '%) ';
      el.appendChild(barra);
    }
    else if (c.kind === 'divider') { el = document.createElement('hr'); }
    else if (c.kind === 'button') {
      el = document.createElement('button'); el.type = 'button'; el.className = 'panel-accion';
      var accion = (panel.actions || []).find(function(a){ return a.id === c.actionId; });
      el.textContent = c.label || (accion && accion.label) || 'Abrir';
      el.onclick = function(){ accionCanvas(panel.id, c.actionId, canvasIdOverride); };
    }
    else return;
    d.appendChild(el);
  }

  function imagenSegura(u){
    if (typeof u === 'string') {
      if (/^data:image\\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(u)) return u;
      if (/^https?:\\/\\//i.test(u) || (u.startsWith('/') && !u.startsWith('//'))) return u;
    } else if (u && typeof u === 'object') {
      return imagenSegura(u.url || u.dataUrl || u.src);
    }
    return '';
  }
  function archivoSeguro(f){
    if (!f || typeof f !== 'object') return null;
    var nombre = typeof f.nombre === 'string' ? f.nombre : (typeof f.name === 'string' ? f.name : '');
    var url = typeof f.url === 'string' ? f.url : (typeof f.dataUrl === 'string' ? f.dataUrl : '');
    if (!nombre || !url) return null;
    if (/^data:[a-z0-9.+-]+\\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*$/i.test(url) || (url.startsWith('/') && !url.startsWith('//'))) {
      return { nombre: nombre, url: url };
    }
    return null;
  }

  function habilitarArrastrePanel(cabecera, panelEl){
    if (!cabecera || !panelEl || typeof cabecera.addEventListener !== 'function') return;
    var moviendo = null;
    cabecera.addEventListener('pointerdown', function(e){
      if (e.button && e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      moviendo = {
        id: e.pointerId,
        sx: e.clientX, sy: e.clientY,
        bx: panelEl._hudX || 0, by: panelEl._hudY || 0
      };
      panelEl.style.zIndex = String(++topZ);
      if (panelEl.classList) panelEl.classList.add('arrastrando');
      if (typeof cabecera.setPointerCapture === 'function' && e.pointerId != null) {
        try { cabecera.setPointerCapture(e.pointerId); } catch(err) {}
      }
    });
    cabecera.addEventListener('pointermove', function(e){
      if (!moviendo || (moviendo.id != null && e.pointerId !== moviendo.id)) return;
      var dx = moviendo.bx + (e.clientX - moviendo.sx);
      var dy = moviendo.by + (e.clientY - moviendo.sy);
      panelEl._hudX = dx; panelEl._hudY = dy;
      aplicarTransformPanel(panelEl);
    });
    function soltar(){
      if (!moviendo) return;
      moviendo = null;
      if (panelEl.classList) panelEl.classList.remove('arrastrando');
    }
    cabecera.addEventListener('pointerup', soltar);
    cabecera.addEventListener('pointercancel', soltar);
  }

  async function ejecutarStardive(accion, plataforma, barra){
    if (!EN_NAVEGADOR) return;
    var botones = barra ? barra.querySelectorAll('button') : [];
    for (var i = 0; i < botones.length; i++) botones[i].disabled = true;
    estado.textContent = 'Stardive (' + plataforma + '): consultando…';
    fijarFase('pensando');
    try {
      var r = await fetch('/api/orbit/stardive?t=' + encodeURIComponent(tk), {
        method: 'POST', headers: {'content-type':'application/json'},
        body: JSON.stringify({ accion: accion, plataforma: plataforma })
      });
      if (r.status === 401 || r.status === 403) {
        limpiarVista();
        decir((r.status === 401 ? 'Sesión no válida.' : 'Acceso denegado.') + ' Abre el último enlace de Orbit que muestra Asistenta.');
        return;
      }
      var d = await r.json();
      if (!r.ok || (d && 'error' in d)) {
        fijarFase('alerta');
        fallo((d && typeof d.error === 'string' && d.error) || 'No se pudo consultar Stardive.');
        return;
      }
      fijarFase('reposo');
      if (resultadoValido(d)) {
        pintar(d.paneles, d.canvas);
        decir(d.resumen);
      } else if (d && (typeof d.text === 'string' || typeof d.resumen === 'string' || Array.isArray(d.imagenes) || Array.isArray(d.images))) {
        var texto = d.resumen || d.text || 'Lectura de Stardive completada.';
        pintar([{
          id: 'movil', intent: 'movil', fuente: 'STARDIVE',
          titulo: 'Móvil · ' + (plataforma === 'android' ? 'Android' : 'iPhone'),
          lineas: Array.isArray(d.lineas) && d.lineas.length ? d.lineas : [texto],
          imagenes: d.imagenes || d.images
        }]);
        decir(texto);
      }
    } catch(e) {
      fijarFase('alerta');
      fallo('No he podido comunicarme con Stardive.');
    } finally {
      for (var j = 0; j < botones.length; j++) botones[j].disabled = false;
    }
  }

  function crearBarraStardive(d){
    var bar = document.createElement('div');
    bar.className = 'stardive-bar';
    var plat = 'iphone';
    var btnIphone = document.createElement('button'); btnIphone.type = 'button'; btnIphone.className = 'stardive-plat';
    btnIphone.textContent = 'iPhone'; btnIphone.setAttribute('aria-pressed', 'true');
    var btnAndroid = document.createElement('button'); btnAndroid.type = 'button'; btnAndroid.className = 'stardive-plat';
    btnAndroid.textContent = 'Android'; btnAndroid.setAttribute('aria-pressed', 'false');
    btnIphone.onclick = function(){ plat = 'iphone'; btnIphone.setAttribute('aria-pressed','true'); btnAndroid.setAttribute('aria-pressed','false'); };
    btnAndroid.onclick = function(){ plat = 'android'; btnAndroid.setAttribute('aria-pressed','true'); btnIphone.setAttribute('aria-pressed','false'); };
    bar.appendChild(btnIphone); bar.appendChild(btnAndroid);

    var acciones = [
      { id: 'estado', label: 'Estado' },
      { id: 'leer', label: 'Leer pantalla' },
      { id: 'captura', label: 'Ver captura' }
    ];
    acciones.forEach(function(a){
      var b = document.createElement('button'); b.type = 'button'; b.textContent = a.label;
      b.onclick = function(){ ejecutarStardive(a.id, plat, bar); };
      bar.appendChild(b);
    });
    d.appendChild(bar);
  }

  function pintarCorreo(d, filas){
    d.classList.add('panel-correo');
    var lista = document.createElement('ul');
    lista.className = 'correo-lista';
    filas.forEach(function(f){
      var li = document.createElement('li');
      li.className = f.leido ? 'correo-fila' : 'correo-fila no-leido';
      var asunto = document.createElement('span');
      asunto.className = 'correo-asunto';
      asunto.textContent = f.asunto;
      li.appendChild(asunto);
      if (!f.leido) {
        var noLeido = document.createElement('span');
        noLeido.className = 'correo-estado';
        noLeido.textContent = 'Sin leer';
        li.appendChild(noLeido);
      }
      var meta = document.createElement('span');
      meta.className = 'correo-meta';
      meta.textContent = f.remitente + (f.fecha ? ' \u00b7 ' + f.fecha : '');
      li.appendChild(meta);
      lista.appendChild(li);
    });
    d.appendChild(lista);
    var link = document.createElement('a');
    link.className = 'bandeja-link';
    link.href = 'https://mail.google.com/mail/';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Abrir Gmail';
    d.appendChild(link);
  }
  function construirPanel(p, i, canvasIdOverride){
    var d = document.createElement('section'); d.className = 'panel';
    if (p.id === 'asistente') d.id = 'panel-asistente';
    d._hudX = 0; d._hudY = 0; d._hudScale = 1;
    var cab = document.createElement('div'); cab.className = 'panel-head';
    var h = document.createElement('h2'); h.id = 'panel-' + i; h.textContent = p.titulo;
    var badge = document.createElement('span'); badge.className = 'panel-badge';
    badge.textContent = typeof p.fuente === 'string' && p.fuente.trim()
      ? p.fuente.trim().toUpperCase()
      : (p.intent === 'movil' ? 'STARDIVE' : p.intent === 'asistente' ? 'ASISTENTA' : (p.canvas ? 'A2UI' : 'CONECTOR'));
    var cerrarBtn = document.createElement('button');
    cerrarBtn.type = 'button'; cerrarBtn.className = 'panel-cerrar';
    cerrarBtn.setAttribute('aria-label', 'Cerrar panel');
    cerrarBtn.textContent = '×';
    cerrarBtn.onclick = function(){ d.remove(); };

    cab.appendChild(h); cab.appendChild(badge); cab.appendChild(cerrarBtn);
    d.setAttribute('aria-labelledby', h.id);
    d.appendChild(cab);
    habilitarArrastrePanel(cab, d);

    if (p.intent === 'correo' && Array.isArray(p.correo) && p.correo.length && p.correo.every(function(f){
      return f && typeof f.asunto === 'string' && typeof f.remitente === 'string' &&
        (f.fecha === null || typeof f.fecha === 'string') && typeof f.leido === 'boolean';
    })) {
      pintarCorreo(d, p.correo);
    } else if (p.canvas && Array.isArray(p.canvas.components)) {
      p.canvas.components.forEach(function(c){ pintarComponente(d, c, p.canvas, canvasIdOverride); });
    } else {
      p.lineas.forEach(function(l){
        var par = document.createElement('p');
        agregarTextoHolografico(par, l);
        d.appendChild(par);
      });
      if (typeof p.url === 'string' && (p.url.startsWith('https://') || p.url.startsWith('http://'))) {
        var b = document.createElement('button'); b.type = 'button'; b.className = 'panel-accion';
        b.textContent = 'Abrir ' + p.titulo;
        b.onclick = function(){ window.open(p.url, '_blank', 'noopener,noreferrer'); };
        d.appendChild(b); d.dataset.url = p.url;
      }
    }

    var imgs = Array.isArray(p.imagenes) ? p.imagenes : (Array.isArray(p.images) ? p.images : []);
    if (imgs.length) {
      var media = document.createElement('div'); media.className = 'panel-media';
      imgs.forEach(function(item, idx){
        var src = imagenSegura(item);
        if (!src) return;
        var btnImg = document.createElement('button');
        btnImg.type = 'button'; btnImg.className = 'panel-img-btn';
        btnImg.setAttribute('aria-label', 'Ampliar imagen ' + (idx + 1));
        var img = document.createElement('img');
        img.src = src; img.alt = p.titulo + ' · captura ' + (idx + 1);
        btnImg.appendChild(img);
        btnImg.onclick = function(){ abrirLightbox(src, img.alt); };
        media.appendChild(btnImg);
      });
      if (media.children.length) d.appendChild(media);
    }

    var files = Array.isArray(p.archivos) ? p.archivos : (Array.isArray(p.files) ? p.files : []);
    if (files.length) {
      var arBox = document.createElement('div'); arBox.className = 'panel-archivos';
      files.forEach(function(f){
        var seguro = archivoSeguro(f);
        if (!seguro) return;
        var a = document.createElement('a');
        a.className = 'panel-file';
        a.href = seguro.url;
        a.setAttribute('download', seguro.nombre);
        a.textContent = seguro.nombre;
        arBox.appendChild(a);
      });
      if (arBox.children.length) d.appendChild(arBox);
    }

    if (p.intent === 'movil' && STARDIVE) crearBarraStardive(d);
    return d;
  }

  function pintar(lista, canvas){
    canvasActual = canvas || null;
    var daemonEls = Array.from(paneles.querySelectorAll('[data-canvas-origen="daemon"]'));
    var fragmento = document.createDocumentFragment();
    lista.forEach(function(p, i){ fragmento.appendChild(construirPanel(p, i)); });
    daemonEls.forEach(function(el){ fragmento.appendChild(el); });
    paneles.replaceChildren(fragmento);
    paneles.scrollTop = 0;
  }

  function extraerCanvasDaemon(raw){
    if (!raw || typeof raw !== 'object') return null;
    var st = raw.state && typeof raw.state === 'object' ? raw.state : raw;
    if (!st || typeof st !== 'object') return null;
    if (st.dismissed === true) {
      return {
        canvasId: typeof st.canvasId === 'string' && st.canvasId ? st.canvasId : 'daemon',
        revision: typeof st.revision === 'number' ? st.revision : 0,
        panels: [],
        dismissed: true
      };
    }
    if (!Array.isArray(st.panels)) return null;
    return {
      canvasId: typeof st.canvasId === 'string' && st.canvasId ? st.canvasId : 'daemon',
      revision: typeof st.revision === 'number' ? st.revision : 0,
      panels: st.panels,
      dismissed: false
    };
  }

  function renderizarCanvasDaemon(rawCanvas){
    var cv = extraerCanvasDaemon(rawCanvas);
    var firma = cv ? (cv.canvasId + ':' + cv.revision + ':' + (cv.dismissed ? 'dismissed' : JSON.stringify(cv.panels))) : '';
    if (firma === ultimaFirmaCanvasDaemon) return;
    ultimaFirmaCanvasDaemon = firma;
    var previos = paneles.querySelectorAll('[data-canvas-origen="daemon"]');
    for (var i = 0; i < previos.length; i++) previos[i].remove();
    if (!cv || cv.dismissed || !cv.panels.length) return;
    var frag = document.createDocumentFragment();
    cv.panels.forEach(function(cp, idx){
      if (!cp || typeof cp !== 'object') return;
      var el = construirPanel({
        id: cp.id || ('daemon-' + idx),
        intent: 'asistente',
        fuente: 'A2UI',
        titulo: cp.title || cp.id || 'Canvas',
        lineas: [],
        canvas: cp
      }, 'daemon-' + idx, cv.canvasId);
      el.setAttribute('data-canvas-origen', 'daemon');
      el.setAttribute('data-canvas-id', cv.canvasId);
      if (cp.id) el.setAttribute('data-panel-id', cp.id);
      frag.appendChild(el);
    });
    paneles.appendChild(frag);
  }

  function terminarOrden(abortar){
    var anterior = pendiente;
    pendiente = null;
    if (anterior) {
      clearTimeout(anterior.plazo);
      if (abortar) anterior.control.abort();
    }
    streamAbort = null;
    if (cancelarStreamBtn) cancelarStreamBtn.hidden = true;
    var ps = document.getElementById('panel-asistente');
    if (ps && ps.classList) ps.classList.remove('panel-streaming');
    paneles.setAttribute('aria-busy', 'false');
    if (!llamada && !escucha && !grabacion) fijarFase('reposo');
  }
  function desactivarManosLibres(){
    if (rearmTimer) { clearTimeout(rearmTimer); rearmTimer = null; }
    manosLibres = false;
    if (manosLibresBtn) {
      manosLibresBtn.setAttribute('aria-pressed', 'false');
      manosLibresBtn.textContent = 'Manos libres';
    }
    if (coreBtn && coreBtn.classList) coreBtn.classList.remove('manos-libres');
  }
  function cerrarTodo(){
    if (streamAbort) { try { streamAbort.abort(); } catch(e) {} streamAbort = null; }
    terminarOrden(true);
    terminarEscucha(true);
    terminarGrabacion(true);
    if (llamada) terminarLlamada();
    cerrarLightbox();
    paneles.replaceChildren();
    decir('Cierro todo.');
    fijarFase('reposo');
  }
  // El navegador puede conservar el DOM al volver con Atrás. Al salir o
  // perder la sesión no dejamos ni el resultado anterior ni la orden escrita.
  function limpiarVista(){
    desactivarManosLibres();
    terminarOrden(true);
    terminarEscucha(true);
    terminarGrabacion(true);
    if (llamada) terminarLlamada();
    silenciar();
    cerrarLightbox();
    paneles.replaceChildren();
    if (aprobacionesEl) aprobacionesEl.replaceChildren();
    firmaAprobaciones = '';
    ultimaFirmaCanvasDaemon = '';
    entrada.value = '';
    estado.textContent = bienvenida;
    apagarCamara();
    fijarFase('reposo');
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

  function actualizarCuerpoStream(contenedor, texto){
    var frag = document.createDocumentFragment();
    var lineas = String(texto || '').split(/\\r?\\n/);
    for (var i = 0; i < lineas.length; i++) {
      var par = document.createElement('p');
      agregarTextoHolografico(par, lineas[i]);
      frag.appendChild(par);
    }
    contenedor.replaceChildren(frag);
  }

  async function resolverAprobacion(id, decision, cardEl){
    if (!EN_NAVEGADOR) return;
    try {
      var r = await fetch('/api/orbit/aprobar?t=' + encodeURIComponent(tk), {
        method: 'POST', headers: {'content-type':'application/json'},
        body: JSON.stringify({ id: id, decision: decision })
      });
      if (r.status === 401 || r.status === 403) {
        sesionRevocada = true;
        limpiarVista();
        decir((r.status === 401 ? 'Sesión no válida.' : 'Acceso denegado.') + ' Abre el último enlace de Orbit que muestra Asistenta.');
        return;
      }
      if (!r.ok) { decir('No se pudo enviar la decisión.'); return; }
      firmaAprobaciones = '';
      if (cardEl && cardEl.parentNode) cardEl.remove();
      decir(decision === 'deny' ? 'Aprobación denegada.' : 'Aprobación concedida.');
      consultarEstado();
    } catch(e) {
      decir('Error al enviar la aprobación.');
    }
  }

  async function preguntarAsistente(texto, actual){
    streamAbort = actual.control;
    if (cancelarStreamBtn) cancelarStreamBtn.hidden = false;
    var usarStream = typeof ReadableStream !== 'undefined';
    var respuesta = null;
    if (usarStream) {
      respuesta = await fetch('/api/orbit/chat/stream?t=' + encodeURIComponent(tk), {
        method: 'POST',
        headers: {'content-type':'application/json', accept: 'application/x-ndjson'},
        body: JSON.stringify({ texto: texto }),
        signal: actual.control.signal
      });
      if (pendiente !== actual) return;
      if (respuesta.status === 404 || respuesta.status === 405 || !respuesta.body || typeof respuesta.body.getReader !== 'function') {
        if (respuesta.body && typeof respuesta.body.cancel === 'function') { try { respuesta.body.cancel(); } catch(e) {} }
        respuesta = null;
      }
    }
    if (!respuesta) {
      respuesta = await fetch('/api/orbit/chat?t=' + encodeURIComponent(tk), {
        method: 'POST', headers: {'content-type':'application/json'},
        body: JSON.stringify({ texto: texto }), signal: actual.control.signal
      });
      if (pendiente !== actual) return;
      if (!respuesta.ok) {
        if (respuesta.status === 401 || respuesta.status === 403) {
          sesionRevocada = true;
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
      if (resultadoValido(datos)) {
        if (datos.cerrarTodo) { cerrarTodo(); return; }
        pintar(datos.paneles, datos.canvas);
        if (datos.audio) { estado.textContent = datos.resumen; reproducirAudioPc(datos.audio, datos.resumen); }
        else decir(datos.resumen);
        return;
      }
      if (datos && typeof datos === 'object' && !('error' in datos)) {
        var textoAsis = typeof datos.text === 'string' ? datos.text :
          (typeof datos.respuesta === 'string' ? datos.respuesta : (typeof datos.resumen === 'string' ? datos.resumen : ''));
        if (textoAsis.trim()) {
          pintar([{
            id: 'asistente', intent: 'asistente', fuente: 'ASISTENTA',
            titulo: 'Asistenta',
            lineas: [textoAsis],
            imagenes: datos.imagenes || datos.images,
            archivos: datos.archivos || datos.files
          }]);
          var resumenVoz = typeof datos.resumen === 'string' && datos.resumen.trim() ? datos.resumen : textoAsis;
          if (datos.audio) { estado.textContent = resumenVoz; reproducirAudioPc(datos.audio, resumenVoz); }
          else decir(resumenVoz);
          return;
        }
      }
      fallo('La respuesta de Orbit no es válida.');
      return;
    }

    if (!respuesta.ok) {
      if (respuesta.status === 401 || respuesta.status === 403) {
        sesionRevocada = true;
        limpiarVista();
        var motivoS = respuesta.status === 401 ? 'Sesión no válida.' : 'Acceso denegado.';
        decir(motivoS + ' Abre el último enlace de Orbit que muestra Asistenta.');
      } else {
        fallo('No he podido actualizar los paneles. Inténtalo de nuevo.');
      }
      return;
    }

    var panelStream = construirPanel({ id: 'asistente', intent: 'asistente', fuente: 'ASISTENTA', titulo: 'Asistenta', lineas: [] }, 'asistente');
    panelStream.id = 'panel-asistente';
    if (panelStream.classList) panelStream.classList.add('panel-streaming');
    var cuerpoStream = document.createElement('div');
    cuerpoStream.className = 'stream-cuerpo';
    panelStream.appendChild(cuerpoStream);
    pintar([], null);
    paneles.insertBefore(panelStream, paneles.firstChild);

    var reader = respuesta.body.getReader();
    var decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
    var buf = '', textoAcum = '', finalizado = false;
    function manejarLinea(linea){
      var limpia = linea.trim();
      if (!limpia || finalizado) return;
      var ev;
      try { ev = JSON.parse(limpia); } catch(e) { return; }
      if (!ev || typeof ev !== 'object') return;
      if (ev.type === 'delta' && typeof ev.delta === 'string') {
        textoAcum += ev.delta;
        actualizarCuerpoStream(cuerpoStream, textoAcum);
        estado.textContent = 'Asistenta respondiendo…';
        return;
      }
      if (ev.type === 'error') {
        finalizado = true;
        if (panelStream.classList) panelStream.classList.remove('panel-streaming');
        fijarFase('alerta');
        fallo((typeof ev.error === 'string' && ev.error) || 'No he podido hablar con Asistenta.');
        return;
      }
      if (ev.type === 'done') {
        finalizado = true;
        if (panelStream.classList) panelStream.classList.remove('panel-streaming');
        if (ev.cerrarTodo) { cerrarTodo(); return; }
        if (resultadoValido(ev)) {
          pintar(ev.paneles, ev.canvas);
          decir(ev.resumen);
        } else if (textoAcum.trim()) {
          pintar([{
            id: 'asistente', intent: 'asistente', fuente: 'ASISTENTA',
            titulo: 'Asistenta',
            lineas: textoAcum.split(/\\r?\\n/).filter(Boolean),
            imagenes: ev.imagenes || ev.images,
            archivos: ev.archivos || ev.files
          }], ev.canvas);
          decir(typeof ev.resumen === 'string' && ev.resumen.trim() ? ev.resumen : textoAcum.slice(0, 260));
        }
      }
    }

    while (!finalizado) {
      var chunk = await reader.read();
      if (pendiente !== actual) { try { reader.cancel(); } catch(e) {} return; }
      if (chunk.done) break;
      buf += decoder ? decoder.decode(chunk.value, { stream: true }) : String(chunk.value || '');
      var idx = buf.indexOf('\\n');
      while (idx >= 0) {
        manejarLinea(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
        if (finalizado) break;
        idx = buf.indexOf('\\n');
      }
    }
    if (!finalizado && buf.trim()) manejarLinea(buf);
    if (panelStream.classList) panelStream.classList.remove('panel-streaming');
  }

  async function ordenar(texto, modoForzado){
    texto = texto.trim();
    if (!texto) return;
    var primeraAprob = aprobacionesEl ? aprobacionesEl.querySelector('[data-aprobar-id]') : null;
    var decAprob = primeraAprob ? interpretarAprobacion(texto) : null;
    if (primeraAprob && decAprob) {
      var idAprob = primeraAprob.getAttribute('data-aprobar-id');
      if (idAprob) { resolverAprobacion(idAprob, decAprob, primeraAprob); return; }
    }
    if (pendiente && pendiente.texto === texto) return;
    terminarEscucha(true);
    terminarGrabacion(true);
    terminarOrden(true);
    silenciar();
    // Abortar ahorra trabajo del navegador. La identidad también protege
    // tras cada await si ya venía una respuesta o se estaba leyendo el JSON.
    var actual = { texto: texto, control: new AbortController() };
    pendiente = actual;
    paneles.setAttribute('aria-busy', 'true');
    estado.textContent = 'Consultando…';
    fijarFase('pensando');
    var modo = modoForzado || modoActual;
    var tiempoLimite = modo === 'asistenta' ? 120000 : 20000;
    actual.plazo = setTimeout(function(){
      if (pendiente !== actual) return;
      terminarOrden(true);
      fallo('La consulta tarda demasiado. Inténtalo de nuevo.');
    }, tiempoLimite);
    try {
      if (modo === 'asistenta') {
        await preguntarAsistente(texto, actual);
        return;
      }
      var respuesta = await fetch('/api/orbit/orden?t=' + encodeURIComponent(tk), {
        method: 'POST', headers: {'content-type':'application/json'},
        body: JSON.stringify({ orden: texto }), signal: actual.control.signal
      });
      if (pendiente !== actual) return;
      if (!respuesta.ok) {
        if (respuesta.status === 401 || respuesta.status === 403) {
          sesionRevocada = true;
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
      if (resultadoValido(datos)) {
        if (datos.cerrarTodo) { cerrarTodo(); return; }
        pintar(datos.paneles, datos.canvas);
        if (datos.audio) { estado.textContent = datos.resumen; reproducirAudioPc(datos.audio, datos.resumen); }
        else decir(datos.resumen);
        return;
      }
      fallo('La respuesta de Orbit no es válida.');
    } catch(e) {
      if (pendiente === actual) fallo('No he podido hablar con Asistenta en este PC.');
    } finally {
      if (pendiente === actual) terminarOrden(false);
    }
  }

  document.getElementById('enviar').onclick = function(){ ordenar(entrada.value); };
  if (cancelarStreamBtn) {
    cancelarStreamBtn.onclick = function(){
      if (streamAbort) { try { streamAbort.abort(); } catch(e) {} streamAbort = null; }
      terminarOrden(true);
      estado.textContent = 'Respuesta detenida.';
      fijarFase('reposo');
    };
  }
  entrada.addEventListener('keydown', function(e){
    if (e.key === 'Enter' && !e.repeat && !e.isComposing) ordenar(entrada.value);
  });
  document.getElementById('cerrar').onclick = cerrarTodo;
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !e.repeat && !e.isComposing) {
      if (lightbox && !lightbox.hidden) { cerrarLightbox(); return; }
      cerrarTodo();
    }
  });

  function fijarModo(nuevo){
    modoActual = nuevo;
    if (!modoOrdenBtn) return;
    var etiqueta = modoEtiquetas[nuevo] || 'Auto';
    modoOrdenBtn.textContent = etiqueta;
    modoOrdenBtn.setAttribute('aria-label', 'Modo de orden: ' + etiqueta);
    entrada.placeholder = nuevo === 'asistenta'
      ? 'Habla o escribe a Asistenta…'
      : (nuevo === 'paneles' ? 'Abrir paneles rápidos…' : '¿Qué quieres abrir?');
  }
  if (modoOrdenBtn) {
    modoOrdenBtn.onclick = function(){
      var idx = (modos.indexOf(modoActual) + 1) % modos.length;
      fijarModo(modos[idx]);
    };
  }

  var accesos = document.getElementById('accesos');
  if (accesos) {
    var chips = accesos.querySelectorAll('[data-orden]');
    for (var ci = 0; ci < chips.length; ci++) {
      chips[ci].onclick = function(){
        var cmd = this.getAttribute('data-orden') || '';
        if (!cmd) return;
        entrada.value = cmd;
        ordenar(cmd, 'auto');
      };
    }
  }
  var accesoAsistenta = document.getElementById('acceso-asistenta');
  if (accesoAsistenta) {
    accesoAsistenta.onclick = function(){
      fijarModo('asistenta');
      if (typeof entrada.focus === 'function') entrada.focus();
    };
  }
  var reordenarBtn = document.getElementById('reordenar');
  if (reordenarBtn) {
    reordenarBtn.onclick = function(){
      var lista = paneles.querySelectorAll('.panel');
      for (var i = 0; i < lista.length; i++) {
        lista[i]._hudX = 0; lista[i]._hudY = 0; lista[i]._hudScale = 1;
        aplicarTransformPanel(lista[i]);
        lista[i].style.zIndex = '';
      }
      estado.textContent = 'Paneles reordenados.';
    };
  }

  // Voz en vivo: Hablar abre /api/voz/live contra Orbit (mismo origen); el
  // puente de Orbit habla con el panel. Micrófono en PCM16 16 kHz por chunks
  // del protocolo v1; la respuesta llega en texto y audio-tts reensamblado.
  function asegurarPanelVozLive(sesion){
    if (sesion.panelLive && sesion.panelLive.isConnected) return sesion.panelLive;
    var p = construirPanel({ id: 'voz-live', intent: 'asistente', fuente: 'ASISTENTA', titulo: 'Asistenta · En vivo', lineas: [] }, 'live');
    var oigoP = document.createElement('p'); oigoP.className = 'live-oigo';
    var respP = document.createElement('p'); respP.className = 'live-resp';
    p.appendChild(oigoP); p.appendChild(respP);
    paneles.replaceChildren(p);
    sesion.panelLive = p;
    sesion.oigoP = oigoP;
    sesion.respP = respP;
    return p;
  }
  function terminarLlamada(mensaje){
    var anterior = llamada;
    llamada = null;
    hablar.textContent = 'Hablar';
    hablar.setAttribute('aria-pressed','false');
    fijarRms(0);
    if (!anterior) return;
    if (anterior.stream) anterior.stream.getTracks().forEach(function(t){ t.stop(); });
    if (anterior.ctx) { try { anterior.ctx.close(); } catch(e) {} }
    if (anterior.ws && anterior.ws.readyState <= 1) { try { anterior.ws.close(); } catch(e) {} }
    fijarFase('reposo');
    if (mensaje) estado.textContent = mensaje;
  }
  function hablarVozLive(deManosLibres){
    if (typeof WebSocket === 'undefined') { decir('WebSocket no disponible.'); return; }
    if (llamada) {
      // Segundo toque: fin de habla; la respuesta llega por el mismo socket.
      var actual = llamada;
      if (actual.grabando) {
        actual.grabando = false;
        if (actual.stream) actual.stream.getTracks().forEach(function(t){ t.stop(); });
        hablar.textContent = 'Pensando…';
        estado.textContent = 'Pensando…';
        fijarFase('pensando');
        fijarRms(0);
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
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    var ws = new WebSocket(proto + location.host + '/api/voz/live?t=' + encodeURIComponent(tk), 'asistenta.voz-live.v1');
    var sesion = { manosLibres: !!deManosLibres, ws: ws, id: id, seq: 0, grabando: false, respuesta: '', audio: [], codec: 'wav', panelLive: null };
    llamada = sesion;
    hablar.textContent = 'Conectando…';
    hablar.setAttribute('aria-pressed','true');
    estado.textContent = 'Conectando la voz en vivo…';
    fijarFase('pensando');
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
          var AudioCtx = window.AudioContext || window.webkitAudioContext;
          var ctx = new AudioCtx({ sampleRate: 16000 });
          sesion.ctx = ctx;
          var fuente = ctx.createMediaStreamSource(stream);
          var procesador = ctx.createScriptProcessor(4096, 1, 1);
          sesion.grabando = true;
          hablar.textContent = 'Parar';
          estado.textContent = 'Escuchando… pulsa Parar al terminar.';
          fijarFase('escuchando');
          procesador.onaudioprocess = function(e){
            if (llamada !== sesion || !sesion.grabando) return;
            var entradaAudio = e.inputBuffer.getChannelData(0);
            var sumSq = 0;
            for (var k = 0; k < entradaAudio.length; k++) sumSq += entradaAudio[k] * entradaAudio[k];
            fijarRms(Math.min(1, Math.sqrt(sumSq / Math.max(1, entradaAudio.length)) * 5));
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
          if (llamada === sesion) terminarLlamada('Sin acceso al micrófono. Escribe la orden.');
        }
      } else if (m.tipo === 'final') {
        entrada.value = m.texto;
        estado.textContent = '«' + m.texto + '»';
        asegurarPanelVozLive(sesion);
        if (sesion.oigoP) sesion.oigoP.textContent = 'Tú: «' + m.texto + '»';
      } else if (m.tipo === 'respuesta-texto') {
        if (m.delta) {
          sesion.respuesta += m.delta;
          estado.textContent = sesion.respuesta;
          asegurarPanelVozLive(sesion);
          if (sesion.respP) sesion.respP.textContent = sesion.respuesta;
        }
      } else if (m.tipo === 'audio-tts') {
        sesion.codec = m.codec;
        sesion.audio.push(m.datosBase64 || '');
      } else if (m.tipo === 'fin-respuesta') {
        var textoFinal = sesion.respuesta;
        var trozos = sesion.audio;
        var codec = sesion.codec;
        terminarLlamada();
        if (textoFinal) estado.textContent = textoFinal;
        if (trozos.length && ttsActivo && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
          try {
            var partes = trozos.map(function(b64){
              var bin = atob(b64); var arr = new Uint8Array(bin.length);
              for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
              return arr;
            });
            var mime = codec === 'mp3' ? 'audio/mpeg' : codec === 'aac' ? 'audio/aac' : codec === 'opus' ? 'audio/ogg' : 'audio/wav';
            var urlAudio = URL.createObjectURL(new Blob(partes, { type: mime }));
            urlAudioPcActual = urlAudio;
            var reproductor = new Audio(urlAudio);
            audioPcActual = reproductor;
            fijarFase('hablando');
            reproductor.onended = function(){ if (audioPcActual === reproductor) { liberarAudioPc(); fijarFase('reposo'); if (manosLibres && VOZ_LIVE) rearmarManosLibres(); } };
            reproductor.play();
          } catch(e) { if (textoFinal) decir(textoFinal); }
        } else if (textoFinal) { decir(textoFinal); }
        else if (manosLibres && VOZ_LIVE) { rearmarManosLibres(); }
      } else if (m.tipo === 'error') {
        terminarLlamada(m.mensaje || 'La voz en vivo ha fallado. Escribe la orden.');
      }
    };
  }

  function terminarGrabacion(abortar){
    var g = grabacion;
    grabacion = null;
    if (g) {
      g.cancelada = true;
      if (g.raf != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(g.raf);
      if (g.recorder && g.recorder.state !== 'inactive') { try { g.recorder.stop(); } catch(e) {} }
      if (g.stream) g.stream.getTracks().forEach(function(t){ t.stop(); });
      if (g.ctx) { try { g.ctx.close(); } catch(e) {} }
    }
    var pv = pendienteVoz;
    if (abortar && pv) {
      pendienteVoz = null;
      if (pv.plazo) clearTimeout(pv.plazo);
      pv.control.abort();
    }
    if (!llamada && !escucha) {
      hablar.textContent = 'Hablar';
      hablar.setAttribute('aria-pressed','false');
      fijarRms(0);
      if (!pendiente) fijarFase('reposo');
    }
  }
  async function enviarAudioVoz(blob, mime, deManosLibres){
    var actual = { manosLibres: deManosLibres, control: new AbortController() };
    pendienteVoz = actual;
    hablar.textContent = 'Pensando…';
    hablar.setAttribute('aria-pressed', 'true');
    estado.textContent = 'Procesando voz con Asistenta…';
    fijarFase('pensando');
    paneles.setAttribute('aria-busy', 'true');
    actual.plazo = setTimeout(function(){
      if (pendienteVoz !== actual) return;
      terminarGrabacion(true);
      fallo('La consulta de voz tarda demasiado.');
    }, 60000);
    try {
      var r = await fetch('/api/orbit/voz?t=' + encodeURIComponent(tk), {
        method: 'POST', headers: { 'content-type': mime || 'audio/webm' },
        body: blob, signal: actual.control.signal
      });
      if (pendienteVoz !== actual) return;
      if (!r.ok) {
        if (r.status === 401 || r.status === 403) {
          sesionRevocada = true;
          limpiarVista();
          decir((r.status === 401 ? 'Sesión no válida.' : 'Acceso denegado.') + ' Abre el último enlace de Orbit que muestra Asistenta.');
        } else {
          fallo('No he podido procesar la nota de voz.');
        }
        return;
      }
      var d = await r.json();
      if (pendienteVoz !== actual) return;
      if (d && typeof d.oido === 'string' && d.oido.trim()) entrada.value = d.oido;
      if (resultadoValido(d)) {
        if (d.cerrarTodo) { cerrarTodo(); return; }
        pintar(d.paneles, d.canvas);
        if (d.audio) { estado.textContent = d.resumen; reproducirAudioPc(d.audio, d.resumen); }
        else decir(d.resumen);
      } else if (d && typeof d === 'object' && !('error' in d)) {
        var texto = typeof d.text === 'string' ? d.text : (typeof d.respuesta === 'string' ? d.respuesta : (typeof d.resumen === 'string' ? d.resumen : ''));
        if (texto.trim()) {
          var lineas = [];
          if (typeof d.oido === 'string' && d.oido.trim()) lineas.push('Tú: «' + d.oido + '»');
          lineas.push(texto);
          pintar([{
            id: 'asistenta-voz', intent: 'asistente', fuente: 'ASISTENTA',
            titulo: 'Asistenta',
            lineas: lineas,
            imagenes: d.imagenes || d.images,
            archivos: d.archivos || d.files
          }]);
          var resumenVoz = typeof d.resumen === 'string' && d.resumen.trim() ? d.resumen : texto;
          if (d.audio) { estado.textContent = resumenVoz; reproducirAudioPc(d.audio, resumenVoz); }
          else decir(resumenVoz);
        } else {
          fallo('La respuesta de voz no es válida.');
        }
      } else {
        fallo('La respuesta de voz no es válida.');
      }
    } catch(e) {
      if (pendienteVoz === actual) fallo('No he podido hablar con Asistenta en este PC.');
    } finally {
      if (pendienteVoz === actual) {
        clearTimeout(actual.plazo);
        pendienteVoz = null;
        paneles.setAttribute('aria-busy', 'false');
        hablar.textContent = 'Hablar';
        hablar.setAttribute('aria-pressed', 'false');
        if (!audioPcActual) fijarFase('reposo');
      }
    }
  }
  async function hablarMediaRecorder(deManosLibres){
    if (grabacion) {
      var g = grabacion;
      if (!g.recorder) { terminarGrabacion(true); return; }
      if (g.raf != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(g.raf);
      if (g.ctx) { try { g.ctx.close(); } catch(e) {} }
      fijarRms(0);
      if (g.recorder && g.recorder.state !== 'inactive') { try { g.recorder.stop(); } catch(e) {} }
      return;
    }
    if (pendienteVoz) {
      terminarGrabacion(true);
      estado.textContent = 'Voz cancelada.';
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      decir('Sin acceso al micrófono. Escribe la orden.');
      return;
    }
    terminarOrden(true);
    silenciar();
    var sesionG = { manosLibres: !!deManosLibres, cancelada: false, chunks: [], stream: null, recorder: null, ctx: null, raf: null };
    grabacion = sesionG;
    hablar.textContent = 'Conectando…';
    hablar.setAttribute('aria-pressed', 'true');
    estado.textContent = 'Activando micrófono…';
    try {
      var stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (sesionG.cancelada) { stream.getTracks().forEach(function(t){ t.stop(); }); return; }
      sesionG.stream = stream;
      var mimes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
      var mimeElegido = '';
      if (typeof MediaRecorder.isTypeSupported === 'function') {
        for (var i = 0; i < mimes.length; i++) {
          if (MediaRecorder.isTypeSupported(mimes[i])) { mimeElegido = mimes[i]; break; }
        }
      }
      var rec = mimeElegido ? new MediaRecorder(stream, { mimeType: mimeElegido }) : new MediaRecorder(stream);
      sesionG.recorder = rec;
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx && typeof requestAnimationFrame === 'function') {
        try {
          var ctx = new AudioCtx();
          sesionG.ctx = ctx;
          var fuente = ctx.createMediaStreamSource(stream);
          var anal = ctx.createAnalyser();
          anal.fftSize = 256;
          fuente.connect(anal);
          var datosRms = new Uint8Array(anal.frequencyBinCount);
          var medir = function(){
            if (grabacion !== sesionG || sesionG.cancelada) return;
            anal.getByteTimeDomainData(datosRms);
            var sum = 0;
            for (var k = 0; k < datosRms.length; k++) { var v = (datosRms[k] - 128) / 128; sum += v * v; }
            fijarRms(Math.min(1, Math.sqrt(sum / datosRms.length) * 4));
            sesionG.raf = requestAnimationFrame(medir);
          };
          medir();
        } catch(e) {}
      }
      rec.ondataavailable = function(ev){ if (ev.data && ev.data.size > 0) sesionG.chunks.push(ev.data); };
      rec.onstop = function(){
        stream.getTracks().forEach(function(t){ t.stop(); });
        if (sesionG.cancelada || grabacion !== sesionG) return;
        grabacion = null;
        var tipoFinal = rec.mimeType || mimeElegido || 'audio/webm';
        var blob = new Blob(sesionG.chunks, { type: tipoFinal });
        if (!blob.size) {
          hablar.textContent = 'Hablar';
          hablar.setAttribute('aria-pressed', 'false');
          fijarFase('reposo');
          estado.textContent = 'No se detectó audio.';
          return;
        }
        enviarAudioVoz(blob, tipoFinal, sesionG.manosLibres);
      };
      rec.start(250);
      hablar.textContent = 'Parar';
      estado.textContent = 'Escuchando… pulsa Parar al terminar.';
      fijarFase('escuchando');
    } catch(e) {
      if (grabacion !== sesionG) return;
      terminarGrabacion(true);
      hablar.textContent = 'Hablar';
      hablar.setAttribute('aria-pressed', 'false');
      fijarFase('reposo');
      estado.textContent = 'Micrófono no disponible. Escribe la orden o revisa los permisos.';
    }
  }

  var Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  function terminarEscucha(abortar){
    var previa = escucha;
    escucha = null;
    hablar.textContent = 'Hablar';
    hablar.setAttribute('aria-pressed','false');
    if (!llamada && !grabacion && !pendiente && !pendienteVoz) fijarFase('reposo');
    if (abortar && previa) { try { previa.abort(); } catch(e) {} }
  }
  function iniciarDictado(continuo){
    if (!Rec) { decir('Este navegador no transcribe voz; escribe la orden o usa el dictado del teclado.'); return; }
    if (!continuo) { terminarOrden(true); silenciar(); }
    try {
      var rec = new Rec();
      escucha = rec;
      rec.lang = 'es-ES';
      rec.interimResults = false;
      if (continuo) rec.continuous = true;
      hablar.textContent = 'Parar';
      hablar.setAttribute('aria-pressed','true');
      estado.textContent = continuo ? 'Manos libres activo: di «Jarvis, ...»' : 'Escuchando…';
      fijarFase('escuchando');
      rec.onresult = function(e){
        if (escucha !== rec) return;
        var resIdx = e && e.results && e.results.length ? e.results.length - 1 : 0;
        var texto = (e.results?.[resIdx]?.[0]?.transcript || '').trim();
        if (!continuo) {
          terminarEscucha(false);
          if (!texto) { estado.textContent = 'No se detectó voz.'; rearmarManosLibres(); return; }
          entrada.value = texto;
          ordenar(texto).then(rearmarManosLibres, rearmarManosLibres);
          return;
        }
        if (!texto) return;
        var primeraAprob = aprobacionesEl ? aprobacionesEl.querySelector('[data-aprobar-id]') : null;
        if (primeraAprob && interpretarAprobacion(texto)) {
          ordenar(texto);
          return;
        }
        var mWake = WAKE_RE.exec(texto);
        if (mWake && mWake[1]) {
          var cmd = mWake[1].trim();
          entrada.value = cmd;
          ordenar(cmd);
        } else {
          estado.textContent = 'Manos libres: di «Jarvis, ...»';
        }
      };
      rec.onerror = function(e){
        if (escucha !== rec) return;
        terminarEscucha(false);
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          desactivarManosLibres();
          estado.textContent = 'Micrófono no disponible. Escribe la orden o revisa los permisos.';
          return;
        }
        if (manosLibres && !document.hidden && !sesionRevocada) {
          rearmarManosLibres();
          return;
        }
        estado.textContent = 'No te he oído bien. Prueba otra vez o escribe la orden.';
      };
      rec.onend = function(){
        if (escucha !== rec) return;
        terminarEscucha(false);
        if (manosLibres && !document.hidden && !sesionRevocada) {
          rearmarManosLibres();
          return;
        }
        estado.textContent = 'No se detectó voz.';
      };
      rec.start();
    } catch(e) {
      terminarEscucha(true);
      if (continuo) desactivarManosLibres();
      estado.textContent = 'No se pudo iniciar el dictado. Escribe la orden.';
    }
  }
  function rearmarManosLibres(){
    if (!manosLibres || document.hidden || sesionRevocada) return;
    if (rearmTimer) clearTimeout(rearmTimer);
    rearmTimer = setTimeout(function(){
      rearmTimer = null;
      if (!manosLibres || document.hidden || sesionRevocada || llamada || escucha || grabacion) return;
      if (VOZ_LIVE) { hablarVozLive(true); return; }
      if (Rec) { iniciarDictado(true); }
    }, 450);
  }
  if (manosLibresBtn) {
    manosLibresBtn.onclick = function(){
      if (document.hidden) return;
      manosLibres = !manosLibres;
      manosLibresBtn.setAttribute('aria-pressed', manosLibres ? 'true' : 'false');
      manosLibresBtn.textContent = manosLibres ? 'Manos libres ON' : 'Manos libres';
      if (coreBtn && coreBtn.classList) coreBtn.classList.toggle('manos-libres', manosLibres);
      if (manosLibres) {
        if (VOZ_LIVE) { if (!llamada) hablarVozLive(true); }
        else if (Rec) { if (!escucha) iniciarDictado(true); }
        else if (ASISTENTE && EN_NAVEGADOR && typeof MediaRecorder === 'function') { if (!grabacion && !pendienteVoz) hablarMediaRecorder(true); }
        else { desactivarManosLibres(); decir('Este navegador no admite escucha continua; usa Hablar o escribe la orden.'); }
      } else {
        if (rearmTimer) { clearTimeout(rearmTimer); rearmTimer = null; }
        if (escucha && escucha.continuous) terminarEscucha(true);
        if (llamada && llamada.manosLibres) terminarLlamada();
        if ((grabacion && grabacion.manosLibres) || (pendienteVoz && pendienteVoz.manosLibres)) {
          terminarGrabacion(true);
          paneles.setAttribute('aria-busy', 'false');
        }
        estado.textContent = 'Modo manos libres desactivado.';
      }
    };
  }
  hablar.onclick = function(){
    if (document.hidden) return;
    if (VOZ_LIVE) { hablarVozLive(); return; }
    if (ASISTENTE && EN_NAVEGADOR && typeof MediaRecorder === 'function') { hablarMediaRecorder(); return; }
    if (escucha) { terminarEscucha(true); estado.textContent = 'Dictado cancelado.'; return; }
    iniciarDictado(false);
  };

  function pintarAprobaciones(lista){
    if (!aprobacionesEl) return;
    var items = Array.isArray(lista) ? lista.filter(function(a){ return a && typeof a === 'object' && a.id != null; }) : [];
    var firma = items.map(function(a){ return String(a.id); }).join('|');
    if (firma === firmaAprobaciones) return;
    firmaAprobaciones = firma;
    if (!items.length) { aprobacionesEl.replaceChildren(); return; }
    var frag = document.createDocumentFragment();
    items.forEach(function(a){
      var card = document.createElement('div'); card.className = 'aprobacion-card';
      card.setAttribute('data-aprobar-id', String(a.id));
      var info = document.createElement('div'); info.className = 'aprobacion-info';
      var tag = document.createElement('span'); tag.className = 'aprobacion-tag'; tag.textContent = 'Gate · Aprobación requerida';
      var tit = document.createElement('p'); tit.className = 'aprobacion-titulo';
      tit.textContent = String(a.accion || a.action || a.titulo || a.title || a.descripcion || a.summary || a.tool || a.id);
      info.appendChild(tag); info.appendChild(tit);
      var detTexto = a.detalle || a.detail || a.comando || a.motivo;
      if (detTexto) {
        var det = document.createElement('p'); det.className = 'aprobacion-detalle'; det.textContent = String(detTexto);
        info.appendChild(det);
      }
      var acc = document.createElement('div'); acc.className = 'aprobacion-acciones';
      var btnSi = document.createElement('button'); btnSi.type = 'button'; btnSi.className = 'btn-aprobar-si'; btnSi.textContent = 'Permitir una vez';
      var btnNo = document.createElement('button'); btnNo.type = 'button'; btnNo.className = 'btn-aprobar-no'; btnNo.textContent = 'Denegar';
      async function decidir(aprobado){
        btnSi.disabled = true; btnNo.disabled = true;
        try {
          var r = await fetch('/api/orbit/aprobar?t=' + encodeURIComponent(tk), {
            method: 'POST', headers: {'content-type':'application/json'},
            body: JSON.stringify({ id: a.id, decision: aprobado ? 'once' : 'deny' })
          });
          if (r.status === 401 || r.status === 403) {
            sesionRevocada = true;
            limpiarVista();
            decir((r.status === 401 ? 'Sesión no válida.' : 'Acceso denegado.') + ' Abre el último enlace de Orbit que muestra Asistenta.');
            return;
          }
          if (!r.ok) { btnSi.disabled = false; btnNo.disabled = false; estado.textContent = 'No se pudo enviar la decisión.'; return; }
          firmaAprobaciones = '';
          card.remove();
          estado.textContent = aprobado ? 'Acción aprobada una vez.' : 'Acción denegada.';
          consultarEstado();
        } catch(e) {
          btnSi.disabled = false; btnNo.disabled = false;
          estado.textContent = 'Error al enviar la aprobación.';
        }
      }
      btnSi.onclick = function(){ decidir(true); };
      btnNo.onclick = function(){ decidir(false); };
      acc.appendChild(btnSi); acc.appendChild(btnNo);
      card.appendChild(info); card.appendChild(acc);
      frag.appendChild(card);
    });
    aprobacionesEl.replaceChildren(frag);
  }

  async function consultarEstado(){
    if (!EN_NAVEGADOR || sesionRevocada || document.hidden) return;
    try {
      var r = await fetch('/api/orbit/estado?t=' + encodeURIComponent(tk));
      if (r.status === 401 || r.status === 403) {
        sesionRevocada = true;
        limpiarVista();
        decir((r.status === 401 ? 'Sesión no válida.' : 'Acceso denegado.') + ' Abre el último enlace de Orbit que muestra Asistenta.');
        return;
      }
      if (!r.ok) return;
      var d = await r.json();
      if (!d || typeof d !== 'object') return;
      if (chipAsistente) {
        var asis = d.asistente;
        var modelo = typeof d.modelo === 'string' ? d.modelo :
          (typeof d.model === 'string' ? d.model :
            (asis && typeof asis === 'object' ? (asis.modelo || asis.model || '') : ''));
        var asisOn = asis === true || (asis && typeof asis === 'object' && (asis.online || asis.conectado || asis.disponible));
        if (asisOn) {
          chipAsistente.textContent = 'ASISTENTA · ONLINE' + (modelo ? ' · ' + modelo : '');
          if (chipAsistente.classList) { chipAsistente.classList.remove('chip-standby'); chipAsistente.classList.add('chip-online'); }
        } else if (asis === false || (asis && typeof asis === 'object' && asis.online === false && asis.conectado === false)) {
          chipAsistente.textContent = 'ASISTENTA · LOCAL';
          if (chipAsistente.classList) { chipAsistente.classList.remove('chip-online'); chipAsistente.classList.add('chip-standby'); }
        }
      }
      if (chipStardive) {
        var sd = d.stardive;
        var sdOn = sd === true || (sd && typeof sd === 'object' && (sd.online || sd.conectado));
        if (sdOn) {
          var listaSd = sd && typeof sd === 'object'
            ? (Array.isArray(sd.plataformas) ? sd.plataformas : (Array.isArray(sd.dispositivos) ? sd.dispositivos : []))
            : [];
          var disp = listaSd.length
            ? listaSd.map(function(p){ return p === 'iphone' ? 'iPhone' : p === 'android' ? 'Android' : String(p); }).join('/')
            : (sd && typeof sd === 'object' && sd.plataforma ? sd.plataforma : 'Conectado');
          chipStardive.textContent = 'STARDIVE · ONLINE · ' + disp;
          if (chipStardive.classList) { chipStardive.classList.remove('chip-standby'); chipStardive.classList.add('chip-online'); }
        } else if (STARDIVE) {
          chipStardive.textContent = 'STARDIVE · STANDBY';
          if (chipStardive.classList) { chipStardive.classList.remove('chip-online'); chipStardive.classList.add('chip-standby'); }
        }
      }
      pintarAprobaciones((d.asistente && Array.isArray(d.asistente.aprobaciones) ? d.asistente.aprobaciones : null) || d.aprobaciones || d.pendientes || d.approvals || []);
      if (d.asistente && d.asistente.canvas !== undefined) renderizarCanvasDaemon(d.asistente.canvas);
    } catch(e) {}
  }
  if (EN_NAVEGADOR) {
    consultarEstado();
    if (typeof setInterval === 'function') setInterval(consultarEstado, 4000);
  }

  // Canvas HUD & esqueleto de 21 puntos de MediaPipe
  var CONEXIONES_MANO = [
    [0,1],[1,2],[2,3],[3,4],
    [0,5],[5,6],[6,7],[7,8],
    [0,9],[9,10],[10,11],[11,12],
    [0,13],[13,14],[14,15],[15,16],
    [0,17],[17,18],[18,19],[19,20],
    [5,9],[9,13],[13,17]
  ];
  var ondas = [], estela = [], hoverEl = null, smoothX = null, smoothY = null, pinzaDrag = null;

  function setHoverEl(nuevo){
    if (hoverEl === nuevo) return;
    if (hoverEl && hoverEl.classList) hoverEl.classList.remove('hud-hover');
    hoverEl = nuevo;
    if (hoverEl && hoverEl.classList) hoverEl.classList.add('hud-hover');
  }
  function limpiarHudCanvas(){
    if (!hudCanvas || !hudCtx) return;
    var w = typeof innerWidth === 'number' ? innerWidth : hudCanvas.width;
    var h = typeof innerHeight === 'number' ? innerHeight : hudCanvas.height;
    hudCtx.clearRect(0, 0, w, h);
  }
  function ajustarHudCanvas(){
    if (!hudCanvas || !hudCtx || typeof innerWidth !== 'number' || typeof innerHeight !== 'number') return;
    var dpr = Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 2);
    hudCanvas.width = Math.max(1, Math.floor(innerWidth * dpr));
    hudCanvas.height = Math.max(1, Math.floor(innerHeight * dpr));
    if (typeof hudCtx.setTransform === 'function') hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (EN_NAVEGADOR && typeof window.addEventListener === 'function') {
    ajustarHudCanvas();
    window.addEventListener('resize', ajustarHudCanvas);
  }

  function dibujarHud(lm, ahora, pinza, px, py, vidW, vidH, escala, zoomInfo){
    if (!hudCtx || !hudCanvas) return;
    var vw = typeof innerWidth === 'number' ? innerWidth : 1280;
    var vh = typeof innerHeight === 'number' ? innerHeight : 720;
    hudCtx.clearRect(0, 0, vw, vh);

    // Ticks perimetrales de calibración AR cuando la cámara está activa
    hudCtx.save();
    hudCtx.strokeStyle = 'rgba(56, 242, 230, 0.28)';
    hudCtx.lineWidth = 1;
    for (var tx = 60; tx < vw - 60; tx += 48) {
      var len = tx % 96 === 0 ? 10 : 5;
      hudCtx.beginPath(); hudCtx.moveTo(tx, 6); hudCtx.lineTo(tx, 6 + len); hudCtx.stroke();
      hudCtx.beginPath(); hudCtx.moveTo(tx, vh - 6); hudCtx.lineTo(tx, vh - 6 - len); hudCtx.stroke();
    }
    for (var ty = 60; ty < vh - 60; ty += 48) {
      var leny = ty % 96 === 0 ? 10 : 5;
      hudCtx.beginPath(); hudCtx.moveTo(6, ty); hudCtx.lineTo(6 + leny, ty); hudCtx.stroke();
      hudCtx.beginPath(); hudCtx.moveTo(vw - 6, ty); hudCtx.lineTo(vw - 6 - leny, ty); hudCtx.stroke();
    }

    // Estela cometa del índice
    estela = estela.filter(function(pt){ return ahora - pt.t <= 360; });
    if (estela.length > 1) {
      for (var ei = 1; ei < estela.length; ei++) {
        var a = estela[ei - 1], b = estela[ei];
        var vida = Math.max(0, 1 - (ahora - b.t) / 360);
        hudCtx.strokeStyle = 'rgba(56, 242, 230, ' + (vida * 0.72).toFixed(3) + ')';
        hudCtx.lineWidth = 1.5 + vida * 4;
        hudCtx.beginPath(); hudCtx.moveTo(a.x, a.y); hudCtx.lineTo(b.x, b.y); hudCtx.stroke();
      }
    }

    // Ondas doradas de pinza-clic
    ondas = ondas.filter(function(o){
      o.r += 2.6;
      o.alpha *= 0.91;
      if (o.alpha < 0.03) return false;
      hudCtx.strokeStyle = 'rgba(251, 191, 36, ' + o.alpha.toFixed(3) + ')';
      hudCtx.lineWidth = 2.2;
      hudCtx.beginPath(); hudCtx.arc(o.x, o.y, o.r, 0, Math.PI * 2); hudCtx.stroke();
      return true;
    });

    // Esqueleto de mano de 21 puntos + arco de proximidad de pinza
    if (lm && lm.length >= 21) {
      var pts = [];
      for (var i = 0; i < 21; i++) {
        var p = lm[i];
        pts.push(p ? {
          x: vw / 2 + ((1 - p.x) - 0.5) * vidW * escala,
          y: vh / 2 + (p.y - 0.5) * vidH * escala
        } : null);
      }
      hudCtx.shadowColor = '#38f2e6';
      hudCtx.shadowBlur = 10;
      hudCtx.strokeStyle = 'rgba(56, 242, 230, 0.78)';
      hudCtx.lineWidth = 1.8;
      for (var c = 0; c < CONEXIONES_MANO.length; c++) {
        var par = CONEXIONES_MANO[c];
        var pA = pts[par[0]], pB = pts[par[1]];
        if (!pA || !pB) continue;
        hudCtx.beginPath(); hudCtx.moveTo(pA.x, pA.y); hudCtx.lineTo(pB.x, pB.y); hudCtx.stroke();
      }
      for (var j = 0; j < pts.length; j++) {
        var pj = pts[j];
        if (!pj) continue;
        var esPunta = j === 4 || j === 8;
        hudCtx.fillStyle = esPunta ? (pinza ? '#fbbf24' : '#ffffff') : '#38f2e6';
        hudCtx.beginPath(); hudCtx.arc(pj.x, pj.y, esPunta ? 4.5 : 2.8, 0, Math.PI * 2); hudCtx.fill();
      }
      if (pts[4] && pts[8]) {
        var dist = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y);
        if (dist < 0.14) {
          var mx = (pts[4].x + pts[8].x) / 2, my = (pts[4].y + pts[8].y) / 2;
          var prox = Math.max(0, Math.min(1, 1 - (dist - 0.03) / 0.11));
          hudCtx.strokeStyle = pinza ? 'rgba(251, 191, 36, 0.95)' : 'rgba(56, 242, 230, ' + (0.35 + prox * 0.55).toFixed(2) + ')';
          hudCtx.lineWidth = 2;
          hudCtx.beginPath();
          hudCtx.arc(mx, my, 10 + (1 - prox) * 14, -Math.PI * 0.3, Math.PI * (0.3 + prox * 1.4));
          hudCtx.stroke();
        }
      }
      if (px != null && py != null) {
        hudCtx.strokeStyle = 'rgba(14, 165, 233, 0.35)';
        hudCtx.lineWidth = 1;
        hudCtx.beginPath(); hudCtx.arc(px, py, 26, 0, Math.PI * 2); hudCtx.stroke();
      }
    }
    if (zoomInfo) {
      hudCtx.strokeStyle = 'rgba(56, 242, 230, 0.92)';
      hudCtx.lineWidth = 2.5;
      hudCtx.beginPath();
      hudCtx.moveTo(zoomInfo.x1, zoomInfo.y1);
      hudCtx.lineTo(zoomInfo.x2, zoomInfo.y2);
      hudCtx.stroke();
      hudCtx.fillStyle = '#38f2e6';
      hudCtx.beginPath(); hudCtx.arc(zoomInfo.x1, zoomInfo.y1, 6, 0, Math.PI * 2); hudCtx.fill();
      hudCtx.beginPath(); hudCtx.arc(zoomInfo.x2, zoomInfo.y2, 6, 0, Math.PI * 2); hudCtx.fill();
      var zmx = (zoomInfo.x1 + zoomInfo.x2) / 2, zmy = (zoomInfo.y1 + zoomInfo.y2) / 2;
      hudCtx.font = '700 13px ui-monospace, Consolas, monospace';
      hudCtx.fillStyle = '#e6f6ff';
      hudCtx.fillText(zoomInfo.ratio.toFixed(2) + 'x', zmx + 8, zmy - 8);
    }
    hudCtx.restore();
  }

  // La captura y la descarga del detector empiezan únicamente al pulsar el botón.
  function apagarCamara(mensaje){
    var anterior = camara;
    camara = null;
    cursor.style.display = 'none';
    if (cursor.classList) cursor.classList.remove('pinzando');
    setHoverEl(null);
    pinzaDrag = null;
    zoomBimanual = null;
    smoothX = null; smoothY = null;
    ondas = []; estela = [];
    limpiarHudCanvas();
    botonCamara.textContent = 'Activar cámara';
    botonCamara.setAttribute('aria-pressed','false');
    estadoCamara.textContent = mensaje || '';
    video.hidden = true;
    if (!anterior) return;
    if (anterior.frame != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(anterior.frame);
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
      video.hidden = false;
      botonCamara.textContent = 'Apagar cámara';
      botonCamara.setAttribute('aria-pressed','true');
      estadoCamara.textContent = 'Cámara activa. Preparando gestos…';
      manos(actual);
    } catch(e) {
      if (camara === actual) apagarCamara('Sin acceso a la cámara. Puedes seguir escribiendo.');
    }
  };
  document.addEventListener('visibilitychange', function(){
    if (document.hidden) {
      desactivarManosLibres();
      if (escucha) {
        terminarEscucha(true);
        estado.textContent = 'Dictado cancelado al ocultar esta pestaña.';
      }
      if (grabacion || pendienteVoz) {
        terminarGrabacion(true);
        estado.textContent = 'Dictado cancelado al ocultar esta pestaña.';
      }
      if (camara) apagarCamara('Cámara apagada al ocultar esta pestaña.');
    } else if (EN_NAVEGADOR && !sesionRevocada) {
      consultarEstado();
    }
  });
  window.addEventListener('pagehide', limpiarVista);

  async function manos(actual){
    try {
      var v = await import('/mediapipe/vision_bundle.mjs');
      if (camara !== actual) return;
      var fileset = await v.FilesetResolver.forVisionTasks('/mediapipe/wasm');
      if (camara !== actual) return;
      var detector;
      try {
        detector = await v.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: '/mediapipe/hand_landmarker.task' },
          runningMode: 'VIDEO', numHands: 2
        });
      } catch(errOpt) {
        detector = await v.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: '/mediapipe/hand_landmarker.task' },
          runningMode: 'VIDEO', numHands: 1
        });
      }
      if (camara !== actual) { detector.close(); return; }
      actual.detector = detector;
      estadoCamara.textContent = 'Pinza para pulsar o arrastrar paneles. Barrido para cerrar todo.';
    } catch(e) {
      if (camara === actual) estadoCamara.textContent = 'Cámara activa sin gestos (MediaPipe local no disponible). Usa el ratón o el teclado.';
      return;
    }
    var pinzando = false, historial = [], ultimoBarrido = -Infinity, ultimoFrame = -1;
    function frame(){
      if (camara !== actual || typeof requestAnimationFrame !== 'function') return;
      actual.frame = requestAnimationFrame(frame);
      if (video.readyState < 2 || video.currentTime === ultimoFrame) return;
      ultimoFrame = video.currentTime;
      try {
        var ahora = typeof performance !== 'undefined' ? performance.now() : Date.now();
        var r = detector.detectForVideo(video, ahora);
        var manosArr = Array.isArray(r.landmarks) ? r.landmarks : [];
        var lm = manosArr[0];
        var vw = typeof innerWidth === 'number' ? innerWidth : 1280;
        var vh = typeof innerHeight === 'number' ? innerHeight : 720;
        var vidW = video.videoWidth || vw;
        var vidH = video.videoHeight || vh;
        var escala = Math.max(vw / vidW, vh / vidH);
        if (!lm || !lm[4] || !lm[8]) {
          cursor.style.display = 'none';
          if (cursor.classList) cursor.classList.remove('pinzando');
          setHoverEl(null);
          pinzando = false;
          if (pinzaDrag && pinzaDrag.panel.classList) pinzaDrag.panel.classList.remove('arrastrando');
          pinzaDrag = null;
          zoomBimanual = null;
          smoothX = null; smoothY = null;
          historial = [];
          dibujarHud(null, ahora, false, null, null, vidW, vidH, escala, null);
          return;
        }
        var x = 1 - lm[8].x, y = lm[8].y;
        // El vídeo está en espejo y recortado con object-fit: cover.
        var rawPx = vw / 2 + (x - 0.5) * vidW * escala;
        var rawPy = vh / 2 + (y - 0.5) * vidH * escala;
        smoothX = smoothX == null ? rawPx : smoothX + 0.42 * (rawPx - smoothX);
        smoothY = smoothY == null ? rawPy : smoothY + 0.42 * (rawPy - smoothY);
        var px = smoothX, py = smoothY;

        cursor.style.display = 'block';
        cursor.style.left = px + 'px';
        cursor.style.top = py + 'px';

        var pinza = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y) < 0.045;
        if (cursor.classList) cursor.classList.toggle('pinzando', pinza);

        // Zoom bimanual cuando ambas manos están en pinza.
        var zoomInfo = null;
        var lm2 = manosArr[1];
        if (manosArr.length >= 2 && lm2 && lm2[4] && lm2[8]) {
          var pinza2 = Math.hypot(lm2[4].x - lm2[8].x, lm2[4].y - lm2[8].y) < 0.045;
          if (pinza && pinza2) {
            var cx1 = vw / 2 + ((1 - (lm[4].x + lm[8].x) / 2) - 0.5) * vidW * escala;
            var cy1 = vh / 2 + (((lm[4].y + lm[8].y) / 2) - 0.5) * vidH * escala;
            var cx2 = vw / 2 + ((1 - (lm2[4].x + lm2[8].x) / 2) - 0.5) * vidW * escala;
            var cy2 = vh / 2 + (((lm2[4].y + lm2[8].y) / 2) - 0.5) * vidH * escala;
            var distBim = Math.hypot(cx2 - cx1, cy2 - cy1);
            if (!zoomBimanual && distBim > 10) {
              var elMid = typeof document.elementFromPoint === 'function' ? document.elementFromPoint((cx1 + cx2) / 2, (cy1 + cy2) / 2) : null;
              var panelZoom = (hoverEl && hoverEl.closest && hoverEl.closest('.panel')) ||
                (elMid && elMid.closest && elMid.closest('.panel')) ||
                paneles.querySelector('.panel');
              if (panelZoom) {
                zoomBimanual = { baseDist: distBim, baseScale: panelZoom._hudScale || 1, panel: panelZoom };
              }
            }
            if (zoomBimanual && zoomBimanual.panel) {
              var nuevoScale = Math.max(0.7, Math.min(1.65, zoomBimanual.baseScale * (distBim / Math.max(10, zoomBimanual.baseDist))));
              zoomBimanual.panel._hudScale = nuevoScale;
              aplicarTransformPanel(zoomBimanual.panel);
              zoomInfo = { x1: cx1, y1: cy1, x2: cx2, y2: cy2, ratio: nuevoScale };
            }
            if (pinzaDrag && pinzaDrag.panel.classList) pinzaDrag.panel.classList.remove('arrastrando');
            pinzaDrag = null;
            pinzando = true;
            historial = [];
            dibujarHud(lm, ahora, true, px, py, vidW, vidH, escala, zoomInfo);
            return;
          }
        }
        zoomBimanual = null;

        var el = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(px, py) : null;
        var objetivo = el && el.closest ? el.closest('button, a, summary, input, .panel-head, [role="button"]') : el;
        setHoverEl(objetivo);

        if (pinza && !pinzando) {
          ondas.push({ x: px, y: py, r: 8, alpha: 0.95 });
          var cabDrag = el && el.closest ? el.closest('.panel-head') : null;
          var btnDentro = el && el.closest ? el.closest('button') : null;
          if (cabDrag && !btnDentro) {
            var panelDrag = cabDrag.closest('.panel');
            if (panelDrag) {
              pinzaDrag = {
                panel: panelDrag, startPx: px, startPy: py,
                baseX: panelDrag._hudX || 0, baseY: panelDrag._hudY || 0
              };
              panelDrag.style.zIndex = String(++topZ);
              if (panelDrag.classList) panelDrag.classList.add('arrastrando');
            }
          } else {
            var clickable = (el && el.closest && el.closest('button, a, summary, input, [role="button"]')) || el;
            if (clickable && typeof clickable.click === 'function') clickable.click();
          }
        }
        if (pinza && pinzaDrag) {
          var dx = pinzaDrag.baseX + (px - pinzaDrag.startPx);
          var dy = pinzaDrag.baseY + (py - pinzaDrag.startPy);
          pinzaDrag.panel._hudX = dx;
          pinzaDrag.panel._hudY = dy;
          aplicarTransformPanel(pinzaDrag.panel);
        }
        if (!pinza && pinzaDrag) {
          if (pinzaDrag.panel.classList) pinzaDrag.panel.classList.remove('arrastrando');
          pinzaDrag = null;
        }

        pinzando = pinza;
        if (!pinza) estela.push({ x: px, y: py, t: ahora });
        dibujarHud(lm, ahora, pinza, px, py, vidW, vidH, escala, null);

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
