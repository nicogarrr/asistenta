/**
 * Página /privacidad: control de datos y accesibilidad operable solo con
 * teclado y lector de pantalla. HTML semántico (landmarks, tabla con
 * caption y encabezados de fila/columna, botones reales con etiqueta),
 * enlace de salto, foco visible y una sola región viva para resultados.
 * Sin ratón se puede hacer todo; sin pantalla, lo mismo por voz (voz.ts).
 */

import { renderSesionScript } from '../webui/sesion-cliente.js';
import { cssAccesibilidad, type PreferenciasAccesibilidad } from './accesibilidad.js';
import type { Inventario } from './control-datos.js';
import type { DeclaracionSalidas } from './salidas.js';

export function escaparHtml(texto: string): string {
  return texto
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function tamano(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

export function renderPaginaPrivacidad(
  inventario: Inventario,
  salidas: DeclaracionSalidas,
  prefs: PreferenciasAccesibilidad,
): string {
  const cssAltoContraste = [
    ':root { --panel: #000000; --panel-2: #000000; --borde: #ffffff; }',
    'body { background-image: none; }',
    'header, section, .tabla-wrap, fieldset { background: #000000; backdrop-filter: none; -webkit-backdrop-filter: none; box-shadow: none; border-color: #ffffff; }',
    'thead th { background: #000000; color: #ffd700; }',
    'button, nav a, #campo-token { background: #000000; color: #ffffff; border-color: #ffffff; box-shadow: none; }',
    'button[aria-pressed="true"] { background: #ffd700; color: #000000; border-color: #ffd700; }',
    '#resultado { background: #000000; color: #ffd700; border-color: #ffd700; }',
  ].join('\n');
  const bloqueAltoContraste = prefs.contrasteAlto
    ? cssAltoContraste
    : `@media (prefers-contrast: more) {\n${cssAltoContraste}\n}`;
  const filas = inventario.categorias
    .map((c) => {
      const salidasTexto =
        c.salidas.length === 0
          ? 'Nunca sale de esta máquina'
          : c.salidas.map((s) => `${s.destino}: ${s.que} (${s.cuando})`).join('; ');
      const acciones = [
        c.exportable
          ? `<button type="button" data-accion="exportar" data-categoria="${c.id}" aria-label="Exportar ${escaparHtml(c.nombre)}">Exportar</button>`
          : '<span class="suave">Sin exportación</span>',
        c.borrable
          ? `<button type="button" data-accion="borrar" data-categoria="${c.id}" aria-describedby="nota-${c.id}" aria-label="Borrar ${escaparHtml(c.nombre)}">Borrar…</button>`
          : '<span class="suave">No se borra aquí</span>',
      ].join(' ');
      return [
        '<tr>',
        `<th scope="row">${escaparHtml(c.nombre)}</th>`,
        `<td>${escaparHtml(c.descripcion)}<br><span class="suave">Origen: ${escaparHtml(c.origen)}</span></td>`,
        `<td>${c.existe ? `${c.ficheros} ficheros, ${tamano(c.bytes)}` : 'Sin datos'}</td>`,
        `<td>${escaparHtml(salidasTexto)}</td>`,
        `<td><div class="acciones-fila">${acciones}</div><p class="suave nota-fila" id="nota-${c.id}">${escaparHtml(c.notaBorrado)}</p></td>`,
        '</tr>',
      ].join('');
    })
    .join('\n');
  const casilla = (clave: keyof PreferenciasAccesibilidad, etiqueta: string): string =>
    `<label><input type="checkbox" data-ajuste="${clave}"${prefs[clave] ? ' checked' : ''}> <span>${etiqueta}</span></label>`;
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#050a12">
<title>Privacidad y accesibilidad — Asistenta</title>
<style>
${cssAccesibilidad(prefs)}
:root {
  --panel: #0b1522;
  --panel-2: #08101a;
  --borde: rgba(130, 195, 235, 0.22);
  --acento-2: #38bdf8;
}
* { box-sizing: border-box; }
body {
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 0.9375rem;
  line-height: 1.55;
  margin: 0 auto;
  max-width: 74rem;
  padding: clamp(1rem, 2.8vw, 2rem);
  background-color: var(--fondo);
  background-image:
    radial-gradient(920px 440px at 8% -10%, rgba(56, 242, 230, 0.12) 0%, transparent 62%),
    radial-gradient(820px 420px at 92% -6%, rgba(56, 189, 248, 0.10) 0%, transparent 60%),
    linear-gradient(rgba(56, 242, 230, 0.03) 1px, transparent 1px),
    linear-gradient(90deg, rgba(56, 242, 230, 0.03) 1px, transparent 1px);
  background-size: auto, auto, 44px 44px, 44px 44px;
  background-attachment: fixed;
}
.suave { color: var(--suave); }
a { color: var(--acento); }
header {
  position: sticky;
  top: 0.75rem;
  z-index: 15;
  padding: clamp(1rem, 2.2vw, 1.35rem);
  border-radius: 18px;
  border: 1px solid var(--borde);
  background: rgba(11, 21, 34, 0.8);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(56, 242, 230, 0.14);
}
header h1 { margin: 0 0 0.35rem; font-size: clamp(1.35rem, 2.5vw, 1.75rem); letter-spacing: -0.02em; }
header p { margin: 0; color: var(--suave); }
nav ul {
  list-style: none;
  margin: 0.85rem 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}
nav a {
  display: inline-flex;
  align-items: center;
  padding: 0.45rem 0.9rem;
  border-radius: 999px;
  border: 1px solid var(--borde);
  background: rgba(15, 29, 46, 0.78);
  color: var(--texto);
  text-decoration: none;
  font-size: 0.875rem;
  font-weight: 500;
  transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease;
}
nav a:hover {
  border-color: var(--acento);
  background: rgba(21, 41, 64, 0.92);
  box-shadow: 0 0 14px rgba(56, 242, 230, 0.18);
}
nav a[href="/"],
nav a[href="/voz"] {
  border-color: rgba(56, 242, 230, 0.36);
  color: var(--acento);
}
main { display: grid; gap: 1.15rem; margin-top: 1.15rem; }
main:focus { outline: none; }
section {
  background: rgba(11, 21, 34, 0.78);
  border: 1px solid var(--borde);
  border-radius: 18px;
  padding: clamp(1rem, 2.4vw, 1.5rem);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.38), inset 0 1px 0 rgba(56, 242, 230, 0.1);
}
section h2 { margin: 0 0 0.65rem; font-size: 1.25rem; letter-spacing: -0.01em; }
section h3 { margin: 1rem 0 0.4rem; font-size: 1.05rem; color: var(--acento); }
#resultado {
  margin: 0;
  padding: 0.75rem 1rem;
  border-radius: 12px;
  border: 1px solid rgba(56, 242, 230, 0.35);
  background: rgba(8, 24, 38, 0.85);
  color: var(--acento);
  font-weight: 500;
}
#resultado:empty { padding: 0; border-width: 0; min-height: 0; background: transparent; }
.tabla-wrap {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  border: 1px solid var(--borde);
  border-radius: 14px;
  background: rgba(8, 16, 26, 0.72);
  margin-top: 0.85rem;
}
table { border-collapse: collapse; width: 100%; min-width: 40rem; }
caption {
  text-align: left;
  font-weight: 600;
  font-size: 0.875rem;
  color: var(--suave);
  padding: 0.75rem 0.9rem;
  border-bottom: 1px solid var(--borde);
}
th, td {
  border-bottom: 1px solid var(--borde);
  padding: 0.75rem 0.9rem;
  text-align: left;
  vertical-align: top;
}
thead th {
  background: rgba(15, 29, 46, 0.75);
  color: var(--acento);
  font-size: 13px;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
tbody tr:last-child th,
tbody tr:last-child td { border-bottom: none; }
tbody tr:hover { background: rgba(56, 242, 230, 0.04); }
.acciones-fila { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
.nota-fila { margin: 0.45rem 0 0; font-size: 0.875rem; }
button {
  font: inherit;
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--texto);
  background: rgba(15, 29, 46, 0.85);
  border: 1px solid rgba(56, 242, 230, 0.3);
  border-radius: 999px;
  padding: 0.5rem 1.05rem;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease;
}
button:hover {
  border-color: var(--acento);
  background: rgba(21, 41, 64, 0.95);
  box-shadow: 0 0 16px rgba(56, 242, 230, 0.18);
}
button[data-accion="borrar"] { border-color: rgba(251, 113, 133, 0.42); }
button[data-accion="borrar"]:hover {
  border-color: #fb7185;
  box-shadow: 0 0 14px rgba(251, 113, 133, 0.2);
}
button[aria-pressed="true"] {
  background: linear-gradient(135deg, var(--acento), var(--acento-2));
  color: #04131c;
  font-weight: 600;
  border-color: var(--acento);
}
fieldset {
  margin: 0.75rem 0 1rem;
  padding: 0.9rem 1.1rem;
  border: 1px solid var(--borde);
  border-radius: 14px;
  background: rgba(8, 16, 26, 0.55);
}
legend { padding: 0 0.45rem; font-weight: 600; color: var(--acento); }
label { display: flex; align-items: center; gap: 0.55rem; padding: 0.35rem 0; cursor: pointer; }
input[type="checkbox"] { min-width: 1.35rem; accent-color: var(--acento); flex: none; }
.token-fila { display: flex; flex-wrap: wrap; gap: 0.65rem; align-items: center; margin-top: 0.5rem; }
#campo-token {
  flex: 1 1 15rem;
  min-width: 0;
  font: inherit;
  font-size: 16px;
  color: var(--texto);
  background: var(--panel-2);
  border: 1px solid var(--borde);
  border-radius: 12px;
  padding: 0.6rem 0.85rem;
}
footer { margin-top: 1.5rem; padding: 0 0.25rem; font-size: 0.875rem; }
@media (max-width: 720px) {
  header { position: static; }
}
${bloqueAltoContraste}
</style>
</head>
<body>
<a class="saltar" href="#contenido">Saltar al contenido</a>
<header>
<h1>Privacidad y accesibilidad</h1>
<p>${escaparHtml(salidas.resumen)}</p>
<nav aria-label="Secciones">
<ul>
<li><a href="#datos">Qué sabe y de dónde</a></li>
<li><a href="#salidas">Qué sale a proveedores</a></li>
<li><a href="#aprendizaje">Aprendizaje</a></li>
<li><a href="#accesibilidad">Accesibilidad</a></li>
<li><a href="/">Volver al panel</a></li>
<li><a href="/voz">Hablar por voz</a></li>
</ul>
</nav>
</header>
<main id="contenido" tabindex="-1">
<p id="resultado" role="status" aria-live="polite"></p>
<section id="datos" aria-labelledby="titulo-datos">
<h2 id="titulo-datos">Qué sabe y de dónde</h2>
<p>Total local: ${inventario.totales.ficheros} ficheros, ${tamano(inventario.totales.bytes)}.
Todo vive en esta máquina salvo las salidas declaradas en cada fila.</p>
<p class="acciones-fila"><button type="button" data-accion="exportar" data-categoria="todo">Exportar todos mis datos</button>
<button type="button" data-accion="borrar" data-categoria="todo" aria-describedby="nota-todo">Borrar todo…</button></p>
<p class="suave" id="nota-todo">Borrar todo quita las categorías borrables; credenciales y ajustes se quedan, y se dice antes de confirmar.</p>
<div class="tabla-wrap">
<table>
<caption>Categorías de datos personales, su origen, su tamaño y qué sale de esta máquina</caption>
<thead><tr>
<th scope="col">Categoría</th><th scope="col">Qué es y de dónde salió</th>
<th scope="col">Tamaño local</th><th scope="col">Qué sale a proveedores</th>
<th scope="col">Acciones</th>
</tr></thead>
<tbody>
${filas}
</tbody>
</table>
</div>
</section>
<section id="salidas" aria-labelledby="titulo-salidas">
<h2 id="titulo-salidas">Qué sale a proveedores</h2>
<h3>Por defecto</h3>
<ul>${salidas.porDefecto.map((s) => `<li>${escaparHtml(s.categoria)} → ${escaparHtml(s.destino)}: ${escaparHtml(s.que)} (${escaparHtml(s.cuando)}).</li>`).join('')}</ul>
<h3>Solo si lo enciendes</h3>
<ul>${salidas.soloSiLoEnciendes.map((s) => `<li>${escaparHtml(s.categoria)} → ${escaparHtml(s.destino)}: ${escaparHtml(s.que)} (${escaparHtml(s.cuando)}).</li>`).join('')}</ul>
<p>Nunca salen de esta máquina: ${salidas.nuncaSalen.map(escaparHtml).join(', ')}.
Nunca se exporta: ${salidas.nuncaSeExporta.map(escaparHtml).join(', ')}.</p>
</section>
<section id="aprendizaje" aria-labelledby="titulo-aprendizaje">
<h2 id="titulo-aprendizaje">Aprendizaje</h2>
<p>Estado: <strong>${inventario.aprendizajePausado ? 'en pausa' : 'activo'}</strong>.
En pausa no aprende solo nada nuevo (reglas de correcciones, hábitos, datos dichos ni lecciones); solo guarda lo que le pidas expresamente («recuerda que…»). Lo ya aprendido se queda hasta que lo borres.</p>
<p><button type="button" data-accion="pausar" aria-pressed="${inventario.aprendizajePausado}">
${inventario.aprendizajePausado ? 'Reanudar el aprendizaje' : 'Pausar el aprendizaje'}</button></p>
</section>
<section id="accesibilidad" aria-labelledby="titulo-accesibilidad">
<h2 id="titulo-accesibilidad">Accesibilidad</h2>
<fieldset>
<legend>Cómo se ve y se usa el panel</legend>
${casilla('textoGrande', 'Texto grande (125 %) y botones más altos')}
${casilla('contrasteAlto', 'Contraste alto')}
${casilla('reducirMovimiento', 'Reducir movimiento (sin animaciones)')}
${casilla('vozCompleta', 'Voz como alternativa completa (todo esto se puede pedir hablando)')}
</fieldset>
<p>Todo lo de esta página se puede hacer con teclado (Tabulador y Enter),
con lector de pantalla o por voz: «qué sabes de mí», «pausa el aprendizaje»,
«exporta mis datos», «borra la memoria», «texto grande», «contraste alto».</p>
</section>
<section aria-labelledby="titulo-token">
<h2 id="titulo-token">Token del panel</h2>
<label for="campo-token">Token (solo si una acción lo pide)</label>
<div class="token-fila">
<input id="campo-token" type="password" autocomplete="off" spellcheck="false">
<button type="button" data-accion="guardar-token">Entrar con este token (sesión segura)</button>
</div>
</section>
</main>
<footer><p class="suave">Panel local de Asistenta. Sin cuentas, sin nube por defecto.</p></footer>
<script>
${renderSesionScript()}
</script>
<script>
(function () {
  var resultado = document.getElementById('resultado');
  function anunciar(texto) { resultado.textContent = texto; }
  var sesion = window.asistentaSesion;
  function pedir(ruta, cuerpo) {
    return fetch(ruta, {
      method: 'POST',
      headers: sesion
        ? sesion.cabeceras({ 'Content-Type': 'application/json' })
        : { 'Content-Type': 'application/json', 'X-Asistenta-Panel': '1' },
      credentials: 'same-origin',
      body: JSON.stringify(cuerpo || {}),
    }).then(function (r) {
      return r.json().then(function (datos) {
        if (!r.ok) throw new Error(datos.error || 'Error ' + r.status);
        return datos;
      });
    });
  }
  document.addEventListener('click', function (evento) {
    var boton = evento.target.closest('button[data-accion]');
    if (!boton) return;
    var accion = boton.getAttribute('data-accion');
    var categoria = boton.getAttribute('data-categoria');
    if (accion === 'guardar-token') {
      // Canje por cookie HttpOnly: el token no se guarda en el navegador.
      var campo = document.getElementById('campo-token');
      var valor = campo.value.trim();
      campo.value = '';
      if (!valor || !sesion) { anunciar('Pega primero el token del panel.'); return; }
      sesion.canjear(valor).then(function (r) {
        anunciar(r.ok ? 'Sesión creada en este navegador.' : (r.error || 'Token rechazado.'));
      });
    } else if (accion === 'pausar') {
      var pausar = boton.getAttribute('aria-pressed') !== 'true';
      pedir('/api/privacidad/aprendizaje', { pausar: pausar })
        .then(function (d) { anunciar(d.mensaje); location.reload(); })
        .catch(function (e) { anunciar(e.message); });
    } else if (accion === 'exportar') {
      pedir('/api/privacidad/exportar', { alcance: categoria })
        .then(function (d) {
          var blob = new Blob([d.contenido], { type: 'application/json' });
          var enlace = document.createElement('a');
          enlace.href = URL.createObjectURL(blob);
          enlace.download = d.nombreFichero;
          enlace.click();
          URL.revokeObjectURL(enlace.href);
          anunciar('Exportación descargada: ' + d.ficheros + ' ficheros.');
        })
        .catch(function (e) { anunciar(e.message); });
    } else if (accion === 'borrar') {
      pedir('/api/privacidad/borrar/confirmar', { alcance: categoria })
        .then(function (d) {
          var palabra = window.prompt(d.frase);
          if (palabra === null) { anunciar('Borrado cancelado.'); return null; }
          return pedir('/api/privacidad/borrar', { token: d.token, palabra: palabra });
        })
        .then(function (d) { if (d) { anunciar(d.mensaje); location.reload(); } })
        .catch(function (e) { anunciar(e.message); });
    }
  });
  document.addEventListener('change', function (evento) {
    var casilla = evento.target.closest('input[data-ajuste]');
    if (!casilla) return;
    var cuerpo = {};
    cuerpo[casilla.getAttribute('data-ajuste')] = casilla.checked;
    pedir('/api/privacidad/accesibilidad', cuerpo)
      .then(function () { anunciar('Preferencia guardada.'); location.reload(); })
      .catch(function (e) { anunciar(e.message); });
  });
})();
</script>
</body>
</html>`;
}
