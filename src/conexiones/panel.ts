import { sliceSafe } from '../text.js';
import { diagnosticarConexiones, estadoFichaLocal, textoDiagnostico } from './diagnostico.js';
import type { Ficha, RegistroConexiones, ResultadoRevocacion } from './ficha.js';

/**
 * /conexiones, pieza 3: el texto y los botones del panel, y qué hace cada botón.
 * Solo producen una vista `{ text, buttons }` (el adaptador de Telegram la pinta);
 * no hablan con Telegram ni con la red.
 *
 * Lo que puede hacer un botón es cerrado y solo RESTRINGE: revocar una cuenta o revocar
 * todas. Ningún botón concede, amplía ni confirma un alcance (eso exige el flujo OAuth y la
 * confirmación escrita de Nico, que llegan en piezas posteriores). Quién puede pulsar lo
 * comprueba antes el adaptador (solo el dueño), igual que en el resto de botones.
 */
export const CONEXIONES_CALLBACK_PREFIX = 'cx:';
export const CB_REVOCAR = `${CONEXIONES_CALLBACK_PREFIX}rv:`;
export const CB_REVOCAR_TODO = `${CONEXIONES_CALLBACK_PREFIX}rt`;
export const CB_LISTA = `${CONEXIONES_CALLBACK_PREFIX}ls`;
export const CB_HISTORIAL = `${CONEXIONES_CALLBACK_PREFIX}hs`;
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
      buttons: [{ label: 'Conectar GitHub', action: CB_CONECTAR_GITHUB }],
    };
  }
  const buttons = revocables(fichas).map((f) => ({
    label: `${f.estado === 'revocada' ? 'Reintentar borrar la clave de' : 'Revocar'} ${NOMBRE[f.conector]}${f.cuenta ? ` (${recortar(f.cuenta, 20)})` : ''}`,
    action: `${CB_REVOCAR}${f.id}`,
  }));
  if (buttons.length > 1) buttons.push({ label: 'Revocar todo', action: CB_REVOCAR_TODO });
  if (registro.usos().length > 0) buttons.push({ label: 'Historial', action: CB_HISTORIAL });
  buttons.push({ label: 'Conectar GitHub', action: CB_CONECTAR_GITHUB });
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
    return `• ${fecha.format(new Date(u.at))} · ${nombre} · ${que} · ${u.ok ? 'hecho' : 'denegado'}`;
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

/** Atiende un botón `cx:…`. Cualquier dato desconocido o mal formado solo vuelve a la lista. */
export async function pulsarConexiones(registro: RegistroConexiones, data: string): Promise<Vista> {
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
}): Promise<Vista> {
  if (!o.owner) return { text: SOLO_DUENO, buttons: [] };
  return o.data ? pulsarConexiones(o.registro, o.data) : vistaConexiones(o.registro);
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
