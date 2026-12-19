import {
  RUTA_VOZ_LIVE,
  SUBPROTOCOLO_VOZ_LIVE,
  VERSION_PROTOCOLO_VOZ_LIVE,
} from './voz-live-protocolo.js';

// Reutiliza captura, detección de silencio, sesión y reproducción de /voz.
// Se abre un socket por turno: al cortar jamás se reenvía la grabación por HTTP.
export const VOZ_LLAMADA_JS = `async function enviarLlamadaV1(audio, mime, headers, signal, evento) {
  if (mime !== 'audio/wav') throw new Error('Este navegador no ha podido preparar el audio. Puedes probar la voz por turnos en /voz.');
  var pcm = new Uint8Array(await audio.arrayBuffer(), 44);
  if (signal.aborted) return;
  if (!pcm.length) throw new Error('No ha llegado audio.');
  var r = await fetch('${RUTA_VOZ_LIVE}/sesion', {
    method: 'POST', headers: headers, credentials: 'same-origin', signal: signal
  });
  if (!r.ok) throw new Error(r.status === 401 ? 'Vuelve a abrir la llamada desde el panel o Telegram.' : 'La llamada no está disponible.');
  var datos = await r.json();
  if (signal.aborted) return;
  if (!datos || typeof datos.tokenSesion !== 'string') throw new Error('No se pudo iniciar la sesión de voz.');
  return new Promise(function (ok, ko) {
    var url = new URL('${RUTA_VOZ_LIVE}', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    var ws = new WebSocket(url, '${SUBPROTOCOLO_VOZ_LIVE}');
    var id = 'panel-' + Math.random().toString(36).slice(2);
    var fase = 0, terminado = false, texto = '', trozos = [], bytes = 0, codec;
    function mandar(tipo, campos) {
      ws.send(JSON.stringify(Object.assign({ v: ${VERSION_PROTOCOLO_VOZ_LIVE}, tipo: tipo, ts: Date.now() }, campos)));
    }
    function cerrar(error) {
      if (terminado) return;
      terminado = true;
      signal.removeEventListener('abort', cancelar);
      try { ws.close(); } catch (_) {}
      if (error) ko(error); else ok();
    }
    function cancelar() {
      if (fase >= 2 && ws.readyState === WebSocket.OPEN) {
        try { mandar('interrumpir', { llamadaId: id, motivo: 'boton' }); } catch (_) {}
      }
      cerrar(new Error('Llamada cancelada.'));
    }
    signal.addEventListener('abort', cancelar, { once: true });
    if (signal.aborted) { cancelar(); return; }
    ws.onopen = function () {
      if (terminado) return;
      if (ws.protocol !== '${SUBPROTOCOLO_VOZ_LIVE}') { cerrar(new Error('Protocolo de llamada no disponible.')); return; }
      mandar('hola', { tokenSesion: datos.tokenSesion, cliente: { plataforma: 'pwa', nombre: 'panel' } });
    };
    ws.onclose = ws.onerror = function () { cerrar(new Error('Se ha cortado la llamada.')); };
    ws.onmessage = function (e) {
      if (terminado) return;
      try {
        var m = JSON.parse(e.data);
        if (m.v !== ${VERSION_PROTOCOLO_VOZ_LIVE}) return;
        if (m.tipo === 'error') { cerrar(new Error(m.mensaje || 'La llamada ha fallado.')); return; }
        if (m.tipo === 'bienvenida' && fase === 0) {
          fase = 1;
          mandar('iniciar-llamada', { llamadaId: id, modo: 'pulsar-para-hablar', idioma: 'es-ES' });
          return;
        }
        if (m.llamadaId !== id) return;
        if (m.tipo === 'estado' && m.estado === 'escuchando' && fase === 1) {
          fase = 2;
          var seq = 0;
          for (var i = 0; i < pcm.length; i += 16000) {
            var parte = pcm.subarray(i, i + 16000);
            var bin = '';
            for (var j = 0; j < parte.length; j += 8192) bin += String.fromCharCode.apply(null, parte.subarray(j, j + 8192));
            mandar('audio', { llamadaId: id, seq: seq++, codec: 'pcm16', sampleRate: 16000, canales: 1,
              duracionMs: Math.max(10, Math.round(parte.length / 32)), datosBase64: btoa(bin) });
          }
          mandar('fin-de-habla', { llamadaId: id, ultimaSeq: seq - 1 });
        } else if (fase === 2) {
          if (m.tipo === 'interrumpido') {
            evento({ tipo: 'fin', detenido: true });
            cerrar();
          } else if (m.tipo === 'estado') evento(m);
          else if (m.tipo === 'final') evento({ tipo: 'oido', oido: m.texto });
          else if (m.tipo === 'respuesta-texto' && typeof m.delta === 'string') {
            texto += m.delta;
            if (m.delta) evento({ tipo: 'actividad' });
          } else if (m.tipo === 'audio-tts' && typeof m.datosBase64 === 'string' && bytes < 4000000) {
            codec = m.codec;
            var trozo = atob(m.datosBase64);
            bytes += trozo.length;
            trozos.push(trozo);
            if (trozo.length) evento({ tipo: 'actividad' });
          } else if (m.tipo === 'fin-respuesta') {
            var tipos = { wav: 'audio/wav', mp3: 'audio/mpeg', aac: 'audio/aac', opus: 'audio/ogg' };
            evento({ tipo: 'frase', texto: texto, audio: bytes < 4000000 && trozos.length && tipos[codec]
              ? { data: btoa(trozos.join('')), mime: tipos[codec] } : null });
            evento({ tipo: 'fin', text: texto });
            cerrar();
          }
        }
      } catch (error) { cerrar(error); }
    };
  });
}`;
