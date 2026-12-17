/**
 * STT en la nube con Soniox (prueba «Skydive iPhone», 16-dic-2026).
 *
 * Por qué existe: el vídeo de referencia («Skydive but for iPhone, no Mac, no
 * screen mirroring, soniox for stt and deepseek 1214 for actions») usa Soniox
 * para oír en streaming y DeepSeek para decidir acciones. En asistenta el
 * cerebro ya es DeepSeek (`deepseek-v4.1-flash` por OpenCode Go, ver
 * providers-catalog) y las acciones sobre el iPhone ya existen vía Atajos
 * (`iphone_orden`); lo que faltaba era el oído rápido. Esto lo añade detrás de
 * la misma interfaz `Stt` que Whisper local, sin tocar el turno de voz.
 *
 * Apagado por defecto y con doble llave, porque rompe la promesa de stt.ts
 * («sin nube»): el audio sale a Soniox. Solo se usa con
 * `PA_IPHONE_SKYDIVE=1` exacto Y `SONIOX_API_KEY` presente. La clave vive en
 * el daemon (env/vault del PC), nunca en la PWA del iPhone: el teléfono sigue
 * hablando con asistenta por Tailscale y es el daemon quien abre el WebSocket.
 * Si Soniox falla, transcribeVoiceNote cae a Whisper local y avisa.
 *
 * Protocolo (docs.soniox.com/api-reference/stt/websocket-api, leído 16-dic-2026):
 * `wss://stt-rt.soniox.com/transcribe-websocket`, clave en la cabecera
 * Authorization al conectar (el campo `api_key` del mensaje inicial está
 * deprecado y se rechaza desde el 15-ene-2027), primer mensaje JSON de
 * configuración, audio en frames binarios, frame de texto vacío para cerrar,
 * respuestas JSON con `tokens` (`text`, `is_final`, `language` opcional) y
 * `finished: true` al final. Modelo `stt-rt-v6` (v5 retirado el 15-dic-2026).
 * Coste publicado: ~0,12 $/hora en tiempo real.
 */

import WebSocket from 'ws';
import { log } from '../log.js';
import type { Stt, SttResult } from './stt.js';

export const SONIOX_RT_URL = 'wss://stt-rt.soniox.com/transcribe-websocket';
export const SONIOX_RT_MODEL = 'stt-rt-v6';

/** Tope de espera de una transcripción Soniox antes de caer a Whisper. */
export const SONIOX_TIMEOUT_MS = 30_000;

/** Trozo de audio por frame: muy por debajo del tope de 2 MiB de Soniox. */
const CHUNK_BYTES = 32_768;

export interface SonioxToken {
  text?: unknown;
  is_final?: unknown;
  language?: unknown;
}

export interface SonioxResponse {
  tokens?: unknown;
  finished?: unknown;
  error_code?: unknown;
  error_type?: unknown;
  error_message?: unknown;
  total_audio_proc_ms?: unknown;
}

/**
 * La doble llave de la prueba: flag exacto `1` (como el resto de flags de
 * seguridad/egreso del repo) y clave presente. Cualquier otra cosa = Whisper.
 */
export function sonioxHabilitado(env: NodeJS.ProcessEnv = process.env): boolean {
  // El control móvil integrado usa Whisper local incluso con claves antiguas.
  if (env.PA_MOVIL_PUENTE === '1') return false;
  return env.PA_IPHONE_SKYDIVE === '1' && Boolean((env.SONIOX_API_KEY ?? '').trim());
}

export interface SonioxStartOptions {
  /** Pistas de idioma; por defecto castellano e inglés (code-switching). */
  languageHints?: string[];
  /** Endpointing semántico: 500–3000 ms; para comandos, ~1000. */
  maxEndpointDelayMs?: number;
  /** Términos del dueño (apps, nombres) para el contexto de Soniox. */
  terms?: string[];
}

/**
 * Mensaje inicial de configuración. Sin `api_key` a propósito: va en la
 * cabecera Authorization de la conexión.
 */
export function buildSonioxStart(opts: SonioxStartOptions = {}): Record<string, unknown> {
  const delay = Math.min(3000, Math.max(500, Math.round(opts.maxEndpointDelayMs ?? 1000)));
  const start: Record<string, unknown> = {
    model: SONIOX_RT_MODEL,
    audio_format: 'auto',
    language_hints: opts.languageHints?.length ? opts.languageHints : ['es', 'en'],
    enable_language_identification: true,
    enable_endpoint_detection: true,
    max_endpoint_delay_ms: delay,
  };
  const terms = (opts.terms ?? []).map((t) => t.trim()).filter(Boolean);
  if (terms.length) start.context = { terms };
  return start;
}

/**
 * Junta los tokens de una o varias respuestas: solo los finales forman el
 * texto; los no finales son la cola provisional que Soniox reescribe, así que
 * se devuelve aparte para quien quiera pintar parciales. El token de fin de
 * frase de Soniox (`<end>`) no es texto del dueño y se descarta.
 */
export function assembleSonioxTokens(responses: SonioxResponse[]): {
  finalText: string;
  provisionalText: string;
  language?: string;
} {
  let finalText = '';
  let provisionalText = '';
  let language: string | undefined;
  for (const response of responses) {
    if (!Array.isArray(response.tokens)) continue;
    for (const raw of response.tokens as SonioxToken[]) {
      if (typeof raw?.text !== 'string' || raw.text === '<end>') continue;
      if (typeof raw.language === 'string' && raw.language) language = raw.language;
      if (raw.is_final === true) finalText += raw.text;
      else provisionalText += raw.text;
    }
  }
  return { finalText: finalText.trim(), provisionalText: provisionalText.trim(), language };
}

/** Socket mínimo que necesita el cliente; en tests se inyecta uno falso. */
export interface SonioxSocket {
  on(event: 'open', cb: () => void): void;
  on(event: 'message', cb: (data: unknown) => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  on(event: 'close', cb: () => void): void;
  send(data: string | Buffer): void;
  close(): void;
}

export type SonioxSocketFactory = (url: string, apiKey: string) => SonioxSocket;

const defaultFactory: SonioxSocketFactory = (url, apiKey) =>
  new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } }) as unknown as SonioxSocket;

export interface SonioxSttOptions extends SonioxStartOptions {
  apiKey?: string;
  timeoutMs?: number;
  socketFactory?: SonioxSocketFactory;
}

/**
 * Cliente Soniox con la interfaz `Stt` de siempre: recibe el audio entero
 * (el que ya sube la PWA a `POST /api/voz`), lo manda en trozos por el
 * WebSocket en cuanto abre y devuelve el texto final. El streaming de
 * micrófono con parciales en la página es el paso siguiente; esto ya quita
 * la espera de Whisper en el PC y prueba el oído del vídeo tal cual.
 */
export function createSonioxStt(opts: SonioxSttOptions = {}): Stt {
  return {
    name: `soniox:${SONIOX_RT_MODEL}`,
    async transcribe(input: Buffer): Promise<SttResult> {
      const apiKey = (opts.apiKey ?? process.env.SONIOX_API_KEY ?? '').trim();
      if (!apiKey) throw new Error('Soniox sin SONIOX_API_KEY');
      if (input.length === 0) throw new Error('la nota de voz llegó vacía');
      const started = Date.now();
      const factory = opts.socketFactory ?? defaultFactory;
      const socket = factory(SONIOX_RT_URL, apiKey);
      const responses: SonioxResponse[] = [];

      const text = await new Promise<{ finalText: string; language?: string }>(
        (resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => {
            fail(new Error(`Soniox no contestó en ${opts.timeoutMs ?? SONIOX_TIMEOUT_MS} ms`));
          }, opts.timeoutMs ?? SONIOX_TIMEOUT_MS);
          timer.unref?.();

          const done = (value: { finalText: string; language?: string }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
              socket.close();
            } catch {
              // Ya cerrado por el servidor: nada que limpiar.
            }
            resolve(value);
          };
          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
              socket.close();
            } catch {
              // Ídem.
            }
            reject(err);
          };

          socket.on('open', () => {
            socket.send(JSON.stringify(buildSonioxStart(opts)));
            for (let off = 0; off < input.length; off += CHUNK_BYTES) {
              socket.send(input.subarray(off, off + CHUNK_BYTES));
            }
            // Frame de texto vacío: fin del audio, Soniox devuelve `finished`.
            socket.send('');
          });
          socket.on('message', (data: unknown) => {
            let parsed: SonioxResponse;
            try {
              parsed = JSON.parse(String(data)) as SonioxResponse;
            } catch {
              return; // Un frame que no es JSON no tumba la transcripción.
            }
            if (parsed.error_code !== undefined || parsed.error_message !== undefined) {
              const detail =
                typeof parsed.error_message === 'string'
                  ? parsed.error_message
                  : `error ${String(parsed.error_code ?? parsed.error_type ?? 'desconocido')}`;
              fail(new Error(`Soniox: ${detail}`));
              return;
            }
            responses.push(parsed);
            if (parsed.finished === true) {
              const { finalText, provisionalText, language } = assembleSonioxTokens(responses);
              done({ finalText: finalText || provisionalText, language });
            }
          });
          socket.on('error', (err: Error) => fail(err));
          socket.on('close', () => {
            // Cierre sin `finished`: si ya hay texto final, vale; si no, error
            // para que el llamador caiga a Whisper en vez de fingir silencio.
            const { finalText, language } = assembleSonioxTokens(responses);
            if (finalText) done({ finalText, language });
            else fail(new Error('Soniox cerró sin transcribir'));
          });
        },
      );

      const durationSeconds = Math.max(0.1, (Date.now() - started) / 1000);
      log.info('soniox stt ok', { chars: text.finalText.length, ms: Date.now() - started });
      return { text: text.finalText, language: text.language, durationSeconds };
    },
  };
}
