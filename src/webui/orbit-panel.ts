/**
 * Panel espacial Orbit integrado en la WebUI de Asistenta.
 *
 * Expone un builder puro (`buildOrbitPanelSnapshot`) para `/api/orbit` y una
 * página HTML5 completa (`renderOrbitPanelPage`) 100% CSP-safe (sin CDNs,
 * sin `innerHTML` ni `eval`, token solo por `#paToken=` o `localStorage`).
 */

import { scrubLogText } from '../log.js';
import { sliceSafe } from '../text.js';
import {
  type AvatarConfig,
  avatarConfig,
  avatarSvg,
  escapeHtml,
  renderAvatarScript,
} from './avatar.js';
import {
  buildSubagentesSnapshot,
  type SubagentesSnapshot,
  type SubagenteVista,
} from './subagentes.js';

export interface OrbitPanelDeps {
  estado?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  tareas?: () => Promise<unknown[]> | unknown[];
  subagentes?: () => Promise<SubagenteVista[]> | SubagenteVista[];
  approvals?: () => Promise<unknown[]> | unknown[];
}

export interface OrbitPanelSnapshot {
  actualizadoEn: number;
  estado: Record<string, unknown>;
  tareas: unknown[];
  subagentes: SubagentesSnapshot;
  approvals: unknown[];
  rutas: { panel: string; voz: string; llamar: string; app: string };
}

const RUTAS_ORBIT = {
  panel: '/',
  voz: '/voz',
  llamar: '/voz?llamar=1',
  app: '/app',
} as const;

const CLAVES_SENSIBLES =
  /^(?:password|passwd|passphrase|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|clave|contrase(?:ñ|n)a)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanearRutasYSecretos(texto: string): string {
  return scrubLogText(texto)
    .replace(/\\\\[A-Za-z0-9._-]+\\[^\s"'`<>]*/g, '[ruta]')
    .replace(/\b[A-Za-z]:(?:\\|\/)[^\s"'`<>]*/g, '[ruta]')
    .replace(
      /(^|[\s"'`(=:])\/(?:Users|home|root|var|etc|tmp|private|mnt|media|srv)\/[^\s"'`<>]*/g,
      '$1[ruta]',
    )
    .replace(/(^|[\s"'`(=:])~\/[^\s"'`<>]*/g, '$1[ruta]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?\b/g, '[redacted]');
}

function sanearTexto(valor: string, maxLen = 500): string {
  const limpio = sanearRutasYSecretos(valor)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!limpio) return '';
  if (limpio.length <= maxLen) return limpio;
  const recorte = sliceSafe(limpio, Math.max(1, maxLen - 1)).trimEnd();
  return `${recorte}…`;
}

function sanearValor(valor: unknown, vistos: WeakSet<object>, profundidad = 0): unknown {
  if (typeof valor === 'string') return sanearTexto(valor);
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  if (typeof valor === 'boolean' || valor === null || valor === undefined) return valor;
  if (typeof valor !== 'object') return String(valor);
  if (valor instanceof Date) return Number.isFinite(valor.getTime()) ? valor.toISOString() : null;
  if (profundidad >= 6) return '…';
  if (vistos.has(valor)) return '[circular]';
  vistos.add(valor);
  try {
    if (Array.isArray(valor)) {
      return valor.slice(0, 100).map((item) => sanearValor(item, vistos, profundidad + 1));
    }
    const salida: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valor)) {
      const claveLimpia = sanearTexto(k, 120);
      if (!claveLimpia) continue;
      if (CLAVES_SENSIBLES.test(claveLimpia)) {
        salida[claveLimpia] = '[redacted]';
      } else {
        salida[claveLimpia] = sanearValor(v, vistos, profundidad + 1);
      }
    }
    return salida;
  } finally {
    vistos.delete(valor);
  }
}

async function ejecutarSeguro<T>(fn: (() => Promise<T> | T) | undefined, fallback: T): Promise<T> {
  if (typeof fn !== 'function') return fallback;
  try {
    const res = await fn();
    return res ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Construye el snapshot consolidado para `/api/orbit`, tolerando fallos
 * parciales de cualquiera de los callbacks y saneando secretos/rutas privadas.
 */
export async function buildOrbitPanelSnapshot(
  deps: OrbitPanelDeps = {},
): Promise<OrbitPanelSnapshot> {
  const actualizadoEn = Date.now();
  const [estadoRaw, tareasRaw, subagentesRaw, approvalsRaw] = await Promise.all([
    ejecutarSeguro<unknown>(deps.estado, {}),
    ejecutarSeguro<unknown>(deps.tareas, []),
    ejecutarSeguro<unknown>(deps.subagentes, []),
    ejecutarSeguro<unknown>(deps.approvals, []),
  ]);

  const estadoSaneado = isRecord(estadoRaw)
    ? (sanearValor(estadoRaw, new WeakSet()) as Record<string, unknown>)
    : {};
  const tareasSaneadas = Array.isArray(tareasRaw)
    ? (sanearValor(tareasRaw, new WeakSet()) as unknown[])
    : [];
  const approvalsSaneadas = Array.isArray(approvalsRaw)
    ? (sanearValor(approvalsRaw, new WeakSet()) as unknown[])
    : [];
  const subagentesLista = Array.isArray(subagentesRaw)
    ? subagentesRaw.filter((x): x is SubagenteVista => isRecord(x))
    : [];

  return {
    actualizadoEn,
    estado: estadoSaneado,
    tareas: tareasSaneadas,
    subagentes: buildSubagentesSnapshot(subagentesLista, actualizadoEn),
    approvals: approvalsSaneadas,
    rutas: { ...RUTAS_ORBIT },
  };
}

function iconDataUri(cfg: AvatarConfig): string {
  return `data:image/svg+xml,${encodeURIComponent(avatarSvg(cfg))}`;
}

/**
 * Devuelve la página HTML5 completa del panel Orbit integrado en WebUI.
 */
export function renderOrbitPanelPage(cfg: AvatarConfig = avatarConfig()): string {
  const nombre = escapeHtml(cfg.nombre);
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="${cfg.fondo}" />
  <meta name="description" content="Orbit de ${nombre}: núcleo en vivo, chat, subagentes, aprobaciones y estado." />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="${nombre}" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <title>${nombre} · Orbit</title>
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="icon" type="image/svg+xml" href="${iconDataUri(cfg)}" />
  <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="/icon-180.png" />
  <style>
    :root {
      color-scheme: dark;
      --fondo: #070b12;
      --panel: #0e1624;
      --panel-2: #0a111c;
      --borde: #1e2d42;
      --texto: #e6edf3;
      --suave: #93a7bd;
      --acento: #5eead4;
      --acento-2: #7dd3fc;
      --ok: #4ade80;
      --mal: #f87171;
      --aviso: #fecaca;
      --ambar: #fbbf24;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; min-height: 100%; }
    body {
      background:
        radial-gradient(920px 540px at 50% -8%, rgba(16, 56, 78, 0.55) 0%, transparent 62%),
        radial-gradient(700px 420px at 88% 18%, rgba(45, 212, 191, 0.08) 0%, transparent 60%),
        radial-gradient(640px 420px at 12% 76%, rgba(56, 189, 248, 0.08) 0%, transparent 62%),
        var(--fondo);
      background-attachment: fixed;
      color: var(--texto);
      font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      padding: clamp(12px, 2.6vw, 26px);
    }
    a { color: var(--acento-2); }
    .skip {
      position: absolute;
      left: -9999px;
      top: 0;
      background: var(--panel);
      border: 1px solid var(--acento);
      border-radius: 10px;
      padding: 8px 12px;
      z-index: 30;
    }
    .skip:focus { left: 16px; top: 16px; color: var(--texto); }
    .cabecera {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px 16px;
      max-width: 1280px;
      margin: 0 auto 18px;
      padding: 12px 16px;
      border: 1px solid var(--borde);
      border-radius: 18px;
      background: rgba(11, 18, 30, 0.88);
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.35);
    }
    .marca {
      display: flex;
      align-items: center;
      gap: 12px;
      text-decoration: none;
      color: var(--texto);
    }
    .marca-avatar {
      width: 42px;
      height: 42px;
      border-radius: 13px;
      display: grid;
      place-items: center;
      font-weight: 750;
      font-size: 19px;
      color: var(--avatar-color, var(--acento));
      border: 1px solid var(--avatar-color, #274a5d);
      background: #0d1b29;
      box-shadow: 0 0 18px rgba(94, 234, 212, 0.16);
    }
    .marca h1 {
      margin: 0;
      font-size: 19px;
      letter-spacing: -0.01em;
    }
    .subtitulo {
      margin: 1px 0 0;
      color: var(--suave);
      font-size: 13px;
    }
    .navegacion {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .nav-enlace {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 38px;
      padding: 7px 13px;
      border-radius: 11px;
      border: 1px solid var(--borde);
      background: var(--panel-2);
      color: var(--texto);
      text-decoration: none;
      font-size: 14px;
      font-weight: 600;
      transition: border-color 140ms ease, background 140ms ease, transform 140ms ease;
    }
    .nav-enlace:hover {
      border-color: var(--acento);
      background: #122436;
    }
    .nav-enlace.destacado {
      border-color: rgba(94, 234, 212, 0.55);
      background: linear-gradient(135deg, rgba(16, 62, 68, 0.85), rgba(14, 34, 52, 0.9));
      color: #ccfbf1;
    }
    .acciones-cabecera {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--borde);
      background: #121c2c;
      color: var(--suave);
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }
    .chip.ok { color: var(--ok); border-color: #1d4f35; background: #0f241a; }
    .chip.aviso { color: var(--ambar); border-color: #6b4f1d; background: #241b0c; }
    .chip.mal { color: var(--mal); border-color: #5b2424; background: #241111; }
    .chip.acento { color: var(--acento); border-color: #1f4f59; background: #0d262e; }
    button {
      font: inherit;
      color: var(--texto);
      background: #152436;
      border: 1px solid #29415a;
      border-radius: 10px;
      padding: 8px 13px;
      cursor: pointer;
      transition: border-color 120ms ease, background 120ms ease;
    }
    button:hover:not(:disabled) { border-color: var(--acento); background: #1a3047; }
    button:disabled { opacity: 0.55; cursor: progress; }
    button.mini { padding: 5px 10px; font-size: 13px; background: #0e1926; color: var(--suave); }
    button.mini:hover:not(:disabled) { color: var(--texto); }
    button.primario {
      background: var(--acento);
      border-color: var(--acento);
      color: #04252a;
      font-weight: 700;
    }
    button.primario:hover:not(:disabled) { background: #7af0df; }
    button.peligro {
      border-color: #5b2424;
      background: #241111;
      color: var(--mal);
    }
    button.peligro:hover:not(:disabled) { border-color: var(--mal); background: #341616; }
    button:focus-visible, a:focus-visible, input:focus-visible, textarea:focus-visible {
      outline: 2px solid var(--acento);
      outline-offset: 2px;
    }
    .contenedor {
      max-width: 1280px;
      margin: 0 auto;
      display: grid;
      gap: 16px;
    }
    .aviso {
      margin: 0;
      padding: 11px 14px;
      border: 1px solid #7f1d1d;
      border-radius: 14px;
      background: #2a1215;
      color: var(--aviso);
    }
    .aviso[hidden], [hidden] { display: none !important; }
    .token-box {
      display: grid;
      gap: 8px;
      padding: 14px 16px;
      border: 1px solid #264860;
      border-radius: 16px;
      background: var(--panel);
    }
    .token-fila {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .token-box input {
      flex: 1 1 240px;
      min-width: 0;
      font: inherit;
      color: var(--texto);
      background: var(--panel-2);
      border: 1px solid var(--borde);
      border-radius: 10px;
      padding: 9px 12px;
    }
    /* Núcleo Orbit central */
    .nucleo-panel {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
      gap: 18px;
      padding: 18px 20px;
      border: 1px solid rgba(94, 234, 212, 0.28);
      border-radius: 20px;
      background:
        radial-gradient(480px 220px at 14% 50%, rgba(94, 234, 212, 0.1), transparent 70%),
        linear-gradient(180deg, rgba(16, 26, 42, 0.96), rgba(10, 16, 27, 0.96));
      box-shadow: 0 18px 46px rgba(0, 0, 0, 0.4);
    }
    .orbita-visual {
      position: relative;
      width: 112px;
      height: 112px;
      display: grid;
      place-items: center;
      flex: none;
    }
    .orbita-anillo {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      border: 1px dashed rgba(94, 234, 212, 0.36);
      animation: girar-orbita 18s linear infinite;
    }
    .orbita-anillo.interior {
      inset: 14px;
      border-style: solid;
      border-color: rgba(125, 211, 252, 0.28) transparent rgba(94, 234, 212, 0.5) transparent;
      animation-duration: 9s;
      animation-direction: reverse;
    }
    .orbita-centro {
      width: 58px;
      height: 58px;
      border-radius: 50%;
      border: 1px solid rgba(94, 234, 212, 0.6);
      background: radial-gradient(circle at 35% 30%, #2dd4bf, #0b3948 70%);
      box-shadow: 0 0 26px rgba(94, 234, 212, 0.38);
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 18px;
      color: #ecfeff;
      cursor: pointer;
    }
    .nucleo-panel[data-estado="pensando"] .orbita-centro {
      background: radial-gradient(circle at 35% 30%, #fbbf24, #78350f 70%);
      box-shadow: 0 0 28px rgba(251, 191, 36, 0.45);
    }
    .nucleo-panel[data-estado="pendiente"] .orbita-centro {
      background: radial-gradient(circle at 35% 30%, #38bdf8, #1e3a8a 70%);
      box-shadow: 0 0 28px rgba(56, 189, 248, 0.45);
    }
    .nucleo-panel[data-estado="error"] .orbita-centro,
    .nucleo-panel[data-estado="sin-token"] .orbita-centro {
      background: radial-gradient(circle at 35% 30%, #f87171, #7f1d1d 70%);
      box-shadow: 0 0 24px rgba(248, 113, 113, 0.4);
    }
    @keyframes girar-orbita {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    @media (prefers-reduced-motion: reduce) {
      .orbita-anillo { animation: none; }
    }
    .nucleo-info h2 {
      margin: 0 0 4px;
      font-size: 18px;
      letter-spacing: -0.01em;
    }
    .nucleo-info p {
      margin: 0 0 10px;
      color: var(--suave);
      font-size: 14px;
    }
    .metricas {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .nucleo-acciones {
      display: flex;
      flex-direction: column;
      gap: 8px;
      align-items: stretch;
    }
    .rejilla {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      align-items: start;
    }
    .tarjeta {
      display: flex;
      flex-direction: column;
      min-width: 0;
      border: 1px solid var(--borde);
      border-radius: 18px;
      background: linear-gradient(180deg, #101928 0%, var(--panel) 100%);
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.34);
      overflow: hidden;
    }
    .tarjeta.ancha { grid-column: 1 / -1; }
    .tarjeta-cabecera {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      padding: 13px 16px;
      border-bottom: 1px solid var(--borde);
      background: rgba(9, 15, 25, 0.9);
    }
    .tarjeta-cabecera h2 {
      margin: 0;
      font-size: 13px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--acento);
    }
    .tarjeta-cuerpo {
      padding: 15px 16px;
      max-height: 52vh;
      overflow: auto;
      scrollbar-color: #29415a transparent;
    }
    .muted { color: var(--suave); }
    .chat-form {
      display: grid;
      gap: 10px;
      margin-bottom: 12px;
    }
    .chat-form textarea {
      width: 100%;
      min-height: 76px;
      resize: vertical;
      font: inherit;
      color: var(--texto);
      background: var(--panel-2);
      border: 1px solid var(--borde);
      border-radius: 12px;
      padding: 10px 12px;
    }
    .chat-acciones {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chat-log {
      display: grid;
      gap: 10px;
    }
    .turno {
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid var(--borde);
      background: var(--panel-2);
    }
    .turno.yo {
      border-color: #245066;
      background: #102334;
      margin-left: 10%;
    }
    .turno.asistente {
      margin-right: 8%;
    }
    .turno .quien {
      margin: 0 0 4px;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--suave);
    }
    .turno .texto {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .turno.fallo .texto { color: var(--mal); }
    .capturas { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .captura { max-width: 240px; max-height: 180px; border-radius: 10px; border: 1px solid var(--borde); }
    .archivos { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .archivo {
      display: inline-block;
      padding: 5px 10px;
      border-radius: 8px;
      border: 1px solid var(--borde);
      background: #112030;
      font-size: 13px;
      text-decoration: none;
    }
    .lista-tarjetas {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 10px;
    }
    .item-card {
      border: 1px solid var(--borde);
      border-radius: 13px;
      padding: 11px 13px;
      background: var(--panel-2);
      display: grid;
      gap: 7px;
    }
    .item-fila {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .item-titulo {
      margin: 0;
      font-size: 14px;
      font-weight: 650;
      word-break: break-word;
    }
    .item-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      color: var(--suave);
    }
    .botones-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .estado-grid {
      margin: 0;
      display: grid;
      grid-template-columns: minmax(110px, auto) minmax(0, 1fr);
      gap: 6px 12px;
      font-size: 14px;
    }
    .estado-grid dt { color: var(--suave); }
    .estado-grid dd { margin: 0; word-break: break-word; }
    @media (max-width: 820px) {
      .nucleo-panel { grid-template-columns: 1fr; justify-items: start; }
      .nucleo-acciones { width: 100%; flex-direction: row; flex-wrap: wrap; }
      .rejilla { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <a class="skip" href="#contenido">Saltar al contenido</a>
  <header class="cabecera">
    <a class="marca" href="/orbit">
      <div class="marca-avatar" data-avatar="true">${escapeHtml(cfg.inicial)}</div>
      <div>
        <h1><span data-avatar-nombre="true">${nombre}</span> · Orbit</h1>
        <p class="subtitulo">Centro espacial en vivo</p>
      </div>
    </a>
    <nav class="navegacion" aria-label="Vistas del panel">
      <a class="nav-enlace" href="/">Panel clásico</a>
      <a class="nav-enlace destacado" href="/voz?llamar=1">Llamar en vivo</a>
      <a class="nav-enlace" href="/app">Control UI /app</a>
    </nav>
    <div class="acciones-cabecera">
      <span id="conexion-chip" class="chip">Conectando…</span>
      <span id="actualizado" class="chip">—</span>
      <button id="refrescar-todo" class="mini" type="button">Refrescar</button>
    </div>
  </header>

  <main id="contenido" class="contenedor" tabindex="-1">
    <p id="aviso" class="aviso" role="alert" hidden></p>

    <form id="form-token" class="token-box" hidden>
      <label for="campo-token">Token del panel (PA_WEB_TOKEN)</label>
      <div class="token-fila">
        <input id="campo-token" type="password" autocomplete="off" spellcheck="false" placeholder="Pega el token…" required />
        <button class="primario" type="submit">Guardar y conectar</button>
      </div>
      <p class="muted">Se guarda solo en este navegador (localStorage).</p>
    </form>

    <section id="nucleo-orbit" class="nucleo-panel" data-estado="conectando" aria-labelledby="titulo-nucleo">
      <div class="orbita-visual">
        <div class="orbita-anillo"></div>
        <div class="orbita-anillo interior"></div>
        <button id="orbita-pulso" class="orbita-centro" type="button" title="Sincronizar órbita" aria-label="Sincronizar órbita">◎</button>
      </div>
      <div class="nucleo-info">
        <h2 id="titulo-nucleo">Núcleo Orbit en espera</h2>
        <p id="nucleo-subtitulo">Sincronizando estado, chat, subagentes, tareas y aprobaciones.</p>
        <div class="metricas">
          <span id="metrica-modelo" class="chip">Modelo: —</span>
          <span id="metrica-subagentes" class="chip">0 subagentes activos</span>
          <span id="metrica-approvals" class="chip">0 aprobaciones</span>
          <span id="metrica-tareas" class="chip">0 tareas</span>
        </div>
      </div>
      <div class="nucleo-acciones">
        <a class="nav-enlace destacado" href="/voz?llamar=1">📞 Llamar en vivo</a>
        <button id="nucleo-refrescar" type="button">Sincronizar ahora</button>
      </div>
    </section>

    <div class="rejilla">
      <article id="tarjeta-chat" class="tarjeta" aria-labelledby="titulo-chat">
        <header class="tarjeta-cabecera">
          <h2 id="titulo-chat">Chat en vivo</h2>
          <a class="nav-enlace" href="/voz">🎙️ Entrada rápida a voz</a>
        </header>
        <div class="tarjeta-cuerpo">
          <form id="form-chat" class="chat-form">
            <label for="texto-chat" class="muted">Mensaje directo al hilo principal</label>
            <textarea id="texto-chat" name="text" placeholder="Escribe una orden o pregunta… (Enter envía, Mayús+Enter salta línea)" autocomplete="off" required></textarea>
            <div class="chat-acciones">
              <a class="muted" href="/voz?llamar=1">Cambiar a llamada en vivo →</a>
              <button id="enviar-chat" class="primario" type="submit">Enviar</button>
            </div>
          </form>
          <div id="panel-chat" class="chat-log" role="log" aria-live="polite" aria-label="Conversación en vivo"></div>
        </div>
      </article>

      <article id="tarjeta-subagentes" class="tarjeta" aria-labelledby="titulo-subagentes">
        <header class="tarjeta-cabecera">
          <h2 id="titulo-subagentes">Subagentes en vivo</h2>
          <span id="subagentes-count" class="chip">0 activos</span>
        </header>
        <div class="tarjeta-cuerpo">
          <p id="subagentes-vacio" class="muted">No hay subagentes en curso ahora mismo.</p>
          <ul id="subagentes-lista" class="lista-tarjetas" hidden></ul>
        </div>
      </article>

      <article id="tarjeta-aprobaciones" class="tarjeta" aria-labelledby="titulo-aprobaciones">
        <header class="tarjeta-cabecera">
          <h2 id="titulo-aprobaciones">Aprobaciones</h2>
          <span id="aprobaciones-count" class="chip">0 pendientes</span>
        </header>
        <div id="panel-aprobaciones" class="tarjeta-cuerpo">
          <p class="muted">Sin aprobaciones pendientes.</p>
        </div>
      </article>

      <article id="tarjeta-estado" class="tarjeta" aria-labelledby="titulo-estado">
        <header class="tarjeta-cabecera">
          <h2 id="titulo-estado">Estado y Tareas</h2>
          <span id="tareas-count" class="chip">0 tareas</span>
        </header>
        <div class="tarjeta-cuerpo">
          <div id="panel-estado">
            <p class="muted">Cargando estado…</p>
          </div>
          <h3 class="subtitulo" style="margin:14px 0 8px;text-transform:uppercase;letter-spacing:.08em;">Tareas</h3>
          <div id="panel-tareas">
            <p class="muted">Cargando tareas…</p>
          </div>
        </div>
      </article>
    </div>
  </main>

  <script>
${renderAvatarScript(cfg)}
  </script>
  <script>
    (function () {
      'use strict';
      var TOKEN_KEY = 'asistenta.webui.token';
      var MAX_CHAT = 24;
      var POLL_SUBAGENTES_MS = 3000;
      var POLL_ORBIT_MS = 10000;

      var aviso = document.getElementById('aviso');
      var formToken = document.getElementById('form-token');
      var campoToken = document.getElementById('campo-token');
      var conexionChip = document.getElementById('conexion-chip');
      var actualizadoChip = document.getElementById('actualizado');
      var nucleo = document.getElementById('nucleo-orbit');
      var nucleoTitulo = document.getElementById('titulo-nucleo');
      var nucleoSub = document.getElementById('nucleo-subtitulo');
      var metricaModelo = document.getElementById('metrica-modelo');
      var metricaSub = document.getElementById('metrica-subagentes');
      var metricaApp = document.getElementById('metrica-approvals');
      var metricaTar = document.getElementById('metrica-tareas');
      var formChat = document.getElementById('form-chat');
      var textoChat = document.getElementById('texto-chat');
      var botonEnviar = document.getElementById('enviar-chat');
      var panelChat = document.getElementById('panel-chat');
      var subCount = document.getElementById('subagentes-count');
      var subVacio = document.getElementById('subagentes-vacio');
      var subLista = document.getElementById('subagentes-lista');
      var appCount = document.getElementById('aprobaciones-count');
      var panelApp = document.getElementById('panel-aprobaciones');
      var panelEstado = document.getElementById('panel-estado');
      var panelTareas = document.getElementById('panel-tareas');
      var tarCount = document.getElementById('tareas-count');
      var btnRefrescar = document.getElementById('refrescar-todo');
      var btnNucleoRefrescar = document.getElementById('nucleo-refrescar');
      var btnOrbitaPulso = document.getElementById('orbita-pulso');

      var chatOcupado = false;
      var cargandoOrbit = false;
      var cargandoSubs = false;
      var vistaEncargo = '';
      try {
        var bytes = window.crypto.getRandomValues(new Uint8Array(16));
        vistaEncargo = Array.from(bytes, function (n) { return n.toString(16).padStart(2, '0'); }).join('');
      } catch (e) {}

      function extraerTokenDeHash() {
        try {
          var ancla = (window.location && window.location.hash) || '';
          if (ancla.indexOf('#paToken=') !== 0) return '';
          var t = (new URLSearchParams(ancla.slice(1)).get('paToken') || '').trim();
          if (t) {
            try { window.localStorage.setItem(TOKEN_KEY, t); } catch (e) {}
          }
          try {
            var urlLimpia = window.location.href
              ? window.location.href.split('#')[0]
              : window.location.pathname || '/orbit';
            window.history.replaceState(null, '', urlLimpia);
          } catch (e) {}
          return t;
        } catch (e) {
          return '';
        }
      }

      var tokenMemoria = extraerTokenDeHash();

      function leerToken() {
        var t = '';
        try {
          t = (window.localStorage.getItem(TOKEN_KEY) || '').trim();
        } catch (e) {}
        if (!t && tokenMemoria) t = tokenMemoria;
        return t;
      }

      function mostrarAviso(texto) {
        if (!aviso) return;
        aviso.textContent = texto || '';
        aviso.hidden = !texto;
      }

      function pedirToken(motivo) {
        if (formToken) formToken.hidden = false;
        if (nucleo) nucleo.setAttribute('data-estado', 'sin-token');
        if (conexionChip) {
          conexionChip.className = 'chip mal';
          conexionChip.textContent = 'Sin token';
        }
        if (nucleoTitulo) nucleoTitulo.textContent = 'Falta autenticación';
        if (nucleoSub) nucleoSub.textContent = motivo || 'Introduce el token del panel para activar Orbit.';
        if (motivo) mostrarAviso(motivo);
      }

      function nodo(tag, clase, texto) {
        var el = document.createElement(tag);
        if (clase) el.className = clase;
        if (texto !== undefined && texto !== null) el.textContent = String(texto);
        return el;
      }

      function limpiar(el) {
        while (el && el.firstChild) el.removeChild(el.firstChild);
      }

      function apiFetch(ruta, opts) {
        var tk = leerToken();
        if (!tk) {
          pedirToken('Introduce el token del panel (PA_WEB_TOKEN) para conectar.');
          return Promise.reject(new Error('Sin token'));
        }
        var opciones = opts || {};
        var headers = { Authorization: 'Bearer ' + tk };
        if (vistaEncargo && (ruta === '/api/chat' || ruta === '/api/tareas')) {
          headers['X-Asistenta-Vista'] = vistaEncargo;
        }
        if (opciones.body !== undefined) headers['Content-Type'] = 'application/json';
        return fetch(ruta, {
          method: opciones.method || 'GET',
          headers: headers,
          body: opciones.body !== undefined ? JSON.stringify(opciones.body) : undefined,
          cache: 'no-store',
          credentials: 'omit'
        }).then(function (res) {
          if (res.status === 401) {
            pedirToken('Token no válido o caducado. Pega el actual.');
            throw new Error('No autorizado');
          }
          return res.text().then(function (txt) {
            var data = null;
            try { data = txt ? JSON.parse(txt) : null; } catch (e) {}
            if (!res.ok) {
              var msg = data && typeof data.error === 'string' ? data.error : 'HTTP ' + res.status;
              var err = new Error(msg);
              err.status = res.status;
              throw err;
            }
            return data;
          });
        });
      }

      function formatearHora(ts) {
        try {
          var d = typeof ts === 'number' ? new Date(ts) : new Date();
          return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        } catch (e) {
          return 'ahora';
        }
      }

      function formatearDuracion(ms) {
        if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '';
        if (ms < 1000) return Math.round(ms) + ' ms';
        var s = ms / 1000;
        if (s < 60) return s.toFixed(1).replace(/\\.0$/, '') + ' s';
        var m = Math.floor(s / 60);
        return m + ' min ' + Math.round(s % 60) + ' s';
      }

      var ETIQUETAS_SUB = {
        'en-marcha': 'En marcha',
        'en-cola': 'En cola',
        hecho: 'Hecho',
        cancelado: 'Cortado',
        error: 'Error'
      };

      function cortarSubagente(id, boton) {
        if (!id) return;
        boton.disabled = true;
        boton.textContent = 'Cortando…';
        apiFetch('/api/subagentes/' + encodeURIComponent(id) + '/cortar', { method: 'POST' })
          .then(function () { cargarSubagentes(); })
          .catch(function () {
            boton.disabled = false;
            boton.textContent = 'Cortar';
          });
      }

      function pintarSubagentes(datos) {
        var activos = datos && Array.isArray(datos.activos) ? datos.activos : [];
        var recientes = datos && Array.isArray(datos.recientes) ? datos.recientes : [];
        var todos = Array.isArray(datos) ? datos : activos.concat(recientes);
        var totalActivos = datos && typeof datos.totalActivos === 'number' ? datos.totalActivos : activos.length;

        if (subCount) {
          subCount.textContent = totalActivos === 1 ? '1 activo' : totalActivos + ' activos';
          subCount.className = 'chip' + (totalActivos > 0 ? ' acento' : '');
        }
        if (metricaSub) {
          metricaSub.textContent = totalActivos === 1 ? '1 subagente activo' : totalActivos + ' subagentes activos';
          metricaSub.className = 'chip' + (totalActivos > 0 ? ' acento' : '');
        }
        limpiar(subLista);
        if (!todos.length) {
          if (subLista) subLista.hidden = true;
          if (subVacio) subVacio.hidden = false;
          return;
        }
        if (subVacio) subVacio.hidden = true;
        if (subLista) subLista.hidden = false;
        for (var i = 0; i < todos.length; i += 1) {
          var item = todos[i] || {};
          var li = nodo('li', 'item-card');
          var fila = nodo('div', 'item-fila');
          fila.appendChild(nodo('p', 'item-titulo', item.label || 'Subagente'));
          var est = String(item.estado || 'error');
          var chipClase = est === 'hecho' ? ' ok' : est === 'error' ? ' mal' : est === 'en-cola' ? ' aviso' : est === 'en-marcha' ? ' acento' : '';
          fila.appendChild(nodo('span', 'chip' + chipClase, ETIQUETAS_SUB[est] || est));
          li.appendChild(fila);

          var meta = nodo('div', 'item-meta');
          if (item.especialista) meta.appendChild(nodo('span', 'chip', item.especialista));
          if (item.modelo) meta.appendChild(nodo('span', 'chip', item.modelo));
          if (item.enFondo) meta.appendChild(nodo('span', 'muted', 'Segundo plano'));
          var dur = formatearDuracion(item.duracionMs);
          if (dur) meta.appendChild(nodo('span', 'muted', dur));
          if ((est === 'en-marcha' || est === 'en-cola') && item.id) {
            (function (subId) {
              var btn = nodo('button', 'peligro mini', 'Cortar');
              btn.type = 'button';
              btn.addEventListener('click', function () { cortarSubagente(String(subId), btn); });
              meta.appendChild(btn);
            })(item.id);
          }
          if (meta.childNodes.length) li.appendChild(meta);
          if (item.error) li.appendChild(nodo('p', 'muted', String(item.error)));
          subLista.appendChild(li);
        }
      }

      var DECISIONES = [
        { id: 'once', texto: 'Una vez', clase: 'primario mini' },
        { id: 'session', texto: 'Por ahora', clase: 'mini' },
        { id: 'always', texto: 'Siempre', clase: 'mini' },
        { id: 'deny', texto: 'Denegar', clase: 'peligro mini' }
      ];

      function decidirAprobacion(id, decision, card, estadoEl) {
        var botones = card.querySelectorAll('button');
        for (var i = 0; i < botones.length; i += 1) botones[i].disabled = true;
        estadoEl.textContent = 'Enviando decisión…';
        apiFetch('/api/approvals/' + encodeURIComponent(id), {
          method: 'POST',
          body: { decision: decision }
        })
          .then(function () {
            estadoEl.textContent = 'Confirmada.';
            cargarOrbit();
          })
          .catch(function (err) {
            estadoEl.textContent = (err && err.message) || 'No se pudo aplicar.';
            for (var j = 0; j < botones.length; j += 1) botones[j].disabled = false;
          });
      }

      function pintarAprobaciones(lista) {
        var items = Array.isArray(lista) ? lista : [];
        if (appCount) {
          appCount.textContent = items.length === 1 ? '1 pendiente' : items.length + ' pendientes';
          appCount.className = 'chip' + (items.length > 0 ? ' aviso' : '');
        }
        if (metricaApp) {
          metricaApp.textContent = items.length === 1 ? '1 aprobación' : items.length + ' aprobaciones';
          metricaApp.className = 'chip' + (items.length > 0 ? ' aviso' : '');
        }
        limpiar(panelApp);
        if (!items.length) {
          panelApp.appendChild(nodo('p', 'muted', 'Sin aprobaciones pendientes.'));
          return;
        }
        var ul = nodo('ul', 'lista-tarjetas');
        for (var i = 0; i < items.length; i += 1) {
          var item = items[i];
          var li = nodo('li', 'item-card');
          var obj = item && typeof item === 'object' ? item : {};
          var titulo = obj.question || obj.title || obj.label || obj.summary || obj.description || obj.action || obj.tool || (typeof item === 'string' ? item : 'Aprobación ' + (i + 1));
          li.appendChild(nodo('p', 'item-titulo', String(titulo)));
          var metaTxt = [];
          if (obj.tool && obj.tool !== titulo) metaTxt.push('Herramienta: ' + obj.tool);
          if (obj.reason && obj.reason !== titulo) metaTxt.push(String(obj.reason));
          if (metaTxt.length) li.appendChild(nodo('p', 'muted', metaTxt.join(' · ')));

          var id = typeof obj.id === 'string' ? obj.id : '';
          var resultado = nodo('p', 'muted', '');
          if (id) {
            var grupo = nodo('div', 'botones-grid');
            var onceOnly = obj.onceOnly === true;
            for (var j = 0; j < DECISIONES.length; j += 1) {
              var dec = DECISIONES[j];
              if (onceOnly && dec.id !== 'once' && dec.id !== 'deny') continue;
              (function (apId, d, cardEl, resEl) {
                var b = nodo('button', d.clase, d.texto);
                b.type = 'button';
                b.addEventListener('click', function () { decidirAprobacion(apId, d.id, cardEl, resEl); });
                grupo.appendChild(b);
              })(id, dec, li, resultado);
            }
            li.appendChild(grupo);
          }
          li.appendChild(resultado);
          ul.appendChild(li);
        }
        panelApp.appendChild(ul);
      }

      function valorLegible(v) {
        if (v === null || v === undefined) return '—';
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
        try { return JSON.stringify(v); } catch (e) { return String(v); }
      }

      function pintarEstado(estado) {
        limpiar(panelEstado);
        var obj = estado && typeof estado === 'object' && !Array.isArray(estado) ? estado : {};
        var claves = Object.keys(obj);
        var modelo = obj.model || obj.modelo || '—';
        if (metricaModelo) metricaModelo.textContent = 'Modelo: ' + valorLegible(modelo);
        if (!claves.length) {
          panelEstado.appendChild(nodo('p', 'muted', 'Sin datos de estado todavía.'));
          return;
        }
        var dl = nodo('dl', 'estado-grid');
        var max = Math.min(claves.length, 14);
        for (var i = 0; i < max; i += 1) {
          var k = claves[i];
          if (k === 'modelosDisponibles') continue;
          dl.appendChild(nodo('dt', '', k));
          dl.appendChild(nodo('dd', '', valorLegible(obj[k])));
        }
        panelEstado.appendChild(dl);
      }

      function pintarTareas(tareas) {
        var lista = Array.isArray(tareas) ? tareas : [];
        if (tarCount) tarCount.textContent = lista.length === 1 ? '1 tarea' : lista.length + ' tareas';
        if (metricaTar) metricaTar.textContent = lista.length === 1 ? '1 tarea' : lista.length + ' tareas';
        limpiar(panelTareas);
        if (!lista.length) {
          panelTareas.appendChild(nodo('p', 'muted', 'No hay tareas pendientes en el resumen.'));
          return;
        }
        var ul = nodo('ul', 'lista-tarjetas');
        var max = Math.min(lista.length, 12);
        for (var i = 0; i < max; i += 1) {
          var t = lista[i];
          var li = nodo('li', 'item-card');
          if (t && typeof t === 'object') {
            var tit = t.titulo || t.title || t.label || t.text || JSON.stringify(t);
            var fila = nodo('div', 'item-fila');
            fila.appendChild(nodo('p', 'item-titulo', String(tit)));
            if (t.estado) fila.appendChild(nodo('span', 'chip', String(t.estado)));
            li.appendChild(fila);
            var meta = [t.dia, t.hora, t.agente].filter(Boolean).join(' · ');
            if (meta) li.appendChild(nodo('p', 'muted', meta));
          } else {
            li.appendChild(nodo('p', 'item-titulo', String(t)));
          }
          ul.appendChild(li);
        }
        panelTareas.appendChild(ul);
      }

      function actualizarNucleo(snap) {
        var pendientes = snap && Array.isArray(snap.approvals) ? snap.approvals.length : 0;
        var activos = snap && snap.subagentes && typeof snap.subagentes.totalActivos === 'number'
          ? snap.subagentes.totalActivos
          : 0;
        if (conexionChip) {
          conexionChip.className = 'chip ok';
          conexionChip.textContent = 'En línea';
        }
        if (actualizadoChip && snap && snap.actualizadoEn) {
          actualizadoChip.textContent = formatearHora(snap.actualizadoEn);
        }
        if (nucleo) {
          if (chatOcupado) nucleo.setAttribute('data-estado', 'pensando');
          else if (pendientes > 0 || activos > 0) nucleo.setAttribute('data-estado', 'pendiente');
          else nucleo.setAttribute('data-estado', 'ok');
        }
        if (nucleoTitulo) {
          nucleoTitulo.textContent = pendientes > 0
            ? pendientes + ' aprobación(es) esperando'
            : activos > 0
              ? activos + ' subagente(s) en marcha'
              : 'Sistema Orbit listo';
        }
        if (nucleoSub) {
          nucleoSub.textContent = 'Última sincronización: ' + formatearHora(snap && snap.actualizadoEn);
        }
      }

      function cargarSubagentes() {
        if (cargandoSubs || !leerToken()) return Promise.resolve();
        cargandoSubs = true;
        return apiFetch('/api/subagentes')
          .then(function (datos) {
            pintarSubagentes(datos);
          })
          .catch(function () {})
          .then(function () {
            cargandoSubs = false;
          });
      }

      function cargarOrbit() {
        if (cargandoOrbit || !leerToken()) return Promise.resolve();
        cargandoOrbit = true;
        return apiFetch('/api/orbit')
          .then(function (snap) {
            mostrarAviso('');
            if (formToken) formToken.hidden = true;
            pintarEstado(snap && snap.estado);
            pintarTareas(snap && snap.tareas);
            pintarAprobaciones(snap && snap.approvals);
            if (snap && snap.subagentes) pintarSubagentes(snap.subagentes);
            actualizarNucleo(snap);
          })
          .catch(function (err) {
            if (err && err.status === 404) {
              return Promise.all([
                apiFetch('/api/status').catch(function () { return {}; }),
                apiFetch('/api/approvals').catch(function () { return []; })
              ]).then(function (res) {
                pintarEstado(res[0]);
                pintarAprobaciones(res[1]);
                actualizarNucleo({ actualizadoEn: Date.now(), approvals: res[1] });
              });
            }
            if (conexionChip) {
              conexionChip.className = 'chip mal';
              conexionChip.textContent = 'Sin conexión';
            }
            if (nucleo) nucleo.setAttribute('data-estado', 'error');
            if (err && err.message && err.message !== 'Sin token') {
              mostrarAviso(err.message);
            }
          })
          .then(function () {
            cargandoOrbit = false;
          });
      }

      var ARCHIVO_PROHIBIDO = ['text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/javascript', 'application/javascript'];
      function archivoValido(url) {
        if (typeof url !== 'string' || url.slice(0, 5) !== 'data:') return false;
        var coma = url.indexOf(',');
        var cabecera = coma > 5 ? url.slice(5, coma).toLowerCase() : '';
        if (cabecera.slice(-7) !== ';base64') return false;
        var tipo = cabecera.slice(0, -7);
        var partes = tipo.split('/');
        if (partes.length !== 2 || !partes.every(function (p) { return /^[a-z0-9.+-]+$/.test(p); })) return false;
        if (ARCHIVO_PROHIBIDO.indexOf(tipo) !== -1) return false;
        var datos = url.slice(coma + 1);
        return datos.length > 0 && /^[A-Za-z0-9+\\/=]*$/.test(datos);
      }

      function pintarAdjuntos(turno, datos) {
        var imgs = datos && Array.isArray(datos.images) ? datos.images : [];
        var validImgs = imgs.filter(function (u) {
          return typeof u === 'string' && /^data:image\\/(png|jpeg);base64,[A-Za-z0-9+\\/]+=*$/.test(u);
        }).slice(0, 4);
        if (validImgs.length) {
          var box = nodo('div', 'capturas');
          for (var i = 0; i < validImgs.length; i += 1) {
            var img = nodo('img', 'captura');
            img.src = validImgs[i];
            img.alt = 'Captura ' + (i + 1);
            box.appendChild(img);
          }
          turno.appendChild(box);
        }
        var files = datos && Array.isArray(datos.files) ? datos.files : [];
        var validFiles = files.filter(function (f) {
          return f && typeof f.name === 'string' && f.name.trim() && archivoValido(f.url);
        }).slice(0, 4);
        if (validFiles.length) {
          var fbox = nodo('div', 'archivos');
          for (var j = 0; j < validFiles.length; j += 1) {
            var f = validFiles[j];
            var nombre = f.name.split('/').join('_').split('\\\\').join('_').slice(0, 120);
            var a = nodo('a', 'archivo', '📎 ' + nombre);
            a.href = f.url;
            a.setAttribute('download', nombre);
            a.setAttribute('rel', 'noopener');
            fbox.appendChild(a);
          }
          turno.appendChild(fbox);
        }
      }

      function agregarTurno(clase, quien, texto) {
        var turno = nodo('div', 'turno ' + clase);
        turno.appendChild(nodo('p', 'quien', quien));
        turno.appendChild(nodo('p', 'texto', texto));
        panelChat.appendChild(turno);
        while (panelChat.children.length > MAX_CHAT * 2) {
          panelChat.removeChild(panelChat.firstChild);
        }
        if (typeof turno.scrollIntoView === 'function') {
          turno.scrollIntoView({ block: 'nearest' });
        }
        return turno;
      }

      function enviarMensaje(textoForzado) {
        var texto = (textoForzado !== undefined ? textoForzado : textoChat.value).trim();
        if (!texto || chatOcupado) return;
        chatOcupado = true;
        botonEnviar.disabled = true;
        if (textoForzado === undefined) textoChat.value = '';
        if (nucleo) nucleo.setAttribute('data-estado', 'pensando');
        agregarTurno('yo', 'Tú', texto);
        var espera = agregarTurno('asistente', 'Asistenta', 'Pensando…');
        var cuerpo = espera.querySelector('.texto');

        apiFetch('/api/chat', { method: 'POST', body: { text: texto } })
          .then(function (datos) {
            var respuesta = datos && typeof datos.text === 'string' ? datos.text : '(Sin respuesta de texto.)';
            cuerpo.textContent = respuesta.trim() || '(Sin respuesta de texto.)';
            pintarAdjuntos(espera, datos);
            if (datos && datos.outage && datos.recibo) {
              var retryBtn = nodo('button', 'mini', 'Reintentar');
              retryBtn.type = 'button';
              retryBtn.addEventListener('click', function () {
                retryBtn.disabled = true;
                apiFetch('/api/chat/retry', { method: 'POST', body: { recibo: datos.recibo } })
                  .then(function (r) {
                    cuerpo.textContent = (r && r.text) || '(Sin respuesta de texto.)';
                    pintarAdjuntos(espera, r);
                    retryBtn.remove();
                  })
                  .catch(function (err) {
                    cuerpo.textContent = (err && err.message) || 'No se pudo reintentar.';
                    retryBtn.disabled = false;
                  });
              });
              espera.appendChild(retryBtn);
            }
          })
          .catch(function (err) {
            espera.className = 'turno asistente fallo';
            cuerpo.textContent = (err && err.message) || 'No se pudo enviar el mensaje.';
            if (!textoChat.value) textoChat.value = texto;
          })
          .then(function () {
            chatOcupado = false;
            botonEnviar.disabled = false;
            cargarOrbit();
          });
      }

      if (formChat) {
        formChat.addEventListener('submit', function (ev) {
          ev.preventDefault();
          enviarMensaje();
        });
      }
      if (textoChat) {
        textoChat.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' && !ev.shiftKey && !ev.repeat && !ev.isComposing) {
            ev.preventDefault();
            enviarMensaje();
          }
        });
      }

      if (formToken) {
        formToken.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var val = (campoToken && campoToken.value ? campoToken.value : '').trim();
          if (!val) return;
          tokenMemoria = val;
          try { window.localStorage.setItem(TOKEN_KEY, val); } catch (e) {}
          if (campoToken) campoToken.value = '';
          formToken.hidden = true;
          mostrarAviso('');
          cargarOrbit();
          cargarSubagentes();
        });
      }

      function sincronizarTodo() {
        cargarOrbit();
        cargarSubagentes();
      }

      if (btnRefrescar) btnRefrescar.addEventListener('click', sincronizarTodo);
      if (btnNucleoRefrescar) btnNucleoRefrescar.addEventListener('click', sincronizarTodo);
      if (btnOrbitaPulso) btnOrbitaPulso.addEventListener('click', sincronizarTodo);

      if (leerToken()) {
        sincronizarTodo();
      } else {
        pedirToken('Introduce el token del panel (PA_WEB_TOKEN) para conectar.');
      }

      window.setInterval(function () {
        if (document.visibilityState === 'hidden' || !leerToken()) return;
        cargarSubagentes();
      }, POLL_SUBAGENTES_MS);

      window.setInterval(function () {
        if (document.visibilityState === 'hidden' || !leerToken()) return;
        cargarOrbit();
      }, POLL_ORBIT_MS);

      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState !== 'hidden' && leerToken()) {
          sincronizarTodo();
        }
      });
    })();
  </script>
</body>
</html>`;
}
