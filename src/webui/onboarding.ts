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
        <p class="guia-nota" id="guia-instalar-nota">Si no aparece el botón: en Android, menú ⋮ → «Instalar aplicación»; en iPhone, Compartir → «Añadir a pantalla de inicio».</p>`;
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

  // Primer uso: solo con token guardado, para no tapar ese paso.
  var hayToken = false;
  try { hayToken = !!(localStorage.getItem('asistenta.webui.token') || '').trim(); } catch (e) {}
  if (hayToken && !estado.completado) abrir();
})();`;
}
