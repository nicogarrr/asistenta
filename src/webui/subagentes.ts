/**
 * Vista y cliente ligero de la tarjeta «Subagentes en vivo» para el panel web.
 *
 * Funciones puras compartidas (snapshotting y saneamiento de rutas/secretos) junto
 * con el HTML de la tarjeta y el script CSP-safe (sin innerHTML ni eval).
 */

import { scrubLogText } from '../log.js';
import { sliceSafe } from '../text.js';

export type SubagenteEstado = 'en-cola' | 'en-marcha' | 'hecho' | 'error' | 'cancelado';

export interface SubagenteVista {
  id: string;
  especialista?: string;
  label: string;
  modelo?: string;
  estado: SubagenteEstado;
  enFondo?: boolean;
  iniciadoEn: number;
  duracionMs?: number;
  error?: string;
}

export interface SubagentesSnapshot {
  activos: SubagenteVista[];
  recientes: SubagenteVista[];
  totalActivos: number;
  actualizadoEn: number;
}

const MAX_RECIENTES = 12;
const ESTADOS_VALIDOS = new Set<SubagenteEstado>([
  'en-cola',
  'en-marcha',
  'hecho',
  'error',
  'cancelado',
]);

function esActivo(estado: SubagenteEstado): boolean {
  return estado === 'en-marcha' || estado === 'en-cola';
}

function sanearRutasYSecretos(texto: string): string {
  return (
    scrubLogText(texto)
      // Rutas absolutas de Windows (`C:\Users\...`, `D:/...`) y UNC (`\\equipo\recurso\...`).
      .replace(/\\\\[A-Za-z0-9._-]+\\[^\s"'`<>]*/g, '[ruta]')
      .replace(/\b[A-Za-z]:(?:\\|\/)[^\s"'`<>]*/g, '[ruta]')
      // Rutas Unix privadas o del sistema (`/Users/...`, `/home/...`, `/root/...`, `/tmp/...`, etc.).
      .replace(
        /(^|[\s"'`(=:])\/(?:Users|home|root|var|etc|tmp|private|mnt|media|srv)\/[^\s"'`<>]*/g,
        '$1[ruta]',
      )
      .replace(/(^|[\s"'`(=:])~\/[^\s"'`<>]*/g, '$1[ruta]')
      // Tokens tipo JWT (`eyJ...`).
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?\b/g, '[redacted]')
  );
}

function sanearTexto(valor: unknown, maxLen: number): string {
  if (typeof valor !== 'string') return '';
  const limpio = sanearRutasYSecretos(valor)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!limpio) return '';
  if (limpio.length <= maxLen) return limpio;
  const recorte = sliceSafe(limpio, Math.max(1, maxLen - 1)).trimEnd();
  return `${recorte}…`;
}

function normalizarEntrada(entry: SubagenteVista, fallbackTs: number): SubagenteVista {
  const estado = ESTADOS_VALIDOS.has(entry.estado) ? entry.estado : 'error';
  const id = sanearTexto(entry.id, 80) || 'sin-id';
  const label = sanearTexto(entry.label, 140) || 'Subagente';
  const especialista = sanearTexto(entry.especialista, 48);
  const modelo = sanearTexto(entry.modelo, 64);
  const error = sanearTexto(entry.error, 200);
  const iniciadoEn =
    typeof entry.iniciadoEn === 'number' && Number.isFinite(entry.iniciadoEn)
      ? entry.iniciadoEn
      : fallbackTs;
  const duracionMs =
    typeof entry.duracionMs === 'number' &&
    Number.isFinite(entry.duracionMs) &&
    entry.duracionMs >= 0
      ? Math.round(entry.duracionMs)
      : undefined;

  const vista: SubagenteVista = {
    id,
    label,
    estado,
    iniciadoEn,
  };
  if (especialista) vista.especialista = especialista;
  if (modelo) vista.modelo = modelo;
  if (typeof entry.enFondo === 'boolean') vista.enFondo = entry.enFondo;
  if (duracionMs !== undefined) vista.duracionMs = duracionMs;
  if (error) vista.error = error;
  return vista;
}

/**
 * Construye una instantánea segura de subagentes para el panel web:
 * separa activos de recientes (máximo 12), ordena activos primero (en marcha
 * antes que en cola, y más recientes arriba) y sanea rutas privadas o secretos.
 */
export function buildSubagentesSnapshot(
  entries: readonly SubagenteVista[],
  now?: number,
): SubagentesSnapshot {
  const actualizadoEn = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const activos: SubagenteVista[] = [];
  const recientes: SubagenteVista[] = [];

  for (const entry of entries) {
    const vista = normalizarEntrada(entry, actualizadoEn);
    if (esActivo(vista.estado)) activos.push(vista);
    else recientes.push(vista);
  }

  activos.sort((a, b) => {
    if (a.estado !== b.estado) return a.estado === 'en-marcha' ? -1 : 1;
    return b.iniciadoEn - a.iniciadoEn;
  });

  recientes.sort((a, b) => {
    const finB = b.iniciadoEn + (b.duracionMs ?? 0);
    const finA = a.iniciadoEn + (a.duracionMs ?? 0);
    if (finB !== finA) return finB - finA;
    return b.iniciadoEn - a.iniciadoEn;
  });

  const recientesAcotados = recientes.slice(0, MAX_RECIENTES);

  return {
    activos,
    recientes: recientesAcotados,
    totalActivos: activos.length,
    actualizadoEn,
  };
}

/**
 * Devuelve el HTML de la tarjeta «Subagentes en vivo» usando las variables
 * dark del panel (`--panel`, `--panel-2`, `--borde`, `--texto`, `--suave`, etc.).
 */
export function renderSubagentesCardHtml(): string {
  return `<section id="subagentes-card" class="card" aria-live="polite">
  <style>
    #subagentes-card.card {
      display: flex;
      flex-direction: column;
      min-width: 0;
      border: 1px solid var(--borde, #1f2a37);
      border-radius: 16px;
      background: linear-gradient(180deg, #121a24 0%, var(--panel, #111821) 100%);
      box-shadow: 0 14px 40px #0004;
      overflow: hidden;
      color: var(--texto, #e6edf3);
    }
    #subagentes-card .subagentes-cabecera {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
      padding: 13px 15px;
      border-bottom: 1px solid var(--borde, #1f2a37);
      background: #0f1620;
    }
    #subagentes-card .subagentes-cabecera h2 {
      margin: 0;
      font-size: 13px;
      letter-spacing: 0.13em;
      text-transform: uppercase;
      color: var(--suave, #93a1b3);
    }
    #subagentes-card .subagentes-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border: 1px solid #2a3a4d;
      border-radius: 999px;
      background: #16202b;
      font-size: 13px;
      color: var(--suave, #93a1b3);
      font-variant-numeric: tabular-nums;
    }
    #subagentes-card .subagentes-badge.ok {
      color: var(--ok, #4ade80);
      border-color: #1d4f35;
      background: #0f241a;
    }
    #subagentes-card .subagentes-cuerpo {
      padding: 15px;
      max-height: 48vh;
      overflow: auto;
      scrollbar-color: #2a3a4d transparent;
    }
    #subagentes-card .subagentes-vacio {
      margin: 0;
      color: var(--suave, #93a1b3);
      font-size: 14px;
    }
    #subagentes-card .subagentes-lista {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 9px;
    }
    #subagentes-card .subagentes-item {
      border: 1px solid var(--borde, #1f2a37);
      border-radius: 12px;
      padding: 10px 12px;
      background: var(--panel-2, #0e141c);
      display: grid;
      gap: 6px;
    }
    #subagentes-card .subagentes-fila {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    #subagentes-card .subagentes-label {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--texto, #e6edf3);
      word-break: break-word;
    }
    #subagentes-card .subagentes-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 13px;
      color: var(--suave, #93a1b3);
    }
    #subagentes-card .subagentes-estado.en-marcha {
      color: var(--acento, #7dd3fc);
      border-color: #264357;
      background: #102433;
    }
    #subagentes-card .subagentes-estado.en-cola {
      color: #fcd34d;
      border-color: #6b4f1d;
      background: #241b0c;
    }
    #subagentes-card .subagentes-estado.hecho {
      color: var(--ok, #4ade80);
      border-color: #1d4f35;
      background: #0f241a;
    }
    #subagentes-card .subagentes-estado.cancelado {
      color: var(--suave, #93a1b3);
      border-color: #2a3a4d;
      background: #16202b;
    }
    #subagentes-card .subagentes-estado.error {
      color: var(--mal, #f87171);
      border-color: #5b2424;
      background: #241111;
    }
    #subagentes-card .subagentes-error {
      margin: 0;
      font-size: 13px;
      color: var(--mal, #f87171);
      word-break: break-word;
    }
    #subagentes-card .subagentes-cortar {
      padding: 5px 10px;
      font-size: 13px;
      border-radius: 9px;
      border: 1px solid #5b2424;
      background: #241111;
      color: var(--mal, #f87171);
      cursor: pointer;
    }
    #subagentes-card .subagentes-cortar:hover {
      border-color: var(--mal, #f87171);
      background: #331616;
    }
    #subagentes-card .subagentes-cortar:disabled {
      opacity: 0.55;
      cursor: progress;
    }
  </style>
  <header class="tarjeta-cabecera subagentes-cabecera">
    <h2 id="titulo-subagentes">Subagentes en vivo</h2>
    <span id="subagentes-count" class="chip subagentes-badge">0 activos</span>
  </header>
  <div class="tarjeta-cuerpo subagentes-cuerpo">
    <p id="subagentes-vacio" class="muted subagentes-vacio">No hay subagentes en curso ahora mismo.</p>
    <ul id="subagentes-lista" class="subagentes-lista" hidden></ul>
  </div>
</section>`;
}

/**
 * Script inline seguro para CSP (`script-src 'unsafe-inline'; connect-src 'self'`).
 * Construye el DOM únicamente con `document.createElement`, `textContent`,
 * `className` y `addEventListener`.
 */
export function renderSubagentesScript(): string {
  return `(function () {
  'use strict';
  var TOKEN_KEY = 'asistenta.webui.token';
  var INTERVALO_MS = 3000;
  var card = document.getElementById('subagentes-card');
  var lista = document.getElementById('subagentes-lista');
  var vacio = document.getElementById('subagentes-vacio');
  var contador = document.getElementById('subagentes-count');
  if (!card || !lista || !contador) return;

  var ETIQUETAS = {
    'en-marcha': 'En marcha',
    'en-cola': 'En cola',
    hecho: 'Hecho',
    cancelado: 'Cortado',
    error: 'Error'
  };

  var enCurso = false;

  function leerToken() {
    var t = '';
    try {
      t = (window.localStorage.getItem(TOKEN_KEY) || '').trim();
    } catch (e) {}
    if (!t) {
      try {
        var ancla = (window.location && window.location.hash) || '';
        if (ancla.indexOf('#paToken=') === 0) {
          t = (new URLSearchParams(ancla.replace(/^#/, '')).get('paToken') || '').trim();
        }
      } catch (e) {}
    }
    return t;
  }

  function limpiarLista() {
    while (lista.firstChild) {
      lista.removeChild(lista.firstChild);
    }
  }

  function crearNodo(tag, clase, texto) {
    var el = document.createElement(tag);
    if (clase) el.className = clase;
    if (texto !== undefined && texto !== null) el.textContent = String(texto);
    return el;
  }

  function formatearDuracion(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return Math.round(ms) + ' ms';
    var s = ms / 1000;
    if (s < 60) return s.toFixed(1).replace(/\\.0$/, '') + ' s';
    var min = Math.floor(s / 60);
    var resto = Math.round(s % 60);
    return min + ' min ' + resto + ' s';
  }

  function cortarSubagente(id, boton) {
    var token = leerToken();
    if (!token || !id) return;
    boton.disabled = true;
    boton.textContent = 'Cortando…';
    fetch('/api/subagentes/' + encodeURIComponent(id) + '/cortar', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      credentials: 'omit'
    })
      .then(function () {
        cargar();
      })
      .catch(function () {
        boton.disabled = false;
        boton.textContent = 'Cortar';
      });
  }

  function pintarItem(item) {
    var li = crearNodo('li', 'subagentes-item');
    var fila = crearNodo('div', 'subagentes-fila');
    var titulo = crearNodo('p', 'subagentes-label', item && item.label ? item.label : 'Subagente');
    fila.appendChild(titulo);

    var estado = item && item.estado ? String(item.estado) : 'error';
    var etiquetaEstado = ETIQUETAS[estado] || estado;
    fila.appendChild(crearNodo('span', 'chip subagentes-estado ' + estado, etiquetaEstado));
    li.appendChild(fila);

    var meta = crearNodo('div', 'subagentes-meta');
    if (item && item.especialista) {
      meta.appendChild(crearNodo('span', 'chip', item.especialista));
    }
    if (item && item.modelo) {
      meta.appendChild(crearNodo('span', 'chip', item.modelo));
    }
    if (item && item.enFondo) {
      meta.appendChild(crearNodo('span', 'muted', 'En segundo plano'));
    }
    var duracion = formatearDuracion(item && item.duracionMs);
    if (duracion) {
      meta.appendChild(crearNodo('span', 'muted', duracion));
    }

    var esActivo = estado === 'en-marcha' || estado === 'en-cola';
    if (esActivo && item && item.id) {
      var botonCortar = crearNodo('button', 'subagentes-cortar', 'Cortar');
      botonCortar.type = 'button';
      botonCortar.addEventListener('click', function () {
        cortarSubagente(String(item.id), botonCortar);
      });
      meta.appendChild(botonCortar);
    }

    if (meta.childNodes.length > 0) {
      li.appendChild(meta);
    }

    if (item && item.error) {
      li.appendChild(crearNodo('p', 'subagentes-error', item.error));
    }

    return li;
  }

  function pintarSnapshot(datos) {
    var activos = datos && Array.isArray(datos.activos) ? datos.activos : [];
    var recientes = datos && Array.isArray(datos.recientes) ? datos.recientes : [];
    var todos = Array.isArray(datos) ? datos : activos.concat(recientes);
    var totalActivos =
      datos && typeof datos.totalActivos === 'number' ? datos.totalActivos : activos.length;

    contador.textContent = totalActivos === 1 ? '1 activo' : totalActivos + ' activos';
    contador.className = 'chip subagentes-badge' + (totalActivos > 0 ? ' ok' : '');

    limpiarLista();
    if (todos.length === 0) {
      lista.hidden = true;
      if (vacio) vacio.hidden = false;
      return;
    }

    if (vacio) vacio.hidden = true;
    lista.hidden = false;
    for (var i = 0; i < todos.length; i += 1) {
      lista.appendChild(pintarItem(todos[i]));
    }
  }

  function cargar() {
    if (enCurso) return;
    var token = leerToken();
    if (!token) return;
    enCurso = true;
    fetch('/api/subagentes', {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      credentials: 'omit'
    })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (datos) {
        pintarSnapshot(datos);
      })
      .catch(function () {})
      .then(function () {
        enCurso = false;
      });
  }

  if (leerToken()) {
    cargar();
  }

  window.setInterval(function () {
    if (document.visibilityState === 'hidden') return;
    if (!leerToken()) return;
    cargar();
  }, INTERVALO_MS);

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'hidden' && leerToken()) {
      cargar();
    }
  });
})();`;
}
