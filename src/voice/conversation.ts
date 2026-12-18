import { log } from '../log.js';
import { foldAccents } from '../text.js';
import { plainVoiceError } from './plain-error.js';
/**
 * Spoken conversation session (capability 6, V1).
 *
 * After the wake word the user can keep talking without repeating it: this machine
 * cuts the microphone stream into utterances (energy VAD with hysteresis), turns each
 * into text, hands the text to a turn and speaks the answer, until the session closes
 * (silence, a closing phrase, /conversacion off or a failure).
 *
 * Everything with side effects is injected - transcriber, turn runner, speaker - and
 * time is the AUDIO clock (samples received), so the state machine is deterministic and
 * testable without a microphone, a model or a wall clock.
 *
 * Barge-in is on by default (echo-safe 'altavoces' mode): talking over the agent
 * aborts the current synthesis and the microphone stream becomes the next utterance.
 * While the agent thinks the microphone only feeds steering when enabled. The VAD is
 * energy based, so a noisy room can hold an utterance open until the 30 s ceiling;
 * whisper can invent text on noise, so empty, filler-only and known-hallucination
 * transcripts are discarded.
 *
 * Nothing here persists audio. Only the transcribed text leaves this module.
 */

export const SAMPLE_RATE = 16_000;

/** Audio budget beyond idle for the current phrase only, including its trailing silence. */
const FINAL_UTTERANCE_GRACE_MS = 2_000;

// A weak syllable can fall out of the normal pre-roll before a sustained one
// starts. Only retain a bounded prefix in an already listening session.
const MAX_EARLY_MS = 1500;

export type CloseReason = 'inactividad' | 'cierre' | 'apagado' | 'fallo';

export interface ConversationOptions {
  /** Speech/silence boundary, RMS of a chunk. Default 0.05 (same gate as the wake listener). */
  gateRms?: number;
  /** Speech needed before an utterance starts. Default 150 ms. */
  startMs?: number;
  /** Silence that ends an utterance. Default 900 ms. */
  endSilenceMs?: number;
  /** Hard ceiling for one utterance. Default 30 s. */
  maxUtteranceMs?: number;
  /** Audio kept from before the speech started. Default 300 ms. */
  preRollMs?: number;
  /** Voiced audio below this is a click, not speech. Default 300 ms. */
  minVoicedMs?: number;
  /** Listening time without a turn. Default 45 s; a detected phrase can finish within 2 s more. */
  idleMs?: number;
  /** Audio ignored after the agent stops speaking (room echo). Default 800 ms. */
  tailMs?: number;
  /** Transcription budget. Default 30 s. */
  transcribeTimeoutMs?: number;
  /** Consecutive transcription failures that close the session. Default 3. */
  maxFailures?: number;
  /** Synchronous kickoff for model preparation only, with no audio or turn access. */
  prepareTranscriber?: () => void;
  transcriber: (samples: Float32Array) => Promise<string>;
  /** Runs the agent turn for what was said and speaks the answer. Resolves when done. */
  onUtterance: (text: string) => Promise<void>;
  onClose: (reason: CloseReason, detail?: string) => void;
  /**
   * Speech while the agent is still thinking (state 'respondiendo', not yet talking).
   * Without it that audio is dropped, as before. With it the same VAD and filters
   * (speaker gate, noise, self-echo) segment the phrase, and what is said goes here
   * to correct the running turn. Returns true when a turn took it; false means
   * nothing was running and the phrase is dropped (never queued as a new request).
   */
  onSteer?: (text: string) => boolean | Promise<boolean>;
  /** An explicit stop phrase ("para", "cancela") while thinking: abort the running turn. */
  onStop?: () => void | Promise<void>;
  /**
   * Interrupt the agent while it talks. Default `true`: the echo-safe
   * 'altavoces' mode, which measures the room echo before accepting a voice.
   * `false` disables it. Passing a level keeps the old explicit API.
   */
  bargeIn?: BargeInOption;
  /**
   * Speech confirmation for the barge trigger (a Silero VAD scorer, barge-vad.ts).
   * With it, a loud-sustained candidate no longer cuts the sound at once: the
   * buffered audio is scored by shape first and only speech interrupts. Sustained
   * noise that passes the energy gate (vacuum, dishes, TV) no longer silences the
   * agent for nothing. On scorer error the trigger falls back to the energy
   * behaviour; 3 consecutive scorer errors drop the scorer for the session.
   */
  bargeVad?: (samples: Float32Array) => Promise<number>;
  /** Speech probability that confirms an interruption. Default 0.5. */
  bargeVadProb?: number;
  /** Cooldown after a rejected candidate before another check can start. Default 1000 ms. */
  bargeVadRecheckMs?: number;
  /**
   * Deadline for one VAD check (model load included). Without it a hung scorer
   * or a stalled model download would hold the check slot forever and every
   * later interruption - of this and of every later playback - would be
   * silently ignored. On expiry the check counts as a scorer error: the slot
   * is freed and the candidate falls back to the energy behaviour. Default 1500 ms.
   */
  bargeVadTimeoutMs?: number;
  /**
   * Speaker gate (brecha 3b, PA_SPEAKER_VERIFY): before spending a whisper pass
   * the captured audio is checked against the enrolled household voices; a voice
   * that is not enrolled never reaches the transcriber nor the agent. Gate
   * errors fail CLOSED (the utterance is dropped): a voice-command channel that
   * cannot check identity must not let an unenrolled voice through. Only
   * microphone utterances pass here; `submit()` text came from the owner.
   */
  speakerGate?: (samples: Float32Array) => Promise<boolean>;
  /** Called once per utterance rejected by the speaker gate (metrics). */
  onSpeakerRejected?: () => void;
  /**
   * Real turns before barge-in auto-re-enables after 2 consecutive self-echo hits.
   * Default 2 turns (also re-enables earlier once `bargeEchoCooldownMs` of audio elapses).
   */
  bargeEchoCooldownTurns?: number;
  /**
   * Audio-clock ms before barge-in auto-re-enables after 2 consecutive self-echo hits.
   * Default 60 000 ms (60 s).
   */
  bargeEchoCooldownMs?: number;
}

export type ConversationState =
  | 'escuchando'
  | 'transcribiendo'
  | 'respondiendo'
  | 'hablando'
  | 'cerrada';

/**
 * Barge-in mode. `off` keeps V1 behaviour: nothing is heard while the agent talks.
 * `altavoces` assumes the microphone hears the agent's own voice: the echo level is
 * measured from the first sound of each phrase (never from the silence before it) and
 * kept for the whole session. `auriculares` assumes no echo: any sustained speech over
 * the gate interrupts.
 */
export type BargeInLevel = 'off' | 'altavoces' | 'auriculares';

/** `true` activa el modo por defecto ('altavoces'); `false` lo apaga. */
export type BargeInOption = boolean | BargeInLevel;

/** Por defecto se protege del eco de los altavoces antes de aceptar una voz. */
const DEFAULT_BARGE_IN: Exclude<BargeInLevel, 'off'> = 'altavoces';

/**
 * Normaliza la opción pública. `undefined` significa activado: el corte ya no
 * es opt-in, pero `false` y 'off' siguen apagándolo.
 */
function resolveBargeIn(value: BargeInOption | undefined): BargeInLevel {
  if (value === undefined || value === true) return DEFAULT_BARGE_IN;
  if (value === false) return 'off';
  return value;
}

const BARGE_IN: Record<
  Exclude<BargeInLevel, 'off'>,
  { factor: number; sustainMs: number; calibrate: boolean }
> = {
  altavoces: { factor: 2, sustainMs: 400, calibrate: true },
  auriculares: { factor: 1, sustainMs: 300, calibrate: false },
};

/** Echo is measured over this much audio at the start of each phrase. */
const CALIBRATE_MS = 500;

export interface SpeakControl {
  /** Call when each phrase starts playing: the echo level is measured again. */
  phraseStart(): void;
  /** True once the user interrupted; the runner must stop producing sound. */
  interrupted(): boolean;
  /**
   * Señal de cancelación de ESTA reproducción. Se aborta al interrumpir o al
   * cerrar la sesión: pásala a `speakChunked` (tts.ts) para cortar la síntesis
   * en curso sin tocar el texto que ya se había enviado.
   */
  readonly signal: AbortSignal;
}

export type SpeakOutcome = 'fin' | 'interrumpido';

const FILLERS = new Set([
  'eh',
  'em',
  'mm',
  'mmm',
  'ah',
  'uh',
  'um',
  'hm',
  'ajá',
  'aja',
  'oh',
  'eh eh',
]);
const HALLUCINATIONS = [
  'subtitulos por la comunidad de amara',
  'subtitulado por la comunidad de amara',
  'gracias por ver el video',
  'gracias por ver el vídeo',
  'suscribete',
  'amara org',
];
const CLOSERS = new Set([
  'adios',
  'hasta luego',
  'hasta ahora',
  'nada mas',
  'gracias nada mas',
  'ya esta',
  'ya esta gracias',
  'para',
  'para ya',
  'espera',
  'espera un momento',
  'un momento',
  'calla',
  'callate',
  'cierra la conversacion',
  'fin de la conversacion',
  'terminar conversacion',
  'terminamos',
]);

export function normaliseSpeech(text: string): string {
  return foldAccents(text)
    .replace(/[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when the utterance only closes the conversation. Exact phrases only: "para" inside a task is a task. */
export function isClosingPhrase(text: string): boolean {
  const n = normaliseSpeech(text).replace(/^(vale |bueno |ok |asistenta )+/, '');
  return CLOSERS.has(n);
}

const STOP_THINKING = new Set([
  'para',
  'para ya',
  'para eso',
  'detente',
  'alto',
  'stop',
  'cancela',
  'cancelalo',
  'cancela eso',
  'olvidalo',
  'deja eso',
  'espera',
  'espera un momento',
]);

/** Exact stop phrases while the agent is thinking. "Para" inside a sentence is a correction, not a stop. */
export function isStopThinkingPhrase(text: string): boolean {
  const n = normaliseSpeech(text).replace(/^(vale |bueno |ok |asistenta |por favor )+/, '');
  return STOP_THINKING.has(n);
}

/** True for transcripts that carry no request: empty, filler or a known whisper hallucination. */
export function isNoise(text: string): boolean {
  const n = normaliseSpeech(text);
  if (n.length < 2) return true;
  if (FILLERS.has(n)) return true;
  return HALLUCINATIONS.some((h) => n.includes(normaliseSpeech(h)));
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}

const msToSamples = (ms: number): number => Math.round((ms * SAMPLE_RATE) / 1000);

export class ConversationSession {
  #o: Required<
    Omit<
      ConversationOptions,
      | 'transcriber'
      | 'prepareTranscriber'
      | 'onUtterance'
      | 'onClose'
      | 'bargeIn'
      | 'bargeVad'
      | 'bargeVadProb'
      | 'bargeVadRecheckMs'
      | 'bargeVadTimeoutMs'
      | 'speakerGate'
      | 'onSpeakerRejected'
      | 'onSteer'
      | 'onStop'
      | 'bargeEchoCooldownTurns'
      | 'bargeEchoCooldownMs'
    >
  >;
  #prepareTranscriber: ConversationOptions['prepareTranscriber'];
  #transcriber: ConversationOptions['transcriber'];
  #onUtterance: ConversationOptions['onUtterance'];
  #onClose: ConversationOptions['onClose'];
  #onSteer: ConversationOptions['onSteer'];
  #onStop: ConversationOptions['onStop'];

  #state: ConversationState = 'escuchando';
  /** Audio clock: samples of listening time since the session (or the last answer) began. */
  #idleSamples = 0;
  #skipSamples = 0;
  #preRoll: Float32Array[] = [];
  #preRollSamples = 0;
  #early?: { blocks: Float32Array[]; samples: number; gap: number; bursts: number; skip: number };
  #speech: Float32Array[] = [];
  #speechSamples = 0;
  #voicedSamples = 0;
  #silentSamples = 0;
  #pendingStart = 0;
  #inSpeech = false;
  #failures = 0;
  #utterances = 0;
  #lastHeard = '';
  #lastError = '';
  #generation = 0;
  #bargeIn: BargeInLevel;
  readonly #configuredBargeIn: BargeInLevel;
  readonly #bargeEchoCooldownTurns: number;
  readonly #bargeEchoCooldownMs: number;
  #bargeCooldownActive = false;
  #bargeCooldownTurnsLeft = 0;
  #bargeCooldownUntilSamples = 0;
  /** Monotonic audio clock across all states (listening, thinking, speaking). */
  #audioClockSamples = 0;
  #bargeIns = 0;
  /** Interrupciones cuya frase sembrada acabó en turno real (o cierre pedido). */
  #bargeTrue = 0;
  /** Interrupciones cuya frase sembrada era ruido descartado: falso disparo. */
  #bargeFalseNoise = 0;
  /** Interrupciones cuya frase sembrada era mi propia voz por los altavoces. */
  #bargeFalseEcho = 0;
  /** Interrupciones cuya frase sembrada no llegó a clasificarse (cortada, error
   * de STT, timeout, sesión cerrada antes): ni verdadera ni falsa, desconocida. */
  #bargeUnclassified = 0;
  /** Which turn is allowed to resume listening when it ends (an interrupted one is not). */
  #turnSeq = 0;
  /** El control y el resultado pertenecen a cada reproducción, incluso si
   * la síntesis interrumpida tarda en terminar y ya suena otra respuesta. */
  #playback: {
    stop: (() => void) | undefined;
    interrupted: boolean;
    controller: AbortController;
  } | null = null;
  #echoSum = 0;
  /** True once the first sound of this phrase was heard; silence never calibrates. */
  #echoStarted = false;
  /** Highest echo level measured in this session: a quieter phrase never lowers the bar. */
  #echoMax = 0;
  /** What was being read, to recognise the agent's own voice in an interrupting utterance. */
  #spokenWords = new Set<string>();
  #bargeSeeded = false;
  #echoLoops = 0;
  #echoSamples = 0;
  #loudSamples = 0;
  #speakBuf: Float32Array[] = [];
  #speakBufSamples = 0;
  /** True until the transcriber's own promise settles, even after our timeout gave up on it. */
  #transcribing = false;
  #gating = false;
  /** VAD confirmation of the barge trigger; undefined falls back to pure energy. */
  #bargeVad: ConversationOptions['bargeVad'];
  readonly #bargeVadProb: number;
  readonly #bargeVadRecheckMs: number;
  readonly #bargeVadTimeoutMs: number;
  readonly #speakerGate: ConversationOptions['speakerGate'];
  readonly #onSpeakerRejected: ConversationOptions['onSpeakerRejected'];
  /**
   * Playback counter: bumps when a playback starts and when it ends or is cut,
   * so anything asynchronous spawned by one playback (a VAD check) can never
   * act on the next one. #generation only covers session close.
   */
  #speakSeq = 0;
  /** Preserve the calibrated echo threshold while a VAD verdict is pending. */
  #vadThreshold: number | null = null;
  /** Monotonic id per check: a timed-out check's late answer is dead too. */
  #vadCheckId = 0;
  #vadErrors = 0;
  /** Audio clock while speaking: samples fed since the session began. */
  #speakClockSamples = 0;
  /** A rejected candidate cannot re-check until the clock passes this. */
  #vadRearmAt = 0;
  /** Candidates the VAD rejected as not-speech: interruptions that never happened. */
  #bargeVadRejected = 0;

  constructor(opts: ConversationOptions) {
    this.#o = {
      gateRms: opts.gateRms ?? 0.05,
      startMs: opts.startMs ?? 150,
      endSilenceMs: opts.endSilenceMs ?? 900,
      maxUtteranceMs: opts.maxUtteranceMs ?? 30_000,
      preRollMs: opts.preRollMs ?? 300,
      minVoicedMs: opts.minVoicedMs ?? 300,
      idleMs: opts.idleMs ?? 45_000,
      tailMs: opts.tailMs ?? 800,
      transcribeTimeoutMs: opts.transcribeTimeoutMs ?? 30_000,
      maxFailures: opts.maxFailures ?? 3,
    };
    this.#bargeIn = resolveBargeIn(opts.bargeIn);
    this.#configuredBargeIn = this.#bargeIn;
    this.#bargeEchoCooldownTurns = Math.max(1, opts.bargeEchoCooldownTurns ?? 2);
    this.#bargeEchoCooldownMs = Math.max(0, opts.bargeEchoCooldownMs ?? 60_000);
    this.#bargeVad = opts.bargeVad;
    this.#bargeVadProb = opts.bargeVadProb ?? 0.5;
    this.#bargeVadRecheckMs = Math.max(0, opts.bargeVadRecheckMs ?? 1000);
    this.#bargeVadTimeoutMs = Math.max(1, opts.bargeVadTimeoutMs ?? 1500);
    this.#prepareTranscriber = opts.prepareTranscriber;
    this.#transcriber = opts.transcriber;
    this.#onUtterance = opts.onUtterance;
    this.#onClose = opts.onClose;
    this.#onSteer = opts.onSteer;
    this.#onStop = opts.onStop;
    this.#speakerGate = opts.speakerGate;
    this.#onSpeakerRejected = opts.onSpeakerRejected;
  }

  state(): ConversationState {
    return this.#state;
  }

  /** Current barge-in status (active level, originally configured level, and temporary echo-cooldown pause). */
  bargeInState(): { level: BargeInLevel; configured: BargeInLevel; paused: boolean } {
    return {
      level: this.#bargeIn,
      configured: this.#configuredBargeIn,
      paused: this.#bargeCooldownActive,
    };
  }

  stats(): {
    state: ConversationState;
    utterances: number;
    lastHeard: string;
    lastError: string;
    bargeIns: number;
    bargeTrue: number;
    bargeFalseNoise: number;
    bargeFalseEcho: number;
    bargeUnclassified: number;
    /** Sembrada con transcript aun en vuelo: ni clasificada ni desconocida todavia. */
    bargePending: number;
    /** Candidatos ruidosos que el VAD rechazó: cortes evitados, no falsos disparos. */
    bargeVadRejected: number;
  } {
    return {
      bargeIns: this.#bargeIns,
      bargeTrue: this.#bargeTrue,
      bargeFalseNoise: this.#bargeFalseNoise,
      bargeFalseEcho: this.#bargeFalseEcho,
      bargeUnclassified: this.#bargeUnclassified,
      bargeVadRejected: this.#bargeVadRejected,
      bargePending:
        this.#bargeIns -
        this.#bargeTrue -
        this.#bargeFalseNoise -
        this.#bargeFalseEcho -
        this.#bargeUnclassified,
      state: this.#state,
      utterances: this.#utterances,
      lastHeard: this.#lastHeard,
      lastError: this.#lastError,
    };
  }

  /**
   * The seeded utterance was abandoned before its transcript could classify it
   * (too short, transcriber busy, STT error/timeout, session closed, or an
   * unrelated submit taking the microphone). Count it as unknown - and never
   * let the mark leak into an unrelated phrase (auditor canary, item 11 r2).
   */
  #dropSeededUnclassified(): void {
    if (!this.#bargeSeeded) return;
    this.#bargeSeeded = false;
    this.#bargeUnclassified++;
  }

  /** Close for good. Idempotent. In-flight transcriptions and turns see a closed session and drop their result. */
  /** Registra el fallo crudo y devuelve la frase en castellano que se muestra. */
  #noteError(err: unknown): string {
    log.warn('voice conversation error', { err });
    return plainVoiceError(err);
  }

  close(reason: CloseReason, detail?: string): void {
    if (this.#state === 'cerrada') return;
    this.#dropSeededUnclassified();
    this.#state = 'cerrada';
    this.#generation++;
    this.#speakSeq++;
    this.#vadThreshold = null;
    // Cerrar también cancela la síntesis en curso; el audio lo para el llamador.
    const playback = this.#playback;
    this.#playback = null;
    playback?.controller.abort();
    this.#resetUtterance();
    try {
      this.#onClose(reason, detail);
    } catch {
      // A throwing close hook must not leave the session half closed.
    }
  }

  /** Feed microphone audio (16 kHz mono float). Only the current state may consume it. */
  feed(pcm: Float32Array): void {
    if (pcm.length > 0 && this.#state !== 'cerrada') {
      this.#audioClockSamples += pcm.length;
      this.#maybeRearmBargeIn();
    }
    if (this.#state === 'hablando') {
      this.#feedWhileSpeaking(pcm);
      return;
    }
    const thinking = this.#state === 'respondiendo' && this.#onSteer !== undefined;
    if ((this.#state !== 'escuchando' && !thinking) || pcm.length === 0) return;
    if (this.#skipSamples > 0) {
      this.#skipSamples = Math.max(0, this.#skipSamples - pcm.length);
      return;
    }
    if (!thinking && !this.#advanceListeningClock(pcm.length)) return;
    const voiced = rms(pcm) >= this.#o.gateRms;

    if (!this.#inSpeech) {
      this.#trackEarly(voiced, pcm.length);
      if (voiced) {
        this.#pendingStart += pcm.length;
        this.#pushPreRoll(pcm);
        if (this.#pendingStart >= msToSamples(this.#o.startMs)) {
          this.#inSpeech = true;
          this.#speech = [...this.#preRoll];
          this.#speechSamples = this.#preRollSamples;
          this.#voicedSamples = this.#pendingStart;
          this.#silentSamples = 0;
        }
      } else {
        this.#pendingStart = 0;
        this.#pushPreRoll(pcm);
      }
      return;
    }

    const before = this.#voicedSamples;
    this.#appendSpeech(pcm, voiced);
    const threshold = msToSamples(Math.max(this.#o.startMs + 1, this.#o.minVoicedMs));
    if (!thinking && before < threshold && this.#voicedSamples >= threshold) {
      try {
        this.#prepareTranscriber?.();
      } catch {
        // Preparation is optional. Only the final transcriber decides the turn.
      }
    }
    if (this.#phraseComplete()) void (thinking ? this.#finishSteer() : this.#finishUtterance());
  }

  #appendSpeech(pcm: Float32Array, voiced: boolean): void {
    this.#speech.push(pcm);
    this.#speechSamples += pcm.length;
    if (voiced) {
      this.#voicedSamples += pcm.length;
      this.#silentSamples = 0;
    } else {
      this.#silentSamples += pcm.length;
    }
  }

  #phraseComplete(): boolean {
    return (
      this.#silentSamples >= msToSamples(this.#o.endSilenceMs) ||
      this.#speechSamples >= msToSamples(this.#o.maxUtteranceMs)
    );
  }

  /** Only a real turn resets this clock. Don't discard the last phrase while
   * collecting its closing silence or checking its speaker, but never start
   * another one after idle. The grace deadline cannot slide with room noise. */
  #advanceListeningClock(samples: number): boolean {
    this.#idleSamples += samples;
    const overrun = this.#idleSamples - msToSamples(this.#o.idleMs);
    if (overrun < 0) return true;
    if (overrun < msToSamples(FINAL_UTTERANCE_GRACE_MS)) {
      if (this.#gating) return false; // Discard new audio while checking the last phrase.
      if (this.#inSpeech) return true;
    }
    this.close('inactividad');
    return false;
  }

  /** A discarded final phrase must not buy another window (or an echo tail). */
  #closeIfIdle(): boolean {
    if (this.#idleSamples < msToSamples(this.#o.idleMs)) return false;
    this.close('inactividad');
    return true;
  }

  // Keep the first syllables when voice arrives in short bursts before the
  // normal start. Never count them towards the gate or the minimum voiced time.
  #trackEarly(voiced: boolean, samples: number): void {
    if (
      this.#state !== 'escuchando' ||
      this.#o.preRollMs <= 0 ||
      this.#gating ||
      this.#transcribing
    ) {
      this.#early = undefined;
      return;
    }
    if (voiced) {
      if (this.#early) this.#early.gap = 0;
      return;
    }
    if (this.#pendingStart) {
      // Up to 100 ms before the first short burst; not the whole preceding silence.
      this.#early ??= {
        blocks: [],
        samples: 0,
        gap: 0,
        bursts: 0,
        skip: Math.max(
          0,
          this.#preRollSamples - this.#pendingStart - msToSamples(Math.min(100, this.#o.preRollMs)),
        ),
      };
      this.#early.bursts++;
    }
    if (!this.#early) return;
    this.#early.gap += samples;
    if (
      this.#early.gap > msToSamples(this.#o.preRollMs) ||
      this.#early.gap >= msToSamples(this.#o.endSilenceMs)
    ) {
      this.#early = undefined;
    }
  }

  #pushPreRoll(pcm: Float32Array): void {
    this.#preRoll.push(pcm);
    this.#preRollSamples += pcm.length;
    // preRollMs of silence before the speech, plus the chunks that detected the start.
    const cap = msToSamples(this.#o.preRollMs + this.#o.startMs);
    while (
      this.#preRoll.length > 1 &&
      this.#preRollSamples - (this.#preRoll[0]?.length ?? 0) >= cap
    ) {
      const old = this.#preRoll.shift();
      if (!old) break;
      this.#preRollSamples -= old.length;
      const early = this.#early;
      if (!early) continue;
      const part = old.subarray(early.skip);
      early.skip = Math.max(0, early.skip - old.length);
      if (!part.length) continue;
      const limit = msToSamples(MAX_EARLY_MS);
      if (part.length > limit) {
        this.#early = undefined;
        continue;
      }
      while (early.samples + part.length > limit) {
        early.samples -= early.blocks.shift()?.length ?? 0;
      }
      // A tiny view into a long recording must not keep its whole buffer alive.
      early.blocks.push(part.byteLength === part.buffer.byteLength ? part : part.slice());
      early.samples += part.length;
    }
  }

  #resetUtterance(): void {
    this.#early = undefined;
    this.#inSpeech = false;
    this.#speech = [];
    this.#speechSamples = 0;
    this.#voicedSamples = 0;
    this.#silentSamples = 0;
    this.#pendingStart = 0;
    this.#preRoll = [];
    this.#preRollSamples = 0;
  }

  /** `realTurn`: only an answered request resets the inactivity clock. */
  #resumeListening(realTurn = false): void {
    if (this.#state === 'cerrada') return;
    this.#resetUtterance();
    if (realTurn) this.#idleSamples = 0;
    else if (this.#closeIfIdle()) return;
    this.#skipSamples = msToSamples(this.#o.tailMs);
    this.#state = 'escuchando';
  }

  async #finishUtterance(): Promise<void> {
    const generation = this.#generation;
    const voiced = this.#voicedSamples;
    // Require two short starts (not one stray click). Preserve the original
    // endpoint and audio budget: a full-length command takes priority over its lead.
    const extra = this.#early;
    const keep =
      extra &&
      extra.bursts >= 2 &&
      extra.samples + this.#speechSamples <= msToSamples(this.#o.maxUtteranceMs);
    const joined = new Float32Array(this.#speechSamples + (keep ? extra.samples : 0));
    let at = 0;
    for (const part of keep ? extra.blocks.concat(this.#speech) : this.#speech) {
      joined.set(part, at);
      at += part.length;
    }
    this.#resetUtterance();
    if (voiced < msToSamples(this.#o.minVoicedMs)) {
      this.#dropSeededUnclassified();
      this.#closeIfIdle();
      return;
    }

    // A previous transcription that outlived its timeout is still running: never two
    // whisper passes at once. This utterance is dropped. The speaker gate holds
    // the same slot: it runs before whisper and never in parallel with it.
    if (this.#transcribing || this.#gating) {
      this.#dropSeededUnclassified();
      this.#lastError = 'la transcripción anterior sigue en curso; descarto esta frase';
      this.#closeIfIdle();
      return;
    }

    // Speaker gate (brecha 3b): the enrolled-voices check runs on the captured
    // audio BEFORE whisper. Rejected or unverifiable audio is dropped here -
    // never transcribed, never answered. Fail closed on error.
    if (this.#speakerGate) {
      this.#gating = true;
      let allowed = false;
      try {
        allowed = await this.#speakerGate(joined);
      } catch (err) {
        log.warn('voice speaker check failed', { err });
        this.#lastError = `no pude verificar la voz; descarto esta frase (${plainVoiceError(err)})`;
      } finally {
        this.#gating = false;
      }
      // close() or /conversacion off during the check: the result is stale.
      if (generation !== this.#generation) return;
      if (!allowed) {
        this.#dropSeededUnclassified();
        this.#onSpeakerRejected?.();
        this.#closeIfIdle();
        return;
      }
    }
    this.#state = 'transcribiendo';
    let text: string;
    try {
      this.#transcribing = true;
      const pending = this.#transcriber(joined);
      void pending.then(
        () => {
          this.#transcribing = false;
        },
        () => {
          this.#transcribing = false;
        },
      );
      text = await this.#withTimeout(pending);
      this.#failures = 0;
    } catch (err) {
      if (generation !== this.#generation) return;
      this.#dropSeededUnclassified();
      this.#failures++;
      this.#lastError = this.#noteError(err);
      if (this.#failures >= this.#o.maxFailures) {
        this.close('fallo', `no consigo transcribir: ${this.#lastError}`);
        return;
      }
      this.#resumeListening();
      return;
    }
    // close() or /conversacion off during the transcription: the result is stale.
    if (generation !== this.#generation) return;
    await this.#handleText(text, generation);
  }

  /**
   * A phrase spoken while the agent thinks. Same gates as a normal utterance (click
   * length, one whisper at a time, enrolled voice), but it never changes the state:
   * the running turn keeps owning it. Stop phrase aborts; anything else steers.
   */
  async #finishSteer(): Promise<void> {
    const generation = this.#generation;
    const turn = this.#turnSeq;
    const voiced = this.#voicedSamples;
    const joined = new Float32Array(this.#speechSamples);
    let at = 0;
    for (const part of this.#speech) {
      joined.set(part, at);
      at += part.length;
    }
    this.#resetUtterance();
    if (voiced < msToSamples(this.#o.minVoicedMs)) return;
    if (this.#transcribing || this.#gating) return;
    const stale = (): boolean =>
      generation !== this.#generation || turn !== this.#turnSeq || this.#state === 'cerrada';
    if (this.#speakerGate) {
      this.#gating = true;
      let allowed = false;
      try {
        allowed = await this.#speakerGate(joined);
      } catch (err) {
        log.warn('voice speaker check failed', { err });
      } finally {
        this.#gating = false;
      }
      if (stale()) return;
      if (!allowed) {
        this.#onSpeakerRejected?.();
        return;
      }
    }
    let text: string;
    try {
      this.#transcribing = true;
      const pending = this.#transcriber(joined);
      void pending.then(
        () => {
          this.#transcribing = false;
        },
        () => {
          this.#transcribing = false;
        },
      );
      text = (await this.#withTimeout(pending)).trim();
    } catch (err) {
      // A failed side phrase never counts toward closing the session.
      this.#lastError = this.#noteError(err);
      return;
    }
    if (stale() || this.#state !== 'respondiendo') return;
    if (isNoise(text) || this.#isSelfEcho(text)) return;
    try {
      if (isStopThinkingPhrase(text)) {
        await this.#onStop?.();
        return;
      }
      if (isClosingPhrase(text)) return;
      const taken = await this.#onSteer?.(text);
      if (taken) this.#lastHeard = text;
    } catch (err) {
      this.#lastError = this.#noteError(err);
    }
  }

  /**
   * Run an utterance that did not come from the microphone stream (the request that
   * came with the wake word, "asistenta, ..."). Only while listening.
   */
  async submit(text: string): Promise<void> {
    if (this.#state !== 'escuchando') return;
    this.#resetUtterance();
    // The seeded audio is discarded here; this text did not come from it.
    this.#dropSeededUnclassified();
    await this.#handleText(text, this.#generation);
  }

  async #handleText(raw: string, generation: number): Promise<void> {
    const text = raw.trim();
    this.#lastHeard = text;
    // Was this utterance seeded by a barge-in? That decides how it counts in the
    // false-trigger metric (item 11): noise or self-echo after interrupting is a
    // false trigger; a real turn (or a spoken close) is a true one.
    const seeded = this.#bargeSeeded;
    this.#bargeSeeded = false;
    if (isNoise(text)) {
      if (seeded) this.#bargeFalseNoise++;
      this.#resumeListening();
      return;
    }
    // The utterance that interrupted the agent may be the agent itself, heard through
    // the speakers. Mostly the same words as what it was reading: not a request.
    if (seeded && this.#isSelfEcho(text)) {
      this.#bargeFalseEcho++;
      this.#echoLoops++;
      this.#lastError = 'me he oído a mí mismo; descarto esa frase';
      // Twice in a row: pause barge-in temporarily and auto-re-enable after cooldown.
      if (this.#echoLoops >= 2 && this.#bargeIn !== 'off') {
        this.#bargeIn = 'off';
        this.#echoLoops = 0;
        this.#bargeCooldownActive = true;
        this.#bargeCooldownTurnsLeft = this.#bargeEchoCooldownTurns;
        this.#bargeCooldownUntilSamples =
          this.#bargeEchoCooldownMs > 0
            ? this.#audioClockSamples + msToSamples(this.#bargeEchoCooldownMs)
            : Number.POSITIVE_INFINITY;
        this.#lastError =
          'me oigo a mí mismo por los altavoces; pauso las interrupciones temporalmente';
      }
      this.#resumeListening();
      return;
    }
    if (seeded) {
      this.#echoLoops = 0;
      this.#bargeTrue++;
    }
    if (isClosingPhrase(text)) {
      this.close('cierre');
      return;
    }

    this.#utterances++;
    this.#state = 'respondiendo';
    const mine = ++this.#turnSeq;
    try {
      await this.#onUtterance(text);
    } catch (err) {
      this.#lastError = this.#noteError(err);
    }
    if (generation !== this.#generation) return;
    // A completed real turn advances the echo-cooldown counter so barge-in resumes automatically.
    this.#maybeRearmBargeIn(true);
    // Interrupted (barge-in) or superseded by a newer turn: that one owns the state now.
    if (mine !== this.#turnSeq || this.#state !== 'respondiendo') return;
    this.#resumeListening(true);
  }

  /** Re-enables barge-in automatically once the echo cooldown (turns or audio time) has elapsed. */
  #maybeRearmBargeIn(completedTurn = false): void {
    if (!this.#bargeCooldownActive || this.#configuredBargeIn === 'off') return;
    if (completedTurn && this.#bargeCooldownTurnsLeft > 0) {
      this.#bargeCooldownTurnsLeft--;
    }
    const timeReady = this.#audioClockSamples >= this.#bargeCooldownUntilSamples;
    const turnsReady = this.#bargeCooldownTurnsLeft <= 0;
    if (!timeReady && !turnsReady) return;
    this.#bargeCooldownActive = false;
    this.#bargeCooldownTurnsLeft = 0;
    this.#bargeCooldownUntilSamples = 0;
    this.#bargeIn = this.#configuredBargeIn;
    this.#echoLoops = 0;
  }

  /**
   * Speak out loud (the greeting or a turn's answer). While it plays the session is
   * 'hablando': the agent's own voice is never taken for a request, and, with barge-in
   * on, the user talking over it aborts `ctl.signal` (and `stop`) and what they say
   * becomes the next utterance. Called while listening (greeting) it resumes listening
   * with the echo tail dropped; called from inside a turn the turn itself resumes
   * afterwards. Resolves once `run` has settled.
   */
  async speak(
    run: (ctl: SpeakControl) => Promise<void>,
    opts: { stop?: () => void; text?: string } = {},
  ): Promise<SpeakOutcome> {
    const fromListening = this.#state === 'escuchando';
    if (!fromListening && this.#state !== 'respondiendo') return 'fin';
    this.#maybeRearmBargeIn();
    if (fromListening) this.#resetUtterance();
    const returnTo: ConversationState = fromListening ? 'escuchando' : 'respondiendo';
    const turn = this.#turnSeq;
    const playback = { controller: new AbortController(), interrupted: false, stop: opts.stop };
    this.#playback = playback;
    this.#speakSeq++;
    this.#state = 'hablando';
    this.#spokenWords = new Set(
      normaliseSpeech(opts.text ?? '')
        .split(' ')
        .filter(Boolean),
    );
    this.#restartCalibration();
    this.#speakBuf = [];
    this.#speakBufSamples = 0;
    const ctl: SpeakControl = {
      phraseStart: () => {
        if (this.#playback === playback) this.#restartCalibration();
      },
      interrupted: () => playback.interrupted,
      signal: playback.controller.signal,
    };
    try {
      await run(ctl);
    } catch (err) {
      // Una síntesis cancelada por corte/cierre no es un fallo que reportar.
      if (!playback.controller.signal.aborted) {
        this.#lastError = this.#noteError(err);
      }
    }
    // A close or interruption detached this playback already. Do not clear the
    // next one's stop hook, pending VAD check or phrase calibration.
    if (this.#playback !== playback) return playback.interrupted ? 'interrumpido' : 'fin';
    this.#playback = null;
    // The playback is over: its VAD check, if any is still in flight, is dead
    // and must not touch the next playback's state, counters or interruptions.
    this.#speakSeq++;
    this.#vadThreshold = null;
    if (this.#state === 'hablando' && turn === this.#turnSeq) {
      this.#state = returnTo;
      if (fromListening) this.#resumeListening();
      else if (this.#onSteer) {
        // Back to thinking after speaking: drop the room echo tail and any half phrase.
        this.#resetUtterance();
        this.#skipSamples = msToSamples(this.#o.tailMs);
      }
    }
    return 'fin';
  }

  #isSelfEcho(text: string): boolean {
    if (this.#spokenWords.size === 0) return false;
    const words = normaliseSpeech(text).split(' ').filter(Boolean);
    if (words.length < 3) return false;
    const inside = words.filter((w) => this.#spokenWords.has(w)).length;
    return inside / words.length >= 0.8;
  }

  #restartCalibration(): void {
    this.#echoSum = 0;
    this.#echoSamples = 0;
    this.#loudSamples = 0;
    this.#echoStarted = false;
  }

  #feedWhileSpeaking(pcm: Float32Array): void {
    // Sin `stop` el corte sigue funcionando: `ctl.signal` aborta la síntesis.
    if (this.#bargeIn === 'off' || pcm.length === 0) return;
    const level = BARGE_IN[this.#bargeIn];
    this.#speakClockSamples += pcm.length;
    const level_rms = rms(pcm);
    // Keep a short tail of what was heard: it seeds the interrupting utterance.
    this.#speakBuf.push(pcm);
    this.#speakBufSamples += pcm.length;
    const keep = msToSamples(this.#o.preRollMs + level.sustainMs) + pcm.length;
    while (
      this.#speakBuf.length > 1 &&
      this.#speakBufSamples - (this.#speakBuf[0]?.length ?? 0) >= keep
    ) {
      this.#speakBufSamples -= this.#speakBuf.shift()?.length ?? 0;
    }
    // Keep the candidate's beginning and real closing silence while Silero
    // scores it. Never start STT or join a later phrase before the verdict.
    if (this.#vadThreshold !== null) {
      if (!this.#phraseComplete()) this.#appendSpeech(pcm, level_rms >= this.#vadThreshold);
      return;
    }
    // altavoces: the room's echo of our own voice is measured over CALIBRATE_MS from the
    // first SOUND of the phrase. Never from the moment playback was requested: the player
    // takes hundreds of ms to start, and that window is silence (measuring it made the
    // agent cut itself off and answer itself). Declared: a user already talking when the
    // phrase starts is measured as echo for that phrase.
    let echo = 0;
    if (level.calibrate) {
      if (!this.#echoStarted) {
        if (level_rms < this.#o.gateRms) return;
        this.#echoStarted = true;
      }
      if (this.#echoSamples < msToSamples(CALIBRATE_MS)) {
        this.#echoSum += level_rms * pcm.length;
        this.#echoSamples += pcm.length;
        this.#echoMax = Math.max(this.#echoMax, this.#echoSum / this.#echoSamples);
        return;
      }
      echo = Math.max(this.#echoMax, this.#echoSum / Math.max(1, this.#echoSamples));
    }
    const threshold = Math.max(this.#o.gateRms, level.factor * echo);
    if (level_rms >= threshold) this.#loudSamples += pcm.length;
    else this.#loudSamples = 0;
    if (this.#loudSamples < msToSamples(level.sustainMs)) return;

    // Candidate over the energy bar. With a VAD scorer the sound is NOT cut yet:
    // the buffered audio is scored by shape first, and only speech interrupts.
    if (this.#bargeVad && this.#speakClockSamples < this.#vadRearmAt) {
      // Cooldown after a rejection: require a fresh full sustain.
      this.#loudSamples = 0;
      return;
    }
    // Freeze the onset here. The rolling buffer and loud-sample counter can
    // both lose a short command by the time the async VAD accepts it.
    this.#resetUtterance();
    this.#speech = [...this.#speakBuf];
    this.#speechSamples = this.#speakBufSamples;
    this.#voicedSamples = this.#loudSamples;
    this.#inSpeech = true;
    if (this.#bargeVad) this.#startVadCheck(threshold);
    else this.#interruptWhileSpeaking();
  }

  /**
   * Score the current candidate with the VAD. Confirmed speech interrupts exactly
   * like the energy trigger; rejected audio rearms after a cooldown and the agent
   * is never cut. A scorer error - or a check that passes its deadline - falls
   * back to the energy behaviour (the user explicitly enabled interruptions);
   * three consecutive errors drop the scorer for the session. A check that
   * lands after its playback ended or was cut is dropped whole, counters
   * included: the tail after playback is already heard through the normal
   * listening path.
   */
  #startVadCheck(threshold: number): void {
    const vad = this.#bargeVad;
    if (!vad) return;
    const seq = this.#speakSeq;
    const checkId = ++this.#vadCheckId;
    this.#vadThreshold = threshold;
    let settled = false;
    /**
     * Every late answer - resolution, rejection, error, timeout - dies here,
     * BEFORE touching vadErrors, lastError, rearm, the slot or the cut
     * counters: a check from playback A must never act on playback B (auditor
     * canary: A triggers, A ends, B speaks, A's late 0.99 used to stop B).
     */
    const live = (): boolean => !settled && seq === this.#speakSeq && this.#vadCheckId === checkId;
    const onProb = (prob: number): void => {
      if (!live()) return;
      settled = true;
      clearTimeout(timer);
      this.#vadThreshold = null;
      if (this.#state !== 'hablando') return;
      if (prob >= this.#bargeVadProb) {
        this.#vadErrors = 0;
        this.#interruptWhileSpeaking();
        return;
      }
      this.#vadErrors = 0;
      this.#bargeVadRejected++;
      this.#resetUtterance();
      this.#loudSamples = 0;
      this.#vadRearmAt = this.#speakClockSamples + msToSamples(this.#bargeVadRecheckMs);
    };
    const onErr = (why: string): void => {
      if (!live()) return;
      settled = true;
      clearTimeout(timer);
      this.#vadThreshold = null;
      this.#vadErrors++;
      this.#lastError = `el detector de voz falló (${why}); interrumpo como antes`;
      if (this.#vadErrors >= 3) {
        this.#bargeVad = undefined;
        this.#lastError =
          'el detector de voz falló 3 veces seguidas; cortes por energía el resto de la sesión';
      }
      // Error fallback: the user explicitly enabled interruptions, so a
      // candidate we cannot score still cuts, exactly like the energy trigger.
      if (this.#state !== 'hablando') return;
      this.#interruptWhileSpeaking();
    };
    const timer = setTimeout(
      () => onErr(`no respondió en ${this.#bargeVadTimeoutMs}ms`),
      this.#bargeVadTimeoutMs,
    );
    const fail = (err: unknown): void => onErr(err instanceof Error ? err.message : String(err));
    try {
      void vad(this.#joinSpeakBuf()).then(onProb, fail);
    } catch (err) {
      fail(err);
    }
  }

  #joinSpeakBuf(): Float32Array {
    const joined = new Float32Array(this.#speakBufSamples);
    let at = 0;
    for (const part of this.#speakBuf) {
      joined.set(part, at);
      at += part.length;
    }
    return joined;
  }

  /** Interruption: stop the sound NOW and make what was heard the start of an utterance. */
  #interruptWhileSpeaking(): void {
    const playback = this.#playback;
    if (!playback) return;
    playback.interrupted = true;
    this.#playback = null;
    this.#bargeIns++;
    this.#speakSeq++;
    this.#vadThreshold = null;
    this.#turnSeq++;
    this.#bargeSeeded = true;
    this.#speakBuf = [];
    this.#speakBufSamples = 0;
    this.#idleSamples = 0;
    this.#skipSamples = 0;
    this.#state = 'escuchando';
    // Publicar el estado antes de abortar: un callback puede cerrar la sesión.
    playback.controller.abort();
    try {
      playback.stop?.();
    } catch {
      // The sound is already being cut by the caller's own abort; never throw into the audio path.
    }
    if (this.#bargeSeeded && this.#phraseComplete()) void this.#finishUtterance();
  }

  #withTimeout<T>(p: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error(`la transcripción tardó más de ${this.#o.transcribeTimeoutMs / 1000}s`)),
        this.#o.transcribeTimeoutMs,
      );
      timer.unref?.();
    });
    return Promise.race([p, limit]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }
}
