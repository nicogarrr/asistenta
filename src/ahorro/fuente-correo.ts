/**
 * Ahorro, pieza A: la fuente de correo real del escáner (`MailSource`) sobre el lector IMAP.
 *
 * SOLO LECTURA: lo único que usa del correo es `searchMail` (EXAMINE + FETCH con PEEK, ver
 * test/mail-solo-lectura.test.ts). No importa ni llama a envío, movimiento ni borrado.
 *
 * `searchMail` devuelve lo más nuevo primero y con tope; el escáner necesita lo contrario (no
 * perder lo más antiguo). Por eso se lee en ventanas de fechas de la más antigua a la más
 * nueva y se corta al pasar el tope del escáner: lo que queda fuera es siempre lo más
 * reciente. Una ventana que llena el tope de lectura se rechaza (falla cerrado): leerla a
 * medias perdería en silencio los correos más antiguos de esa ventana.
 */
import { loadAccount, searchMail } from '../mail/client.js';
import type { MailAccount, MailMessage, MailSearchQuery } from '../mail/types.js';
import { MAX_SCAN_MESSAGES, type MailSource } from './escaner.js';

const DIA_MS = 86_400_000;
/** Cuánto historial se siembra en la primera pasada (`since` null). */
export const HISTORIAL_DIAS = 400;
export const VENTANA_DIAS = 30;
/** Tope de lectura por ventana: llegar a él se trata como ventana incompleta. */
export const TOPE_VENTANA = MAX_SCAN_MESSAGES + 1;
/** Margen de un día a cada lado: IMAP compara fechas, no instantes, y según el huso. */
const MARGEN_MS = DIA_MS;
const PLAZO_MS = 60_000;

export interface FuenteCorreoDeps {
  account?: () => Promise<MailAccount | null>;
  search?: (
    account: MailAccount,
    query: MailSearchQuery,
    limit: number,
    deadlineMs?: number,
  ) => Promise<MailMessage[]>;
  now?: () => number;
}

export function imapMailSource(deps: FuenteCorreoDeps = {}): MailSource {
  const getAccount = deps.account ?? loadAccount;
  const search = deps.search ?? searchMail;
  const now = deps.now ?? Date.now;
  return {
    async fetchSince(since) {
      const account = await getAccount();
      if (!account) throw new Error('no hay cuenta de correo configurada');
      const fin = now();
      const desde = since ?? fin - HISTORIAL_DIAS * DIA_MS;
      const porId = new Map<string, MailMessage>();
      for (let ini = desde; ini <= fin; ini += VENTANA_DIAS * DIA_MS) {
        const hasta = Math.min(ini + VENTANA_DIAS * DIA_MS, fin + 1);
        const lote = await search(
          account,
          { since: ini - MARGEN_MS, before: hasta + MARGEN_MS },
          TOPE_VENTANA,
          PLAZO_MS,
        );
        if (lote.length >= TOPE_VENTANA) {
          throw new Error('ventana de correo demasiado grande para leerla entera');
        }
        for (const m of lote) if (m.at >= ini) porId.set(m.id, m);
        // Pasado el tope del escáner no hace falta leer más: lo que falte es lo más reciente.
        if (porId.size > MAX_SCAN_MESSAGES) break;
      }
      return [...porId.values()];
    },
  };
}
