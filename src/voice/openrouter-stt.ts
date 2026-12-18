/**
 * STT en la nube con OpenRouter (idea del update de Stardive 0.1.0-beta.1,
 * 18-dic-2026: «model selection, in-app key management and OpenRouter
 * speech», Apache-2.0; contrato reimplementado, sin copiar código Swift).
 *
 * Qué aporta frente a lo que ya había: Soniox es streaming de pago y Whisper
 * local es gratis pero carga el PC. OpenRouter tras pausa deja elegir modelo
 * de transcripción (Whisper Turbo, GPT-4o Mini Transcribe, Nova-3, Scribe v2)
 * con la misma clave que ya se usa para modelos, sin cuenta nueva. Los
 * modelos «live» de Stardive (Scribe Live/Realtime) quedan fuera a propósito:
 * exigen acceso Realtime en alfa y facturan el silencio conectado.
 *
 * Apagado por defecto y con doble llave, como Soniox: el audio sale del PC.
 * Solo con `PA_STT_OPENROUTER=1` exacto Y `OPENROUTER_API_KEY` presente, y
 * nunca con `PA_MOVIL_PUENTE=1` (el control móvil integrado usa Whisper
 * local). Si falla, transcribeVoiceNote cae a Whisper local y avisa.
 *
 * Contrato: POST https://openrouter.ai/api/v1/audio/transcriptions con
 * `{model, input_audio:{format, data(base64)}}` y respuesta `{text}`.
 * Solo wav/mp3: otros formatos (ogg/opus de Telegram) no se fingen, se
 * rechazan antes de gastar y la nota la transcribe Whisper local.
 */

import { log } from '../log.js';
import type { Stt, SttResult } from './stt-tipos.js';

export const OPENROUTER_STT_URL = 'https://openrouter.ai/api/v1/audio/transcriptions';

/** Modelos tras pausa admitidos (los mismos que ofrece Stardive sin live). */
export const OPENROUTER_STT_MODELS = [
  'openai/whisper-large-v3-turbo',
  'openai/gpt-4o-mini-transcribe',
  'deepgram/nova-3',
  'elevenlabs/scribe-v2',
] as const;

export const OPENROUTER_STT_DEFAULT_MODEL = OPENROUTER_STT_MODELS[0];

/** Tope de espera antes de caer a Whisper local. */
export const OPENROUTER_STT_TIMEOUT_MS = 30_000;

/** Doble llave: flag exacto `1` y clave presente; puente móvil = local. */
export function openRouterSttHabilitado(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.PA_MOVIL_PUENTE === '1') return false;
  return env.PA_STT_OPENROUTER === '1' && Boolean((env.OPENROUTER_API_KEY ?? '').trim());
}

/**
 * Modelo elegido por `PA_STT_OPENROUTER_MODEL`, validado contra la lista:
 * un valor desconocido no se manda a ciegas (podría ser un modelo live que
 * factura silencio o uno sin transcripción); se usa el de por defecto.
 */
export function openRouterSttModelo(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.PA_STT_OPENROUTER_MODEL ?? '').trim();
  if (!raw) return OPENROUTER_STT_DEFAULT_MODEL;
  if ((OPENROUTER_STT_MODELS as readonly string[]).includes(raw)) return raw;
  log.warn('PA_STT_OPENROUTER_MODEL no admitido; uso el de por defecto', { value: raw });
  return OPENROUTER_STT_DEFAULT_MODEL;
}

/** Formato OpenRouter según mime; null = no se intenta, Whisper local. */
export function openRouterSttFormato(mimeType?: string): 'wav' | 'mp3' | null {
  const mime = (mimeType ?? '').toLowerCase().split(';')[0]?.trim() ?? '';
  if (mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/wave') return 'wav';
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') return 'mp3';
  return null;
}

export interface OpenRouterSttOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  /** Inyectable para tests; por defecto fetch global. */
  fetchFn?: typeof fetch;
}

export function createOpenRouterStt(opts: OpenRouterSttOptions = {}): Stt {
  const model = opts.model ?? OPENROUTER_STT_DEFAULT_MODEL;
  return {
    name: `openrouter:${model}`,
    async transcribe(input: Buffer, callOpts?: { mimeType?: string }): Promise<SttResult> {
      const apiKey = (opts.apiKey ?? process.env.OPENROUTER_API_KEY ?? '').trim();
      if (!apiKey) throw new Error('OpenRouter STT sin OPENROUTER_API_KEY');
      const format = openRouterSttFormato(callOpts?.mimeType);
      if (!format) {
        throw new Error(
          `OpenRouter STT no acepta ${callOpts?.mimeType ?? 'ese formato'}; Whisper local`,
        );
      }
      const fetchFn = opts.fetchFn ?? fetch;
      const started = Date.now();
      const response = await fetchFn(OPENROUTER_STT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          input_audio: { format, data: input.toString('base64') },
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? OPENROUTER_STT_TIMEOUT_MS),
      });
      if (!response.ok) {
        // Sin cuerpo en el error: puede traer detalle de cuenta; basta el código.
        throw new Error(`OpenRouter STT falló (HTTP ${response.status})`);
      }
      const payload: unknown = await response.json().catch(() => null);
      const text =
        payload && typeof payload === 'object' && 'text' in payload
          ? String((payload as { text: unknown }).text ?? '').trim()
          : '';
      if (!text) throw new Error('OpenRouter STT devolvió una transcripción vacía');
      return { text, durationSeconds: (Date.now() - started) / 1000 };
    },
  };
}
