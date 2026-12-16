import { chatKey, type Inbound } from '../channels/types.js';
import {
  IMPORT_FILE_MAX_BYTES,
  IMPORT_PREFIX,
  IMPORT_PROMPT,
  ImportsPendientes,
  importAnswer,
  importDoneLine,
  importPreview,
  importTextFromFile,
  isImportFile,
  isImportPaste,
  planImport,
} from '../memory/importar.js';
import { ENTRY_SEPARATOR, type MemorySnapshot } from '../memory/snapshot.js';

interface ImportDeps {
  snapshot: Pick<MemorySnapshot, 'load' | 'appendEntry' | 'maxChars'>;
  isOwner: (inbound: Inbound) => boolean;
  download: (fileId: string, limitBytes: number) => Promise<Uint8Array | null>;
  say: (inbound: Inbound, text: string, options?: { quote?: boolean }) => Promise<unknown>;
}

/** El plan pendiente se comparte entre el comando y la respuesta solo dentro del mismo chat. */
export function createMemoryImport({ snapshot, isOwner, download, say }: ImportDeps) {
  // Lo que ChatGPT o Grok saben de Nico (memory/importar.ts): pegado aquí, primero se enseña
  // la lista y solo con su «sí» (o «sí menos 3») se apunta en el perfil.
  const importsPendientes = new ImportsPendientes();
  const showImport = async (inbound: Inbound, text: string): Promise<void> => {
    const profile = snapshot.load();
    const plan = planImport(
      text,
      profile.split(ENTRY_SEPARATOR),
      Math.max(0, snapshot.maxChars - profile.length),
    );
    importsPendientes.set(chatKey(inbound), plan.nuevos);
    await say(inbound, importPreview(plan), { quote: true });
  };
  /**
   * Un .txt/.md/.json adjunto con la memoria de otro asistente. `quiet`: sin «/memoria
   * importar» delante, solo si el archivo empieza por la cabecera (si no, sigue su camino).
   */
  const importFromDocument = async (inbound: Inbound, quiet: boolean): Promise<boolean> => {
    const fileId = inbound.documentFileId;
    if (!fileId || !isImportFile(inbound.documentName, inbound.documentMimeType)) return false;
    const fail = async (why: string): Promise<boolean> => {
      if (quiet) return false;
      await say(inbound, why, { quote: true });
      return true;
    };
    if ((inbound.documentSizeBytes ?? 0) > IMPORT_FILE_MAX_BYTES)
      return fail('Ese archivo es demasiado grande para ser una memoria (más de 1 MB).');
    const bytes = await download(fileId, IMPORT_FILE_MAX_BYTES).catch(() => null);
    if (!bytes) return fail('Telegram no me ha dado el archivo; prueba a mandarlo otra vez.');
    const got = importTextFromFile(inbound.documentName, inbound.documentMimeType, bytes);
    if (quiet && !('text' in got && isImportPaste(got.text))) return false;
    if ('error' in got) return fail(got.error);
    await showImport(inbound, got.text);
    return true;
  };
  const answerImport = async (inbound: Inbound): Promise<boolean> => {
    if (!isOwner(inbound)) return false;
    const text = inbound.text;
    if (isImportPaste(text)) {
      await showImport(inbound, text);
      return true;
    }
    // Un archivo sin texto con la memoria de ChatGPT/Grok («MEMORIA PARA ASISTENTA» arriba).
    if (!text.trim() && inbound.documentFileId && (await importFromDocument(inbound, true)))
      return true;
    const pending = importsPendientes.peek(chatKey(inbound));
    if (!pending) return false;
    const keep = importAnswer(text, pending.length);
    if (keep === null) return false;
    importsPendientes.clear(chatKey(inbound));
    let saved = 0;
    for (const i of keep) {
      const fact = pending[i];
      if (fact && snapshot.appendEntry(`${IMPORT_PREFIX} ${fact}`).ok) saved++;
    }
    await say(inbound, importDoneLine(saved), { quote: true });
    return true;
  };
  const cmdImportar = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwner(inbound)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    if (args.trim()) {
      await showImport(inbound, args);
      return;
    }
    // «/memoria importar» como pie de un .txt o .json (export de ChatGPT/Grok).
    if (inbound.documentFileId) {
      if (await importFromDocument(inbound, false)) return;
      await say(inbound, 'Ese archivo no lo sé leer como memoria: mándame un .txt o un .json.', {
        quote: true,
      });
      return;
    }
    await say(
      inbound,
      'Para traer lo que ChatGPT o Grok saben de ti: copia el mensaje de abajo, pégalo en ese asistente y reenvíame (o pégame) su respuesta tal cual, o mándamela en un .txt. Antes de apuntar nada te enseño la lista.',
      { quote: true },
    );
    await say(inbound, IMPORT_PROMPT);
  };

  return { cmdImportar, answerImport };
}
