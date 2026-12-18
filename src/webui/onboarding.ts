/**
 * Guía de primer uso del panel (onboarding): bienvenida y avatar, instalar la
 * PWA en el móvil, hablar por voz, objetivos y listo. Se muestra una vez por
 * navegador (tras guardar el token, para no tapar ese paso) y se puede reabrir
 * con el botón «Guía». El estado vive en localStorage; saltarla también cuenta
 * como vista, que nadie quiere una guía que persigue.
 */

export const ONBOARDING_CLAVE = 'asistenta.onboarding.v1';

export interface PasoOnboarding {
  id: 'bienvenida' | 'instalar' | 'voz' | 'objetivos' | 'listo';
  titulo: string;
  texto: string;
}

export const PASOS_ONBOARDING: readonly PasoOnboarding[] = [
  {
    id: 'bienvenida',
    titulo: 'Hola, soy tu asistente',
    texto:
      'Puedes escribirme en el chat, hablarme por voz y pedirme que siga tus objetivos. ' +
      'Ponme nombre, avatar y color a tu gusto: se guardan solo en este navegador.',
  },
  {
    id: 'instalar',
    titulo: 'Llévame en el móvil',
    texto:
      'Instala Asistenta como app: icono en la pantalla de inicio, pantalla completa y ' +
      'atajos directos a Voz, Chat y Objetivos. Sin tiendas y sin cuenta nueva.',
  },
  {
    id: 'voz',
    titulo: 'Háblame, te escucho',
    texto:
      'En Voz pulsa el orbe y habla. Con «Manos libres» corto sola cuando te callas, y ' +
      'si me interrumpes hablando encima (o tocando el orbe) me callo y te escucho.',
  },
  {
    id: 'objetivos',
    titulo: 'Objetivos que avanzan',
    texto:
      'Pídeme un objetivo («quiero correr 10 km en junio») y lo sigo en la tarjeta de ' +
      'Objetivos con su avance. Las aprobaciones importantes siempre te las pregunto antes.',
  },
  {
    id: 'listo',
    titulo: 'Todo listo',
    texto:
      'Ya está. Puedes reabrir esta guía cuando quieras con el botón «Guía» de arriba, ' +
      'y cambiar mi avatar desde el primer paso.',
  },
];

export interface EstadoOnboarding {
  version: 1;
  /** Índice del paso actual (0..PASOS_ONBOARDING.length-1). */
  paso: number;
  completado: boolean;
}

export const ONBOARDING_INICIAL: EstadoOnboarding = { version: 1, paso: 0, completado: false };

export function normalizarOnboarding(raw: unknown): EstadoOnboarding {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...ONBOARDING_INICIAL };
  }
  const r = raw as Record<string, unknown>;
  const pasoCrudo = typeof r.paso === 'number' && Number.isFinite(r.paso) ? Math.floor(r.paso) : 0;
  const paso = Math.max(0, Math.min(PASOS_ONBOARDING.length - 1, pasoCrudo));
  return { version: 1, paso, completado: r.completado === true };
}

export function parseOnboarding(raw: string | null | undefined): EstadoOnboarding {
  if (!raw) return { ...ONBOARDING_INICIAL };
  try {
    return normalizarOnboarding(JSON.parse(raw));
  } catch {
    return { ...ONBOARDING_INICIAL };
  }
}

export function serializarOnboarding(estado: EstadoOnboarding): string {
  return JSON.stringify(normalizarOnboarding(estado));
}

/** Siguiente paso; desde el último, la guía queda completada. */
export function siguienteOnboarding(estado: EstadoOnboarding): EstadoOnboarding {
  const e = normalizarOnboarding(estado);
  if (e.paso >= PASOS_ONBOARDING.length - 1) return { ...e, completado: true };
  return { ...e, paso: e.paso + 1 };
}

export function anteriorOnboarding(estado: EstadoOnboarding): EstadoOnboarding {
  const e = normalizarOnboarding(estado);
  return { ...e, paso: Math.max(0, e.paso - 1), completado: false };
}

/** Saltar = vista: no volver a perseguir en cada visita. */
export function saltarOnboarding(estado: EstadoOnboarding): EstadoOnboarding {
  return { ...normalizarOnboarding(estado), completado: true };
}

export function progresoOnboarding(estado: EstadoOnboarding): {
  actual: number;
  total: number;
  porcentaje: number;
} {
  const e = normalizarOnboarding(estado);
  const total = PASOS_ONBOARDING.length;
  const actual = e.completado ? total : e.paso + 1;
  return { actual, total, porcentaje: Math.round((actual / total) * 100) };
}

/**
 * ¿Mostrar la guía al cargar? Solo si no se completó y ya hay token: sin token,
 * lo primero es ese paso y la guía no debe taparlo.
 */
export function debeMostrarOnboarding(
  estado: EstadoOnboarding,
  contexto: { hayToken: boolean },
): boolean {
  return contexto.hayToken && !normalizarOnboarding(estado).completado;
}

/** HTML de la guía (diálogo modal nativo: foco y Escape gratis). */
export function renderOnboardingHtml(): string {
  const pasos = PASOS_ONBOARDING.map(
    (p, i) => `      <section class="guia-paso" data-guia-paso="${p.id}" ${i === 0 ? '' : 'hidden'}>
        <h3>${p.titulo}</h3>
        <p>${p.texto}</p>
        ${p.id === 'bienvenida' ? renderControlesAvatar() : ''}
        ${p.id === 'instalar' ? renderControlesInstalar() : ''}
        ${p.id === 'voz' ? '<p><a class="guia-enlace" href="/voz">Abrir Voz ahora</a></p>' : ''}
        ${p.id === 'objetivos' ? '<p><a class="guia-enlace" href="#tarjeta-objetivos" data-guia-cerrar>Ver mis objetivos</a></p>' : ''}
      </section>`,
  ).join('\n');
  return `  <dialog id="guia" class="guia" aria-labelledby="guia-titulo">
    <div class="guia-cabecera">
      <span class="marca-icono guia-avatar" data-avatar aria-hidden="true">A</span>
      <div>
        <h2 id="guia-titulo">Primeros pasos con <span data-avatar-nombre>Asistenta</span></h2>
        <p class="guia-progreso-texto" id="guia-progreso-texto" role="status"></p>
      </div>
    </div>
    <div class="guia-barra" aria-hidden="true"><span id="guia-barra-relleno"></span></div>
${pasos}
    <div class="guia-botones">
      <button id="guia-saltar" type="button">Saltar</button>
      <span class="guia-hueco"></span>
      <button id="guia-atras" type="button">Atrás</button>
      <button id="guia-siguiente" type="button" class="guia-primario">Siguiente</button>
    </div>
  </dialog>`;
}

function renderControlesAvatar(): string {
  return `<div class="guia-avatar-controles">
          <label>Nombre
            <input id="guia-nombre" type="text" maxlength="24" autocomplete="off" />
          </label>
          <label>Estilo
            <select id="guia-estilo">
              <option value="orbe">Orbe (A)</option>
              <option value="inicial">Inicial del nombre</option>
              <option value="emoji">Emoji</option>
            </select>
          </label>
          <div class="guia-opciones" id="guia-emojis" role="group" aria-label="Emoji del avatar"></div>
          <div class="guia-opciones" id="guia-colores" role="group" aria-label="Color del avatar"></div>
        </div>`;
}

function renderControlesInstalar(): string {
  return `<p><button id="guia-instalar" type="button" class="guia-primario" hidden>Instalar Asistenta</button></p>
        <p class="guia-nota" id="guia-instalar-nota">Si no aparece el botón: en Android, menú ⋮ → «Instalar aplicación»; en iPhone, Compartir → «Añadir a pantalla de inicio».</p>
        <p><button id="guia-push" type="button" class="guia-primario" hidden>Activar avisos en este dispositivo</button>
        <button id="guia-push-prueba" type="button" hidden>Mandar aviso de prueba</button></p>
        <p class="guia-nota" id="guia-push-nota" hidden></p>`;
}

/**
 * Script de la guía + botón de instalar (también fuera de la guía, en la
 * cabecera). Captura `beforeinstallprompt` en cuanto llega: si se pierde, el
 * navegador no lo reofrece hasta la siguiente visita.
 */
export function renderOnboardingScript(): string {
  const datos = JSON.stringify({
    clave: ONBOARDING_CLAVE,
    pasos: PASOS_ONBOARDING.map((p) => p.id),
  });
  return `(function () {
  'use strict';
  var D = ${datos};
  var dialogo = document.getElementById('guia');
  if (!dialogo) return;
  var estado = { version: 1, paso: 0, completado: false };
  try {
    var guardado = JSON.parse(localStorage.getItem(D.clave) || 'null');
    if (guardado && typeof guardado === 'object') {
      estado.paso = Math.max(0, Math.min(D.pasos.length - 1, Math.floor(guardado.paso) || 0));
      estado.completado = guardado.completado === true;
    }
  } catch (e) {}
  function guardar() {
    try { localStorage.setItem(D.clave, JSON.stringify(estado)); } catch (e) {}
  }
  var secciones = dialogo.querySelectorAll('[data-guia-paso]');
  var textoProgreso = document.getElementById('guia-progreso-texto');
  var relleno = document.getElementById('guia-barra-relleno');
  var botonAtras = document.getElementById('guia-atras');
  var botonSiguiente = document.getElementById('guia-siguiente');
  function pintar() {
    for (var i = 0; i < secciones.length; i += 1) secciones[i].hidden = i !== estado.paso;
    textoProgreso.textContent = 'Paso ' + (estado.paso + 1) + ' de ' + D.pasos.length;
    relleno.style.width = Math.round(((estado.paso + 1) / D.pasos.length) * 100) + '%';
    botonAtras.disabled = estado.paso === 0;
    botonSiguiente.textContent = estado.paso === D.pasos.length - 1 ? 'Empezar' : 'Siguiente';
  }
  function abrir() {
    pintar();
    sincronizarAvatar();
    if (typeof dialogo.showModal === 'function') { if (!dialogo.open) dialogo.showModal(); }
    else dialogo.setAttribute('open', '');
  }
  function cerrar(completada) {
    if (completada) { estado.completado = true; guardar(); }
    if (typeof dialogo.close === 'function' && dialogo.open) dialogo.close();
    else dialogo.removeAttribute('open');
  }
  botonSiguiente.addEventListener('click', function () {
    if (estado.paso >= D.pasos.length - 1) cerrar(true);
    else { estado.paso += 1; guardar(); pintar(); }
  });
  botonAtras.addEventListener('click', function () {
    estado.paso = Math.max(0, estado.paso - 1);
    estado.completado = false;
    guardar();
    pintar();
  });
  document.getElementById('guia-saltar').addEventListener('click', function () { cerrar(true); });
  dialogo.addEventListener('cancel', function () { cerrar(true); });
  var enlacesCerrar = dialogo.querySelectorAll('[data-guia-cerrar]');
  for (var c = 0; c < enlacesCerrar.length; c += 1) {
    enlacesCerrar[c].addEventListener('click', function () { cerrar(true); });
  }
  var abridores = document.querySelectorAll('[data-abrir-guia]');
  for (var a = 0; a < abridores.length; a += 1) {
    abridores[a].addEventListener('click', function () {
      estado.paso = 0;
      abrir();
    });
  }

  // Avatar: controles del primer paso, sincronizados con window.asistentaAvatar.
  var campoNombre = document.getElementById('guia-nombre');
  var campoEstilo = document.getElementById('guia-estilo');
  var cajaEmojis = document.getElementById('guia-emojis');
  var cajaColores = document.getElementById('guia-colores');
  function sincronizarAvatar() {
    if (!window.asistentaAvatar || !campoNombre) return;
    var actual = window.asistentaAvatar.cargar();
    campoNombre.value = actual.nombre;
    campoEstilo.value = actual.estilo;
    cajaEmojis.hidden = actual.estilo !== 'emoji';
    var botones = cajaEmojis.querySelectorAll('button');
    for (var i = 0; i < botones.length; i += 1) {
      botones[i].setAttribute('aria-pressed', botones[i].getAttribute('data-emoji') === actual.emoji ? 'true' : 'false');
    }
    var colores = cajaColores.querySelectorAll('button');
    for (var j = 0; j < colores.length; j += 1) {
      colores[j].setAttribute('aria-pressed', colores[j].getAttribute('data-color') === actual.color ? 'true' : 'false');
    }
  }
  if (window.asistentaAvatar && campoNombre) {
    window.asistentaAvatar.emojis.forEach(function (emoji) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = emoji;
      b.setAttribute('data-emoji', emoji);
      b.setAttribute('aria-label', 'Emoji ' + emoji);
      b.addEventListener('click', function () {
        window.asistentaAvatar.guardar({ emoji: emoji, estilo: 'emoji' });
        sincronizarAvatar();
      });
      cajaEmojis.appendChild(b);
    });
    Object.keys(window.asistentaAvatar.colores).forEach(function (nombreColor) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'guia-color';
      b.style.background = window.asistentaAvatar.colores[nombreColor];
      b.setAttribute('data-color', nombreColor);
      b.setAttribute('aria-label', 'Color ' + nombreColor);
      b.addEventListener('click', function () {
        window.asistentaAvatar.guardar({ color: nombreColor });
        sincronizarAvatar();
      });
      cajaColores.appendChild(b);
    });
    campoNombre.addEventListener('input', function () {
      window.asistentaAvatar.guardar({ nombre: campoNombre.value });
    });
    campoEstilo.addEventListener('change', function () {
      window.asistentaAvatar.guardar({ estilo: campoEstilo.value });
      sincronizarAvatar();
    });
  }

  // Instalar la PWA: el evento llega una vez; se guarda para la guía y la cabecera.
  var eventoInstalar = null;
  var botonesInstalar = document.querySelectorAll('[data-instalar], #guia-instalar');
  function pintarInstalar() {
    var instalada = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
    for (var i = 0; i < botonesInstalar.length; i += 1) {
      botonesInstalar[i].hidden = !eventoInstalar || instalada;
    }
    var nota = document.getElementById('guia-instalar-nota');
    if (nota && instalada) nota.textContent = 'Ya la tienes instalada en este dispositivo.';
  }
  window.addEventListener('beforeinstallprompt', function (evento) {
    evento.preventDefault();
    eventoInstalar = evento;
    pintarInstalar();

  // Avisos push (encendidos salvo PA_PUSH=0 en el PC): el botón solo aparece si el panel los
  // tiene encendidos y el navegador los soporta. En iPhone hace falta la app
  // instalada en pantalla de inicio (iOS 16.4+); sin instalar no hay push.
  var botonPush = document.getElementById('guia-push');
  var botonPushPrueba = document.getElementById('guia-push-prueba');
  var notaPush = document.getElementById('guia-push-nota');
  function tokenPanel() {
    try { return (localStorage.getItem('asistenta.webui.token') || '').trim(); } catch (e) { return ''; }
  }
  function apiPush(ruta, cuerpo) {
    return fetch(ruta, {
      method: cuerpo ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + tokenPanel(),
        'Content-Type': 'application/json'
      },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined
    }).then(function (r) { return r.json().catch(function () { return {}; }); });
  }
  function claveABytes(clave) {
    var relleno = '='.repeat((4 - (clave.length % 4)) % 4);
    var base64 = (clave + relleno).replace(/-/g, '+').replace(/_/g, '/');
    var crudo = atob(base64);
    var bytes = new Uint8Array(crudo.length);
    for (var i = 0; i < crudo.length; i += 1) bytes[i] = crudo.charCodeAt(i);
    return bytes;
  }
  function decirPush(texto) {
    if (!notaPush) return;
    notaPush.hidden = !texto;
    notaPush.textContent = texto || '';
  }
  // App nativa Capacitor (movil/): el bridge inyecta window.Capacitor también
  // en el panel remoto. Aquí sí hay sesión del panel, así que el registro de
  // tokens APNs/FCM/VoIP se hace desde la guía, no desde la cáscara.
  var capPlugins = (window.Capacitor && window.Capacitor.Plugins) || {};
  var esAppNativa = !!(capPlugins.PushNotifications && capPlugins.AsistentaLlamada);
  if (esAppNativa && botonPush) {
    var plataformaNativa = window.Capacitor.getPlatform ? window.Capacitor.getPlatform() : '';
    function registrarDispositivo(tipo, token) {
      if (!tipo || !token) return;
      apiPush('/api/push/nativo/registrar', {
        dispositivo: { tipo: tipo, token: token },
        etiqueta: plataformaNativa || 'móvil'
      }).then(function (r) {
        if (r && r.ok) {
          botonPush.textContent = 'Llamadas y avisos activados en este móvil ✓';
          botonPush.disabled = true;
          if (botonPushPrueba) botonPushPrueba.hidden = false;
          decirPush('Listo: este móvil puede recibir avisos y llamadas de Asistenta.');
        }
      }).catch(function () {});
    }
    capPlugins.PushNotifications.addListener('registration', function (evento) {
      registrarDispositivo(plataformaNativa === 'ios' ? 'apns' : 'fcm', evento && evento.value);
    });
    capPlugins.AsistentaLlamada.addListener('tokenPush', function (evento) {
      if (evento) registrarDispositivo(evento.tipo, evento.token);
    });
    capPlugins.AsistentaLlamada.addListener('llamadaContestada', function () {
      window.location.assign('/voz?llamar=1');
    });
    if (capPlugins.App && capPlugins.App.addListener) {
      capPlugins.App.addListener('appUrlOpen', function (evento) {
        var url = evento && evento.url ? String(evento.url) : '';
        if (url.indexOf('asistenta://llamar') === 0 || url.indexOf('asistenta://voz') === 0) {
          window.location.assign('/voz?llamar=1');
        }
      });
    }
    capPlugins.PushNotifications.addListener('pushNotificationActionPerformed', function (evento) {
      if (evento && evento.actionId === 'CONTESTAR') window.location.assign('/voz?llamar=1');
    });
    apiPush('/api/push/nativo').then(function (datos) {
      if (!datos.activo) {
        decirPush('App nativa detectada. Para llamadas como llamada del sistema, pon PA_PUSH_NATIVO=1 y tus claves APNs/FCM en el PC (docs/movil-nativo-tiendas.md).');
        return;
      }
      botonPush.hidden = false;
      botonPush.textContent = 'Activar llamadas y avisos en este móvil';
    }).catch(function () {});
    botonPush.addEventListener('click', function () {
      botonPush.disabled = true;
      decirPush('Pidiendo permisos de notificaciones, micrófono y Bluetooth…');
      var pasos = [];
      if (capPlugins.AsistentaLlamada.requestPermissions) {
        pasos.push(capPlugins.AsistentaLlamada.requestPermissions().catch(function () {}));
      }
      pasos.push(capPlugins.AsistentaLlamada.preparar().catch(function () {}));
      Promise.all(pasos).then(function () {
        return capPlugins.PushNotifications.requestPermissions();
      }).then(function (permiso) {
        if (permiso && permiso.receive === 'denied') throw new Error('permiso denegado');
        return capPlugins.PushNotifications.register();
      }).then(function () {
        decirPush('Registrando este móvil en tu PC…');
      }).catch(function (e) {
        botonPush.disabled = false;
        decirPush('No se pudo activar: ' + (e && e.message ? e.message : 'error') + '.');
      });
    });
    if (botonPushPrueba) {
      botonPushPrueba.addEventListener('click', function () {
        apiPush('/api/push/prueba', {}).then(function (r) {
          decirPush(r.ok ? 'Aviso de prueba enviado.' : 'No salió el aviso: revisa PA_PUSH_NATIVO y las claves APNs/FCM en el PC.');
        }).catch(function () { decirPush('No salió el aviso de prueba.'); });
      });
    }
  }
  if (!esAppNativa && botonPush && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) {
    function pintarPushActivo() {
      botonPush.textContent = 'Avisos activados en este dispositivo ✓';
      botonPush.disabled = true;
      if (botonPushPrueba) botonPushPrueba.hidden = false;
    }
    function registrarPush(sub) {
      return apiPush('/api/push/suscribir', {
        suscripcion: sub.toJSON(),
        etiqueta: navigator.platform || 'móvil'
      }).then(function (r) {
        if (r && r.ok) pintarPushActivo();
        return r;
      });
    }
    apiPush('/api/push/clave').then(function (datos) {
      if (!datos.activo || !datos.clavePublica) return;
      botonPush.hidden = false;
      return navigator.serviceWorker.ready.then(function (registro) {
        return registro.pushManager.getSubscription().then(function (sub) {
          if (sub) {
            // Auto-reparación silenciosa: re-registrar la suscripción actual
            // en el PC (idempotente por endpoint) cubre claves rotadas por el
            // navegador y un estado push perdido en el PC, sin pedir nada.
            return registrarPush(sub).catch(function () { pintarPushActivo(); });
          }
          // Sin suscripción pero con permiso ya concedido (rotación que la
          // borró, datos del sitio limpiados): recrearla sin preguntar otra
          // vez. Sin permiso concedido no se toca nada: eso es del botón.
          if (Notification.permission === 'granted') {
            return registro.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: claveABytes(datos.clavePublica)
            }).then(registrarPush).catch(function () {});
          }
          return undefined;
        });
      });
    }).catch(function () {});
    botonPush.addEventListener('click', function () {
      botonPush.disabled = true;
      decirPush('Pidiendo permiso de notificaciones…');
      Notification.requestPermission().then(function (permiso) {
        if (permiso !== 'granted') throw new Error('permiso denegado');
        return apiPush('/api/push/clave');
      }).then(function (datos) {
        if (!datos.clavePublica) throw new Error('push apagado en el PC');
        return navigator.serviceWorker.ready.then(function (registro) {
          return registro.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: claveABytes(datos.clavePublica)
          });
        });
      }).then(function (sub) {
        return apiPush('/api/push/suscribir', {
          suscripcion: sub.toJSON(),
          etiqueta: navigator.platform || 'móvil'
        });
      }).then(function (r) {
        if (!r.ok) throw new Error(r.error || 'no se pudo guardar');
        botonPush.textContent = 'Avisos activados en este dispositivo ✓';
        if (botonPushPrueba) botonPushPrueba.hidden = false;
        decirPush('Listo: te avisaré aquí aunque la app esté cerrada.');
      }).catch(function (e) {
        botonPush.disabled = false;
        decirPush('No se pudo activar: ' + (e && e.message ? e.message : 'error') + '. En iPhone, instala primero la app en pantalla de inicio.');
      });
    });
    if (botonPushPrueba) {
      botonPushPrueba.addEventListener('click', function () {
        apiPush('/api/push/prueba', {}).then(function (r) {
          decirPush(r.ok ? 'Aviso de prueba enviado.' : 'No salió el aviso: revisa que PA_PUSH no está a 0 en el PC.');
        }).catch(function () { decirPush('No salió el aviso de prueba.'); });
      });
    }
  }
  });
  window.addEventListener('appinstalled', function () {
    eventoInstalar = null;
    pintarInstalar();
  });
  for (var b = 0; b < botonesInstalar.length; b += 1) {
    botonesInstalar[b].addEventListener('click', function () {
      if (!eventoInstalar) return;
      eventoInstalar.prompt();
      eventoInstalar.userChoice.then(function () {
        eventoInstalar = null;
        pintarInstalar();
      }).catch(function () {});
    });
  }
  pintarInstalar();

  // Primer uso: solo con token guardado, para no tapar ese paso. El token de
  // la URL lo guarda otro script que corre DESPUÉS de este durante la carga;
  // si el chequeo se hace aquí a secas, la primera visita con ?token= nunca
  // abre la guía (solo se abría a partir de la segunda visita). Esperar al
  // load deja que el token ya esté guardado.
  function autoAbrirPrimerUso() {
    var hayToken = false;
    try { hayToken = !!(localStorage.getItem('asistenta.webui.token') || '').trim(); } catch (e) {}
    if (hayToken && !estado.completado) abrir();
  }
  if (document.readyState === 'complete') autoAbrirPrimerUso();
  else window.addEventListener('load', autoAbrirPrimerUso);
})();`;
}
