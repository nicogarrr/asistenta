/** Lectura explícita en /voz: ni conversación, ni síntesis, ni herramientas. */
export const VOZ_ENCARGO_JS = `
  (function montarUltimoEncargo() {
    var control = document.getElementById('ver-ultimo-encargo');
    var resultado = document.getElementById('estado-ultimo-encargo');
    if (!control || !resultado) return;
    var activa = null;
    var volverAbrir = false;
    var fallo = 'No se pudo consultar el último encargo.';

    function terminar(peticion) {
      if (activa !== peticion) return false;
      activa = null;
      clearTimeout(peticion.reloj);
      control.disabled = false;
      control.removeAttribute('aria-busy');
      return true;
    }
    function ocultar() {
      if (activa) {
        var peticion = activa;
        terminar(peticion);
        peticion.corte.abort();
      }
      resultado.textContent = '';
    }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') ocultar();
    });
    window.addEventListener('pagehide', ocultar);
    window.addEventListener('storage', function (e) {
      if (e.key !== 'asistenta.webui.sesion' && e.key !== null) return;
      volverAbrir = true;
      ocultar();
    });

    control.addEventListener('click', async function () {
      if (activa || document.visibilityState === 'hidden') return;
      // Un toque muy rápido puede llegar antes de que el canje inicial
      // resuelva: esperar ese estado (sin pisar un 'ok' posterior).
      if (sesion && sesionEstado === 'desconocida') sesionEstado = await sesion.listo;
      resultado.textContent = '';
      if (sinSesion() || volverAbrir) {
        resultado.textContent = 'Vuelve a abrir Voz desde tu chat para consultar el encargo.';
        return;
      }
      if (navigator.onLine === false) {
        resultado.textContent = 'Sin conexión para consultar el último encargo.';
        return;
      }

      var peticion = { corte: new AbortController(), reloj: null };
      activa = peticion;
      control.disabled = true;
      control.setAttribute('aria-busy', 'true');
      resultado.textContent = 'Consultando el último encargo…';
      peticion.reloj = setTimeout(function () {
        if (!terminar(peticion)) return;
        peticion.corte.abort();
        resultado.textContent = fallo;
      }, 8000);
      var texto = fallo;
      try {
        var r = await fetch('/api/seguimiento?vista=ultimo-encargo', {
          method: 'GET',
          headers: cabeceras(),
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: peticion.corte.signal
        });
        if (r.status === 401 || r.status === 403) {
          texto = 'Vuelve a abrir Voz desde tu chat para consultar el encargo.';
        } else if (r.ok) {
          var d = await r.json();
          if (d && Object.keys(d).length === 1 && typeof d.text === 'string' && d.text.trim() && d.text.length <= 800) {
            texto = d.text;
          }
        }
      } catch (e) {
        // No reutilizar un estado anterior ni ofrecer repetir la orden.
      }
      if (!terminar(peticion)) return;
      if (volverAbrir || document.visibilityState === 'hidden') {
        resultado.textContent = '';
        return;
      }
      resultado.textContent = texto;
    });
  })();
`;
