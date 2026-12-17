/**
 * Álbumes y notas de voz entrantes: documentos, OCR, transcripción y
 * descarga de fotos. Movido tal cual desde la cola de cli.ts (fase 1).
 */

import type { AlbumAudio, AlbumDocument, Inbound } from '../channels/types.js';
import { SttSilence } from '../voice/stt.js';

export function voiceNotePrompt(
  heard: { text: string; truncated?: boolean; count?: number },
  forwardedFrom?: string,
  caption?: string,
): string {
  const what =
    heard.count && heard.count > 1 ? `Álbum de ${heard.count} audios` : 'Nota de voz transcrita';
  const voice = `[${what}${heard.truncated ? ' (audio largo: solo los primeros 15 minutos)' : ''}] ${heard.text}`;
  // El texto que acompañaba al audio se perdía. Si es tuyo va delante, como tus palabras;
  // si el audio es reenviado, va dentro de la marca del reenvío, como lo demás del otro.
  const said = caption?.trim() ?? '';
  if (forwardedFrom) {
    const theirs = said.startsWith(forwardedFrom) ? said.slice(forwardedFrom.length).trim() : said;
    return [forwardedFrom, theirs, voice].filter(Boolean).join('\n');
  }
  return said ? `${said}\n${voice}` : voice;
}

/**
 * Añade la cita del mensaje respondido delante del texto, salvo que ese mensaje ya esté en
 * la conversación (`linked`). Va marcada como cita: los comandos y las respuestas «sí»
 * se siguen leyendo solo del texto del dueño, que no cambia.
 */
export function withReplyQuote(
  prompt: string,
  quote: string | undefined,
  linked: boolean,
  part?: string,
): string {
  const head = [quote && !linked ? quote : '', part ?? ''].filter(Boolean).join('\n');
  return head ? `${head}\n${prompt}` : prompt;
}

/** Un documento del mensaje, con la referencia con la que se indexa su transcripción. */
export interface InboundDocument extends AlbumDocument {
  ref: string;
}

/**
 * El documento del mensaje y, si llegó en un álbum (varios ficheros a la vez), el resto,
 * en orden: se leen todos en el mismo turno.
 */
export function inboundDocuments(inbound: Inbound): InboundDocument[] {
  if (!inbound.documentFileId) return [];
  return [
    {
      fileId: inbound.documentFileId,
      mimeType: inbound.documentMimeType,
      name: inbound.documentName,
      sizeBytes: inbound.documentSizeBytes,
      ref: inbound.messageId,
    },
    ...(inbound.albumDocuments ?? []).map((d) => ({ ...d, ref: d.fileId })),
  ];
}

/** Nota para el modelo: el álbum traía vídeos o GIF que no se ven. */
export function albumVideosNote(count: number): string {
  const what = count === 1 ? 'un vídeo o GIF' : `${count} vídeos o GIF`;
  return `[Álbum: traía también ${what} que no puedo ver; solo vi las fotos y el texto.]`;
}

/** Los ficheros que lee «/ocr»: el documento o la foto, y el resto si llegó en un álbum. */
export function ocrFiles(inbound: Inbound): Array<{ fileId: string; name?: string }> {
  const docs = inboundDocuments(inbound);
  if (docs.length) return docs.map((d) => ({ fileId: d.fileId, name: d.name }));
  if (!inbound.photoFileId) return [];
  return [inbound.photoFileId, ...(inbound.albumPhotoFileIds ?? [])].map((fileId) => ({ fileId }));
}

/**
 * Pasa el OCR a cada fichero, uno detrás de otro. Con uno solo, lo de siempre; con un
 * álbum, cada resultado va numerado («(2/3) …») y uno que no baja no para los demás.
 */
export async function ocrEachFile(
  files: ReadonlyArray<{ fileId: string; name?: string }>,
  deps: {
    download: (id: string) => Promise<Buffer | Uint8Array | null>;
    run: (
      bytes: Buffer,
      name: string | undefined,
    ) => Promise<{ message: string; files: ReadonlyArray<{ bytes: Buffer; filename: string }> }>;
    sendFile: (f: { bytes: Buffer; filename: string }) => Promise<unknown>;
    say: (text: string) => Promise<unknown>;
  },
): Promise<void> {
  const many = files.length > 1;
  let announced = false;
  let missing = 0;
  for (const [i, f] of files.entries()) {
    const bytes = await deps.download(f.fileId).catch(() => null);
    if (!bytes) {
      missing += 1;
      continue;
    }
    if (!announced) {
      announced = true;
      await deps.say(
        many
          ? `Recibidos ${files.length}, los estoy procesando uno a uno. Si tienen muchas páginas tarda unos minutos.`
          : 'Recibido, lo estoy procesando. Si tiene muchas páginas tarda unos minutos.',
      );
    }
    const result = await deps.run(Buffer.from(bytes), f.name);
    for (const out of result.files) await deps.sendFile(out);
    await deps.say(many ? `(${i + 1}/${files.length}) ${result.message}` : result.message);
  }
  if (missing) {
    await deps.say(
      many
        ? `${missing} de ${files.length} no los he podido bajar (Telegram solo me deja hasta 20 MB). Si alguno es más grande, pártelo.`
        : 'No he podido bajar el archivo (Telegram solo me deja hasta 20 MB). Si es más grande, pártelo.',
    );
  }
}

/**
 * Descarga el resto de fotos de un álbum. Una que falla no tumba las demás: se cuenta,
 * para decir al modelo cuántas no vio.
 */
/** Un audio más de un álbum, ya transcrito (o por qué no). */
export interface AlbumAudioHeard {
  audio: AlbumAudio;
  heard?: { text: string; truncated?: boolean };
  failed?: 'download' | 'transcribe';
}

/** Transcribe el resto de audios de un álbum; uno que falla se cuenta y no tumba los demás. */
export async function transcribeAlbumAudios(
  audios: readonly AlbumAudio[],
  download: (fileId: string) => Promise<Buffer | null>,
  transcribe: (bytes: Buffer, mimeType?: string) => Promise<{ text: string; truncated?: boolean }>,
): Promise<AlbumAudioHeard[]> {
  const out: AlbumAudioHeard[] = [];
  for (const audio of audios) {
    const bytes = await download(audio.fileId).catch(() => null);
    if (!bytes) {
      out.push({ audio, failed: 'download' });
      continue;
    }
    try {
      out.push({ audio, heard: await transcribe(bytes, audio.mimeType) });
    } catch (err) {
      out.push(
        err instanceof SttSilence
          ? { audio, heard: { text: '' } }
          : { audio, failed: 'transcribe' },
      );
    }
  }
  return out;
}

/**
 * Lo oído de cada audio de un álbum queda con el suyo: en la lista de audios recientes
 * (para «suéltame el que hablaba de…») y en la memoria, por su message_id. Antes solo el
 * primero quedaba con su texto y el resto se indexaba con el file_id de Telegram. Un
 * fallo al indexar uno no tumba los demás.
 */
export function keepAlbumTranscripts(
  rest: readonly AlbumAudioHeard[],
  deps: {
    recall: (messageId: string, text: string) => void;
    index: (id: string, text: string) => void;
    warn: (err: unknown) => void;
  },
): void {
  for (const r of rest) {
    if (!r.heard?.text.trim()) continue;
    const id = r.audio.messageId ?? r.audio.fileId;
    if (r.audio.messageId) deps.recall(r.audio.messageId, r.heard.text);
    try {
      deps.index(id, r.heard.text);
    } catch (err) {
      deps.warn(err);
    }
  }
}

type AlbumAudioFailures = { download: number; transcribe: number };

/** Resume los fallos cuando no hay transcripción que mostrar. */
export function albumAudioFailureNotice(failures: AlbumAudioFailures): string {
  const item = (n: number, action: string) =>
    n === 1 ? `1 clip no se pudo ${action}` : `${n} clips no se pudieron ${action}`;
  const notes = [];
  if (failures.download) notes.push(item(failures.download, 'descargar'));
  if (failures.transcribe) notes.push(item(failures.transcribe, 'transcribir'));
  return notes.length ? `Del álbum: ${notes.join(' y ')}.` : '';
}

function albumClipFailure(failed: AlbumAudioHeard['failed']): string {
  return failed === 'download' ? '[no se pudo descargar]' : '[no se pudo transcribir]';
}

/** Junta lo oído del primer audio y del resto del álbum, numerado («(2/3) …»). */
export function albumHeard<T extends { text: string; truncated?: boolean }>(
  first: T,
  rest: readonly AlbumAudioHeard[],
  firstIsVideo?: boolean,
  firstFailed?: AlbumAudioHeard['failed'],
): T & { count: number; failures: AlbumAudioFailures } {
  const n = rest.length + 1;
  const truncated = first.truncated || rest.some((r) => r.heard?.truncated) || undefined;
  const failures = { download: 0, transcribe: 0 };
  if (firstFailed) failures[firstFailed]++;
  for (const r of rest) if (r.failed) failures[r.failed]++;
  // La numeración y los motivos de fallo son anotaciones, no palabras reconocidas.
  if (!first.text.trim() && !rest.some((r) => r.heard?.text.trim())) {
    return { ...first, text: '', truncated, count: n, failures };
  }
  // El sonido de un vídeo lo dice en su línea: el modelo no lo toma por una nota de voz.
  const tag = (i: number, video?: boolean) => `(${i}/${n}${video ? ', sonido de un vídeo' : ''})`;
  const firstLine = firstFailed
    ? albumClipFailure(firstFailed)
    : first.text.trim()
      ? first.text
      : '[sin palabras]';
  const lines = [`${tag(1, firstIsVideo)} ${firstLine}`];
  for (const [i, r] of rest.entries()) {
    const said = r.heard
      ? r.heard.text.trim()
        ? r.heard.text
        : '[sin palabras]'
      : albumClipFailure(r.failed);
    lines.push(`${tag(i + 2, r.audio.video)} ${said}`);
  }
  return { ...first, text: lines.join('\n'), truncated, count: n, failures };
}

export async function downloadAlbumPhotos(
  ids: readonly string[],
  download: (id: string) => Promise<Buffer | null>,
): Promise<{ photos: Array<{ id: string; data: Buffer }>; missing: number }> {
  const photos: Array<{ id: string; data: Buffer }> = [];
  for (const id of ids) {
    const data = await download(id).catch(() => null);
    if (data) photos.push({ id, data });
  }
  return { photos, missing: ids.length - photos.length };
}
