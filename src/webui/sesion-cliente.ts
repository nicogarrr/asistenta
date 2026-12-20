/**
 * Script de sesión que comparten panel, /voz y /privacidad.
 *
 * El token maestro ya no se guarda en el navegador: si llega una vez (el
 * fragmento `#paToken=` del lanzador, un `?token=` viejo de un marcador, o
 * el token que versiones anteriores dejaron en localStorage), se canjea en
 * `POST /api/sesion` por la cookie HttpOnly, se borra de la URL y de
 * localStorage, y a partir de ahí las llamadas van con la cookie
 * (`credentials: 'same-origin'`) y la cabecera anti-CSRF `X-Asistenta-Panel`.
 *
 * `window.asistentaSesion`:
 * - `listo`: promesa que resuelve 'ok' (canje hecho), 'sin' (había token y
 *   el PC lo rechazó) o 'desconocida' (no había token que canjear: puede que
 *   ya exista cookie de otra visita; se comprueba llamando a la API).
 * - `cabeceras(extra)`: cabeceras para fetch autenticado por cookie.
 * - `canjear(token)`: canje manual (formulario del panel, /privacidad).
 * - `cerrar()`: logout (revoca la sesión en el servidor y borra la cookie).
 * Al canjear bien avisa con el evento `asistenta:sesion` para que la página
 * recargue lo que hubiera fallado con 401 mientras tanto (Mini App incluida).
 */
export function renderSesionScript(): string {
  return `(function () {
  'use strict';
  var CLAVES_VIEJAS = ['asistenta.webui.token', 'asistenta-privacidad-token'];
  var CLAVE_MARCA = 'asistenta.webui.sesion';
  function borrarViejas() {
    for (var i = 0; i < CLAVES_VIEJAS.length; i += 1) {
      try { localStorage.removeItem(CLAVES_VIEJAS[i]); } catch (e) {}
    }
  }
  function marcar() {
    try { localStorage.setItem(CLAVE_MARCA, '1'); } catch (e) {}
    try { document.dispatchEvent(new CustomEvent('asistenta:sesion')); } catch (e) {}
  }
  function cabeceras(extra) {
    var h = { 'X-Asistenta-Panel': '1' };
    if (extra) for (var k in extra) h[k] = extra[k];
    return h;
  }
  function canjear(token) {
    return fetch('/api/sesion', {
      method: 'POST',
      headers: cabeceras({ 'Content-Type': 'application/json' }),
      credentials: 'same-origin',
      body: JSON.stringify({ token: token })
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (r.ok) { borrarViejas(); marcar(); return { ok: true, status: r.status }; }
        return {
          ok: false,
          status: r.status,
          error: d && typeof d.error === 'string' && d.error ? d.error : 'Error ' + r.status
        };
      });
    }, function () {
      return { ok: false, status: 0, error: 'Sin conexión con el PC.' };
    });
  }
  // Token de arranque: fragmento del lanzador, ?token= heredado o el que una
  // versión anterior dejó en localStorage. Se limpia la URL antes de canjear.
  var parametros = new URLSearchParams(window.location.search);
  var ancla = window.location.hash || '';
  var desdeLanzador = ancla.indexOf('#paToken=') === 0;
  var token = '';
  if (desdeLanzador) token = (new URLSearchParams(ancla.slice(1)).get('paToken') || '').trim();
  if (!token) token = (parametros.get('token') || '').trim();
  if (desdeLanzador || parametros.has('token')) {
    parametros.delete('token');
    var resto = parametros.toString();
    try {
      window.history.replaceState(
        null, '',
        window.location.pathname + (resto ? '?' + resto : '') + (desdeLanzador ? '' : ancla)
      );
    } catch (e) {}
  }
  if (!token) {
    for (var i = 0; i < CLAVES_VIEJAS.length && !token; i += 1) {
      try { token = (localStorage.getItem(CLAVES_VIEJAS[i]) || '').trim(); } catch (e) {}
    }
  }
  var listo;
  if (token) {
    listo = canjear(token).then(function (r) {
      // Rechazado (401/429): el token guardado ya no vale; se borra para no
      // reintentarlo en cada visita. Sin red (status 0) se conserva y se
      // reintenta en la próxima carga.
      if (!r.ok && r.status !== 0) borrarViejas();
      return r.ok ? 'ok' : 'sin';
    });
  } else {
    listo = Promise.resolve('desconocida');
  }
  window.asistentaSesion = {
    listo: listo,
    cabeceras: cabeceras,
    canjear: canjear,
    marcar: marcar,
    cerrar: function () {
      try { localStorage.removeItem(CLAVE_MARCA); } catch (e) {}
      borrarViejas();
      return fetch('/api/sesion', {
        method: 'DELETE',
        headers: cabeceras(),
        credentials: 'same-origin'
      }).catch(function () {});
    }
  };
})();`;
}
