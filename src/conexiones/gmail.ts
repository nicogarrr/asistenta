/**
 * Conector de Gmail (C5), solo lectura y solo bajo petición. Sin OAuth: usa una contraseña de
 * aplicación de Google (guardada en el vault local, nunca en el chat) por IMAP, con el buzón
 * abierto en solo lectura (`searchMail`) y siempre por `conToken` (estado, alcance `leer`, tope
 * horario y registro de uso sin secretos). El servidor es siempre el de Gmail: la ficha no puede
 * apuntar la contraseña a otro host. Devuelve remitente, asunto, fecha y si está leído; nunca el
 * cuerpo, los destinatarios ni los adjuntos. No hay lectura por iniciativa propia: solo la hace
 * la herramienta cuando Nico lo pide.
 */
import type { MailAccount, MailMessage, MailSearchQuery } from '../mail/types.js';
import { GMAIL_IMAP_HOST, GMAIL_IMAP_PORT } from '../mail/types.js';
import { ConexionDenegada, ProveedorNoAutoriza, type RegistroConexiones } from './ficha.js';

export const CORREO_MAX = 10;
export const PLAZO_MS = 25_000;
const CAMPO_MAX = 120;
const DIRECCION = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export interface CorreoResumen {
  de: string;
  asunto: string;
  fecha: string | null;
  leido: boolean;
}

export interface FiltroCorreo {
  de?: string;
  asunto?: string;
  sinLeer?: boolean;
}

export type BuscarCorreo = (
  cuenta: MailAccount,
  consulta: MailSearchQuery,
  limite: number,
  plazoMs?: number,
  /** El cuerpo del correo no se pide al servidor: solo sobre, flags y fecha. */
  soloCabeceras?: boolean,
) => Promise<MailMessage[]>;

export interface GmailDeps {
  buscar?: BuscarCorreo;
}

export function direccionValida(d: string): boolean {
  return d.length <= 254 && DIRECCION.test(d);
}

/** La contraseña de aplicación se muestra en grupos con espacios: se guardan sin ellos. */
export function claveDeAplicacion(crudo: string): string {
  return crudo.replace(/\s+/g, '');
}

export function cuentaGmail(direccion: string, clave: string): MailAccount {
  return {
    address: direccion,
    password: clave,
    imapHost: GMAIL_IMAP_HOST,
    imapPort: GMAIL_IMAP_PORT,
    // Solo lectura: no hay SMTP. Valores vacíos para que nada envíe con esta cuenta.
    smtpHost: '',
    smtpPort: 0,
  };
}

export async function buscarPorDefecto(
  cuenta: MailAccount,
  consulta: MailSearchQuery,
  limite: number,
  plazoMs?: number,
  soloCabeceras = true,
): Promise<MailMessage[]> {
  const { searchMail } = await import('../mail/client.js');
  return searchMail(cuenta, consulta, limite, plazoMs, soloCabeceras);
}

/** El servidor dijo que usuario o contraseña no valen (o ya no valen). */
export function esFalloDeAcceso(e: unknown): boolean {
  const o = (e ?? {}) as { authenticationFailed?: unknown; message?: unknown };
  return (
    o.authenticationFailed === true ||
    /AUTHENTICATIONFAILED|invalid credentials|application-specific password/i.test(
      typeof o.message === 'string' ? o.message : '',
    )
  );
}

const recortar = (v: string | undefined): string | undefined => {
  const t = (v ?? '').replace(/\s+/g, ' ').trim().slice(0, CAMPO_MAX);
  return t === '' ? undefined : t;
};

export function resumirCorreos(mensajes: readonly MailMessage[]): CorreoResumen[] {
  return mensajes.slice(0, CORREO_MAX).map((m) => ({
    de: String(m.from ?? '').slice(0, CAMPO_MAX),
    asunto: String(m.subject ?? '').slice(0, CAMPO_MAX) || '(sin asunto)',
    fecha: Number.isFinite(m.at) && m.at > 0 ? new Date(m.at).toISOString() : null,
    leido: m.seen === true,
  }));
}

export async function leerCorreo(
  registro: RegistroConexiones,
  fichaId: string,
  filtro: FiltroCorreo = {},
  deps: GmailDeps = {},
): Promise<CorreoResumen[]> {
  const ficha = registro.ver(fichaId);
  if (ficha?.conector !== 'gmail') throw new ConexionDenegada('Esa ficha no es de Gmail.');
  if (ficha.vinculada === 'google_oauth') {
    throw new ConexionDenegada(
      'Esa ficha de Gmail va vinculada a Google OAuth (API solo-lectura), no a IMAP: se lee con «pa conexiones oauth gmail».',
    );
  }
  if (!direccionValida(ficha.cuenta))
    throw new ConexionDenegada('La cuenta de Gmail no es válida.');
  // Texto libre NO: buscar dentro de los cuerpos revelaría su contenido por acierto o fallo.
  const consulta: MailSearchQuery = {};
  const de = recortar(filtro.de);
  const asunto = recortar(filtro.asunto);
  if (de) consulta.from = de;
  if (asunto) consulta.subject = asunto;
  if (filtro.sinLeer === true) consulta.unreadOnly = true;
  return registro.conToken(
    fichaId,
    { accion: 'leer', motivo: 'Correo de Gmail (bajo petición)' },
    async (token) => {
      try {
        const m = await (deps.buscar ?? buscarPorDefecto)(
          cuentaGmail(ficha.cuenta, token),
          consulta,
          CORREO_MAX,
          PLAZO_MS,
          true,
        );
        return resumirCorreos(m);
      } catch (e) {
        if (esFalloDeAcceso(e)) throw new ProveedorNoAutoriza('Gmail rechazó la contraseña.');
        throw new Error('No he podido leer Gmail: no hay conexión o Gmail no responde.');
      }
    },
  );
}
