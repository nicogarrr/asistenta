import { sliceSafe } from '../text.js';
import {
  admitePrueba,
  comprobarLectura,
  MOTIVO_PRUEBA,
  type PruebaDeps,
  prepararPrueba,
} from './comprobar.js';
import { diagnosticarConexiones, estadoFichaLocal, textoDiagnostico } from './diagnostico.js';
import {
  CONECTORES,
  type Conector,
  type Ficha,
  type RegistroConexiones,
  type ResultadoRevocacion,
} from './ficha.js';

/**
 * /conexiones, pieza 3: el texto y los botones del panel, y qué hace cada botón.
 * La navegación es local. Solo el dueño en privado puede solicitar expresamente
 * una prueba de lectura o revocar una ficha. Ningún botón concede permisos:
 * la autorización se completa en el PC mediante los flujos existentes.
 */
export const CONEXIONES_CALLBACK_PREFIX = 'cx:';
export const CB_REVOCAR = `${CONEXIONES_CALLBACK_PREFIX}rv:`;
export const CB_REVOCAR_TODO = `${CONEXIONES_CALLBACK_PREFIX}rt`;
export const CB_LISTA = `${CONEXIONES_CALLBACK_PREFIX}ls`;
export const CB_HISTORIAL = `${CONEXIONES_CALLBACK_PREFIX}hs`;
export const CB_APPS = `${CONEXIONES_CALLBACK_PREFIX}apps`;
const CONECTAR_APP = { label: 'Conectar una app', action: CB_APPS };
// Sigue atendiendo los mensajes que ya se enviaron con el botón anterior.
export const CB_CONECTAR_GITHUB = `${CONEXIONES_CALLBACK_PREFIX}cn:github`;

export const GUIA_CONECTAR_GITHUB =
  'Para conectar GitHub (solo lectura, solo los repos que elijas) ejecuta en tu PC:\n' +
  'pa conexiones conectar github dueño/repo\n' +
  'Te pedirá el token sin que se vea. No lo pegues aquí en el chat: si lo haces, revócalo en GitHub y crea otro.';

export interface Vista {
  text: string;
  buttons: Array<{ label: string; action: string }>;
}

const NOMBRE: Record<Ficha['conector'], string> = {
  github: 'GitHub',
  gmail: 'Gmail',
  calendario: 'Calendario',
  drive: 'Drive',
  mensajeria: 'Mensajería',
};
const ESTADO: Record<ReturnType<typeof estadoFichaLocal>, string> = {
  apagado: 'lectura apagada',
  sin_verificar: 'permiso de Google sin verificar · pa conexiones oauth',
  no_conectada: 'no conectada',
  pendiente: 'pendiente de tu autorización',
  conectada: 'conectada ✓',
  caducada: 'caducada: hay que reconectar',
  revocada: 'revocada',
};

function recortar(texto: string, max: number): string {
  const limpio = texto.replace(/\s+/g, ' ').trim();
  return limpio.length > max ? `${sliceSafe(limpio, max - 1)}…` : limpio;
}

function linea(f: Ficha, env: Record<string, string | undefined>): string {
  const partes = [
    `${NOMBRE[f.conector]}${f.cuenta ? ` (${recortar(f.cuenta, 60)})` : ''}`,
    ESTADO[estadoFichaLocal(f, env)],
  ];
  if (f.estado === 'conectada') {
    partes.push(
      f.alcances.includes('escribir')
        ? 'lectura y escritura'
        : f.alcances.includes('leer')
          ? 'solo lectura'
          : 'sin permisos',
    );
    if (f.recursos.length > 0) partes.push(`solo: ${recortar(f.recursos.join(', '), 80)}`);
  }
  return `• ${partes.join(' · ')}`;
}

/**
 * Cuentas con algo que hacer: las no revocadas (revocar) y las revocadas cuyo token local no se
 * pudo borrar (reintentar el borrado). Una revocada y limpia no tiene nada que quitar.
 */
function revocables(fichas: Ficha[]): Ficha[] {
  return fichas.filter((f) => f.estado !== 'revocada' || f.tokenSinBorrar);
}

export function vistaConexiones(
  registro: RegistroConexiones,
  aviso?: string,
  env: Record<string, string | undefined> = process.env,
): Vista {
  const fichas = registro.listar();
  const cabecera = aviso ? `${aviso}\n\n` : '';
  if (fichas.length === 0) {
    return {
      text: `${cabecera}No hay ninguna cuenta conectada. Todo está apagado: no leo ni toco ninguna cuenta tuya.`,
      buttons: [{ ...CONECTAR_APP }],
    };
  }
  const buttons = revocables(fichas).map((f) => ({
    label: `${f.estado === 'revocada' ? 'Reintentar borrar la clave de' : 'Revocar'} ${NOMBRE[f.conector]}${f.cuenta ? ` (${recortar(f.cuenta, 20)})` : ''}`,
    action: `${CB_REVOCAR}${f.id}`,
  }));
  if (buttons.length > 1) buttons.push({ label: 'Revocar todo', action: CB_REVOCAR_TODO });
  if (registro.usos().length > 0) buttons.push({ label: 'Historial', action: CB_HISTORIAL });
  buttons.push({ ...CONECTAR_APP });
  return {
    text: `${cabecera}Cuentas conectadas:\n${fichas.map((f) => linea(f, env)).join('\n')}`,
    buttons,
  };
}

export const HISTORIAL_MAX = 15;

/** Los últimos usos de las cuentas, el más reciente primero. Sin tokens ni contenido de terceros. */
export function vistaHistorial(registro: RegistroConexiones): Vista {
  const usos = registro.usos().slice(-HISTORIAL_MAX).reverse();
  const volver = [{ label: 'Volver', action: CB_LISTA }];
  if (usos.length === 0) return { text: 'Todavía no he usado ninguna cuenta.', buttons: volver };
  const fecha = new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const filas = usos.map((u) => {
    const f = registro.ver(u.ficha);
    const nombre = f ? NOMBRE[f.conector] : 'Cuenta borrada';
    const que = `${u.accion}${u.recurso ? ` ${u.recurso}` : ''}`;
    const estado = !u.ok ? 'denegado' : u.motivo === MOTIVO_PRUEBA ? 'prueba solicitada' : 'hecho';
    return `• ${fecha.format(new Date(u.at))} · ${nombre} · ${que} · ${estado}`;
  });
  return { text: `Últimos usos de tus cuentas:\n${filas.join('\n')}`, buttons: volver };
}

function resumen(r: ResultadoRevocacion, f: Ficha | undefined): string {
  const nombre = f ? NOMBRE[f.conector] : 'La cuenta';
  if (f?.vinculada) {
    const aviso = r.tokenBorrado ? '' : ' No se ha podido confirmar el borrado local.';
    return `${nombre}: ficha local revocada.${aviso} Para retirar el permiso compartido de Google: «pa google desconectar».`;
  }
  const partes = [
    r.proveedor === 'ya_revocada'
      ? `${nombre} ya estaba revocada.`
      : `${nombre}: revocada. Ya no puedo leerla ni usarla.`,
  ];
  if (!r.tokenBorrado) {
    partes.push('Ojo: no he podido borrar la clave guardada; no se usará, pero revísala.');
  }
  if (r.proveedor === 'fallo') {
    partes.push('No he podido avisar al proveedor: revoca el acceso también desde su web.');
  } else if (r.proveedor === 'no_aplica') {
    partes.push('Revoca el acceso también desde la web del proveedor.');
  }
  return partes.join(' ');
}

const APP_NOMBRE: Record<Conector, string> = { ...NOMBRE, mensajeria: 'Telegram (bot)' };
const APP_ALCANCE: Record<Conector, string> = {
  github: 'PR abiertas de los repositorios que elijas. La prueba consulta solo el primero.',
  gmail: 'Cabeceras de correo; con la API, también el extracto. Solo cuando lo pidas.',
  calendario: 'Título y hora de los eventos del calendario principal.',
  drive: 'Búsqueda por nombre y lectura de archivos bajo petición. La prueba no abre documentos.',
  mensajeria: 'Canal, chat y fecha de un bot de Telegram dedicado. No da acceso a WhatsApp.',
};

function pasosEnPC(c: Conector, f?: Ficha): string {
  if (c === 'github')
    return 'Elige los repositorios y usa un token de solo lectura. En el PC:\npa conexiones conectar github dueño/repo';
  if (c === 'mensajeria')
    return 'Usa otro bot de @BotFather, no el principal. En el PC, activa PA_CONECTORES_REALES=1, reinicia y ejecuta:\npa conexiones conectar mensajeria';
  if (c === 'gmail' && f && !f.vinculada)
    return 'Con tu contraseña de aplicación, solo en el PC:\npa conexiones conectar gmail tu@gmail.com';
  const extra = c === 'drive' ? ' y PA_CONECTORES_REALES=1' : '';
  return `Con el cliente de Google configurado en el PC, activa PA_CONECTORES_OAUTH=1${extra} si falta y reinicia. Ejecuta:\npa conexiones oauth conectar ${c}\nEn el navegador, acepta solo la lectura de ${APP_NOMBRE[c]}.`;
}

function selectorApps(): Vista {
  return {
    text: 'Conectar una app\n\nElige una para ver el acceso que necesita. La autorización se completa en el PC. No pegues claves en el chat.',
    buttons: [
      ...CONECTORES.map((c) => ({ label: APP_NOMBRE[c], action: `cx:app:${c}` })),
      { label: 'Volver', action: CB_LISTA },
    ],
  };
}

function vistaApp(
  registro: RegistroConexiones,
  c: Conector,
  deps: PruebaDeps,
  id?: string,
  aviso?: string,
): Vista {
  const propias = registro.listar().filter((f) => f.conector === c && f.estado !== 'revocada');
  const f = id
    ? propias.find((x) => x.id === id)
    : (propias.find((x) => admitePrueba(x, deps.env)) ?? propias[0]);
  const botones: Vista['buttons'] = [];
  const lineas = [`${APP_NOMBRE[c]} · Solo lectura`, APP_ALCANCE[c]];
  if (aviso) lineas.push(aviso);
  if (!f && id) return selectorApps();
  if (f) {
    const n = propias.indexOf(f);
    const tipo = f.vinculada ? 'Google OAuth' : c === 'gmail' ? 'IMAP' : 'Ficha local';
    lineas.push(`${tipo} · ${f.id} · ${ESTADO[estadoFichaLocal(f, deps.env)]}`);
    if (admitePrueba(f, deps.env)) {
      lineas.push(
        c === 'mensajeria'
          ? 'La prueba solo identifica al bot; no consulta mensajes.'
          : 'La prueba no muestra contenido privado.',
      );
      const nonce = prepararPrueba(registro, f, deps);
      if (nonce) botones.push({ label: 'Probar lectura', action: `cx:pr:${c}:${nonce}` });
      else
        lineas.push(
          'No puedo comprobar el estado de la ficha. Actualiza el panel antes de probar.',
        );
    }
    botones.push({ label: 'Desconectar…', action: `cx:baja:${c}:${f.id}` });
    if (propias.length > 1) {
      const siguiente = propias[(n + 1) % propias.length];
      if (siguiente)
        botones.push({
          label: `Otra ficha (${n + 1}/${propias.length})`,
          action: `cx:app:${c}:${siguiente.id}`,
        });
    }
  } else {
    lineas.push('Sin ficha local.');
  }
  if (!f || !admitePrueba(f, deps.env)) {
    if (f && estadoFichaLocal(f, deps.env) === 'apagado') {
      const paso = diagnosticarConexiones(registro, deps.env).find((d) => d.conector === c)?.paso;
      lineas.push(
        paso ??
          'La cuenta está guardada. Comprueba los interruptores del PC; no tienes que autorizarla de nuevo.',
      );
    } else {
      lineas.push(pasosEnPC(c, f));
    }
    botones.push({ label: 'Ya lo he hecho', action: `cx:ver:${c}` });
  } else {
    botones.push({ label: 'Cómo reconectar', action: `cx:alta:${c}:${f.id}` });
  }
  botones.push({ label: 'Otras apps', action: CB_APPS });
  return { text: lineas.join('\n\n'), buttons: botones };
}

async function pasoApp(
  registro: RegistroConexiones,
  data: string,
  deps: PruebaDeps,
): Promise<Vista> {
  const partes = data.split(':');
  const [, accion, nombre, id] = partes;
  const c = CONECTORES.find((x) => x === nombre);
  if (!c || (partes.length !== 3 && partes.length !== 4)) return selectorApps();
  if (partes.length === 3 && accion === 'app') return vistaApp(registro, c, deps);
  if (partes.length === 3 && accion === 'ver')
    return vistaApp(registro, c, deps, undefined, 'Estado local actualizado.');
  if (partes.length !== 4 || !id || !/^[a-z0-9-]{1,40}$/.test(id)) return selectorApps();
  if (accion === 'pr') {
    const resultado = await comprobarLectura(registro, c, id, deps);
    return {
      text: `${APP_NOMBRE[c]}\n\n${resultado}`,
      buttons: [
        { label: 'Volver', action: `cx:app:${c}` },
        { label: 'Otras apps', action: CB_APPS },
      ],
    };
  }
  const f = registro.listar().find((x) => x.id === id);
  if (!f || f.conector !== c || f.estado === 'revocada') return selectorApps();
  const volver = { label: 'Volver', action: `cx:app:${c}:${id}` };
  if (accion === 'app') return vistaApp(registro, c, deps, id);
  if (accion === 'alta')
    return {
      text: `${APP_NOMBRE[c]}\n\n${pasosEnPC(c, f)}\n\nNo compartas claves en el chat.`,
      buttons: [volver],
    };
  if (accion === 'baja') {
    const proveedor = f.vinculada
      ? 'El permiso compartido de Google se conserva. Para retirarlo de todas las apps de Google: pa google desconectar.'
      : 'Para revocar la credencial también en origen, retírala en el proveedor.';
    return {
      text: `¿Quieres quitar la ficha local de ${APP_NOMBRE[c]} (${id})?\n\n${proveedor}`,
      buttons: [
        { label: 'Quitar ficha', action: CB_REVOCAR + id },
        { ...volver, label: 'Cancelar' },
      ],
    };
  }
  return selectorApps();
}

/** Atiende un botón `cx:…`. Cualquier dato desconocido o mal formado solo vuelve a la lista. */
export async function pulsarConexiones(registro: RegistroConexiones, data: string): Promise<Vista> {
  if (data === CB_APPS) return selectorApps();
  if (data === CB_HISTORIAL) return vistaHistorial(registro);
  if (data === CB_CONECTAR_GITHUB) return vistaDiagnostico(registro);
  if (data === CB_REVOCAR_TODO) {
    const antes = new Map(registro.listar().map((f) => [f.id, f]));
    const hechas = (await registro.revocarTodo()).filter(
      (r) => r.proveedor !== 'ya_revocada' || !r.tokenBorrado,
    );
    const aviso =
      hechas.length === 0
        ? 'No había nada que revocar.'
        : hechas.map((r) => resumen(r, antes.get(r.id))).join('\n');
    return vistaConexiones(registro, aviso);
  }
  if (data.startsWith(CB_REVOCAR)) {
    const id = data.slice(CB_REVOCAR.length);
    const ficha = registro.ver(id);
    if (!ficha) return vistaConexiones(registro, 'Esa cuenta ya no existe.');
    return vistaConexiones(registro, resumen(await registro.revocar(id), ficha));
  }
  return vistaConexiones(registro);
}

/**
 * Botón «Conectar GitHub»: guía de GitHub + diagnóstico de TODAS las cuentas
 * en un paso (diagnostico.ts): qué hay, qué falta y el único paso siguiente
 * por conector. No conecta nada ni pide secretos por chat.
 */
export function vistaDiagnostico(
  registro: RegistroConexiones,
  env: Record<string, string | undefined> = process.env,
): Vista {
  return {
    text: `${GUIA_CONECTAR_GITHUB}\n\n${textoDiagnostico(diagnosticarConexiones(registro, env))}`,
    buttons: [{ label: 'Volver', action: CB_LISTA }],
  };
}

export const SOLO_DUENO = 'Las conexiones de cuentas son solo del dueño, en su chat privado.';

/**
 * Puerta única del panel (comando y botones): quien no es el dueño en privado recibe un aviso
 * y el registro ni se toca. `data` vacío = abrir el panel; con datos, atiende el botón.
 */
export async function atenderConexiones(o: {
  owner: boolean;
  registro: RegistroConexiones;
  data?: string;
  prueba?: PruebaDeps;
}): Promise<Vista> {
  if (!o.owner) return { text: SOLO_DUENO, buttons: [] };
  if (o.data && /^cx:(app|pr|alta|ver|baja):/.test(o.data))
    return pasoApp(o.registro, o.data, o.prueba ?? {});
  return o.data
    ? pulsarConexiones(o.registro, o.data)
    : vistaConexiones(o.registro, undefined, o.prueba?.env);
}

/**
 * Manejador de los botones `cx:` del daemon: reenvía SIEMPRE `press.data` a la
 * puerta del dueño (nunca una acción fija). `esDueno` decide quién es el dueño en privado.
 */
export function crearBotonConexiones(
  registro: RegistroConexiones,
  esDueno: (press: { channel: string; chatId: string; userId: string }) => boolean,
): (press: { channel: string; chatId: string; userId: string; data: string }) => Promise<Vista> {
  return (press) => atenderConexiones({ owner: esDueno(press), registro, data: press.data });
}
