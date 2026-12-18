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
  const filas = inventario.categorias
    .map((c) => {
      const salidasTexto =
        c.salidas.length === 0
          ? 'Nunca sale de esta máquina'
          : c.salidas.map((s) => `${s.destino}: ${s.que} (${s.cuando})`).join('; ');
      const acciones = [
        c.exportable
          ? `<button type="button" data-accion="exportar" data-categoria="${c.id}" aria-label="Exportar ${escaparHtml(c.nombre)}">Exportar</button>`
          : '<span>Sin exportación</span>',
        c.borrable
          ? `<button type="button" data-accion="borrar" data-categoria="${c.id}" aria-describedby="nota-${c.id}" aria-label="Borrar ${escaparHtml(c.nombre)}">Borrar…</button>`
          : '<span>No se borra aquí</span>',
      ].join(' ');
      return [
        '<tr>',
        `<th scope="row">${escaparHtml(c.nombre)}</th>`,
        `<td>${escaparHtml(c.descripcion)}<br><span class="suave">Origen: ${escaparHtml(c.origen)}</span></td>`,
        `<td>${c.existe ? `${c.ficheros} ficheros, ${tamano(c.bytes)}` : 'Sin datos'}</td>`,
        `<td>${escaparHtml(salidasTexto)}</td>`,
        `<td>${acciones}<p class="suave" id="nota-${c.id}">${escaparHtml(c.notaBorrado)}</p></td>`,
        '</tr>',
      ].join('');
    })
    .join('\n');
  const casilla = (clave: keyof PreferenciasAccesibilidad, etiqueta: string): string =>
    `<label><input type="checkbox" data-ajuste="${clave}"${prefs[clave] ? ' checked' : ''}> ${etiqueta}</label>`;
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacidad y accesibilidad — Asistenta</title>
<style>
${cssAccesibilidad(prefs)}
body { font-family: system-ui, sans-serif; line-height: 1.5; margin: 0 auto; max-width: 72rem; padding: 1rem; }
.suave { color: var(--suave); }
table { border-collapse: collapse; width: 100%; }
caption { text-align: left; font-weight: 600; padding: 0.5rem 0; }
th, td { border: 1px solid var(--suave); padding: 0.5rem; text-align: left; vertical-align: top; }
button { font: inherit; padding: 0.5rem 1rem; cursor: pointer; }
fieldset { margin: 1rem 0; }
label { display: block; padding: 0.25rem 0; }
a { color: var(--acento); }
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
<li><a href="/">Volver al panel</a> · <a href="/voz">Hablar por voz</a></li>
</ul>
</nav>
</header>
<main id="contenido" tabindex="-1">
<p id="resultado" role="status" aria-live="polite"></p>
<section id="datos" aria-labelledby="titulo-datos">
<h2 id="titulo-datos">Qué sabe y de dónde</h2>
<p>Total local: ${inventario.totales.ficheros} ficheros, ${tamano(inventario.totales.bytes)}.
Todo vive en esta máquina salvo las salidas declaradas en cada fila.</p>
<p><button type="button" data-accion="exportar" data-categoria="todo">Exportar todos mis datos</button>
<button type="button" data-accion="borrar" data-categoria="todo" aria-describedby="nota-todo">Borrar todo…</button></p>
<p class="suave" id="nota-todo">Borrar todo quita las categorías borrables; credenciales y ajustes se quedan, y se dice antes de confirmar.</p>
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
<input id="campo-token" type="password" autocomplete="off" spellcheck="false">
<button type="button" data-accion="guardar-token">Entrar con este token (sesión segura)</button>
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
