import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import { log } from '../log.js';
import { createSonioxPartialStream, type SonioxPartialStream } from '../voice/soniox.js';
import {
  analizarMensajeCliente,
  crearEstadoSesionVozLive,
  type EstadoLlamadaVozLive,
  type EstadoSesionVozLive,
  type EventoLlamadaVozLive,
  esEstadoTerminalLlamada,
  type MensajeClienteVozLive,
  puedeInterrumpirLlamada,
  redactarParaLog,
  registrarActividadEnSesion,
  registrarAudioEnSesion,
  SUBPROTOCOLO_VOZ_LIVE,
  transicionarLlamada,
  validarMarcoBinario,
} from './voz-live-protocolo.js';
import { partirPrimeraFrase, respuestaRapida } from './voz-rapida.js';
import {
  CortadorFrases,
  OCUPADA,
  PERDONA_OIR,
  PERDONA_PENSAR,
  restoPorDecir,
} from './voz-turno.js';

const MAX_PAYLOAD_BYTES = 256 * 1024;
const AUTH_TIMEOUT_MS = 5_000;
const APPROVAL_POLL_MS = 800;
const MIN_UTTERANCE_BYTES = 3_200;
const MAX_UTTERANCE_SECONDS = 60;
const DEFAULT_SAMPLE_RATE = 16_000;
const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 48_000;
const MAX_HABLADO = 700;
const RESTO_ESCRITO = 'El resto te lo dejo escrito.';

const LOCAL_HOST_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export const VOZ_LIVE_WS_PATH = '/api/voz/live';

export interface VozLiveAttachOptions {
  /**
   * Cuando es `false`, `onUpgrade` ignora rutas distintas de `/api/voz/live`
   * para permitir multiplexar varios servidores WebSocket sobre el mismo HTTP Server.
   * Por defecto `true` (responde 404 a otras rutas).
   */
  handleOtherRoutes?: boolean;
  /**
   * Si es `false`, no registra el listener `server.on('upgrade', ...)` y el
   * llamador invoca `handleUpgrade(req, socket, head)` manualmente. Por defecto `true`.
   */
  attachUpgradeListener?: boolean;
}

export interface AttachedVozLiveWs {
  close(): Promise<void>;
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean;
}

export type VozLiveApprovalDecision = 'once' | 'session' | 'always' | 'deny';

export interface VozLiveApprovalItem {
  id: string;
  summary?: string;
  tool?: string;
  description?: string;
  reason?: string;
  question?: string;
}

export interface VozLiveDeps {
  token: string;
  allowedHosts?: readonly string[];
  miniApp?: (initData: string) => Promise<boolean> | boolean;
  transcribe: (audio: Buffer, mime: string) => Promise<string>;
  chat: (
    text: string,
    opts: {
      voz: true;
      onDelta: (d: string) => void;
      onOcupado: () => void;
      signal?: AbortSignal;
    },
  ) => Promise<unknown>;
  speak?: (text: string) => Promise<{ data: Buffer; mimeType: string } | null>;
  approvals?: () => VozLiveApprovalItem[] | Promise<VozLiveApprovalItem[]>;
  approve?: (id: string, decision: VozLiveApprovalDecision) => Promise<unknown> | unknown;
  prewarm?: () => void;
  registrarTurno?: (corte: AbortController) => (() => void) | boolean | undefined;
  ttsLabel?: () => string;
  soniox?: {
    enabled?: () => boolean;
    createStream?: typeof createSonioxPartialStream;
  };
}

export interface VozLiveTimings {
  sttMs: number;
  chatMs: number;
  ttsMs: number;
  firstAudioMs: number | null;
  totalMs: number;
  rapida: boolean;
}

type ServerMessage =
  | { type: 'ready'; sttEngine: 'soniox' | 'whisper'; ttsEngine: string }
  | { type: 'state'; state: 'listening' | 'transcribing' | 'thinking' | 'speaking' }
  | { type: 'partial'; text: string }
  | { type: 'transcript'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'audio'; seq: number; text: string; mime?: string; data?: string }
  | { type: 'approval'; id: string; summary: string }
  | { type: 'approval_resolved'; id: string; ok: boolean }
  | { type: 'interrupted' }
  | { type: 'turn_done'; text: string; timings: VozLiveTimings }
  | { type: 'error'; message: string; retryable: boolean }
  | { type: 'pong' };

function hostHeaderName(header: string | undefined): string {
  const host = (header ?? '').trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? '' : host.slice(0, end + 1);
  }
  return host.replace(/:\d*$/, '').replace(/\.$/, '');
}

function hostAllowed(header: string | undefined, extra: readonly string[] = []): boolean {
  const name = hostHeaderName(header);
  if (LOCAL_HOST_NAMES.has(name) || /^127(\.\d{1,3}){3}$/.test(name)) return true;
  return name !== '' && extra.some((h) => hostHeaderName(h) === name);
}

function tokenMatches(received: string, expected: string): boolean {
  const a = createHash('sha256').update(received, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/** Construye un WAV PCM16 mono limpio con cabecera RIFF de 44 bytes. */
export function buildPcm16Wav(pcm: Buffer, sampleRate = DEFAULT_SAMPLE_RATE): Buffer {
  const rate = clampSampleRate(sampleRate);
  const paddedBody = pcm.length % 2 === 0 ? pcm : Buffer.concat([pcm, Buffer.alloc(1)]);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + paddedBody.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, paddedBody]);
}

function clampSampleRate(rate: unknown): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return DEFAULT_SAMPLE_RATE;
  return Math.min(MAX_SAMPLE_RATE, Math.max(MIN_SAMPLE_RATE, Math.round(rate)));
}

function isSonioxEnabled(deps: VozLiveDeps): boolean {
  if (deps.soniox?.enabled) return deps.soniox.enabled();
  return (
    process.env.PA_VOZ_LIVE_SONIOX === '1' && Boolean((process.env.SONIOX_API_KEY ?? '').trim())
  );
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function parseJsonRecord(data: RawData): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(toBuffer(data).toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function trocear(texto: string): string[] {
  const out: string[] = [];
  let resto = texto.trim();
  while (resto) {
    const [a, b] = partirPrimeraFrase(resto, 40, 220);
    if (!a) break;
    out.push(a);
    resto = b;
  }
  return out;
}

function extractChatText(result: unknown, fallback: string): string {
  if (
    typeof result === 'object' &&
    result !== null &&
    typeof (result as { text?: unknown }).text === 'string'
  ) {
    return (result as { text: string }).text;
  }
  return fallback;
}

function approvalSummary(item: VozLiveApprovalItem): string {
  return (
    item.summary ??
    item.description ??
    item.question ??
    item.reason ??
    item.tool ??
    'Accion pendiente de aprobar'
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err ?? '');
}

function rejectUpgrade(socket: Duplex, statusLine: string): void {
  try {
    socket.write(`${statusLine}\r\nConnection: close\r\n\r\n`);
  } catch {
    // El socket pudo cerrarse antes de escribir.
  }
  socket.destroy();
}

export function isVozLiveUpgradePath(req: IncomingMessage): boolean {
  try {
    return new URL(req.url ?? '/', 'http://localhost').pathname === VOZ_LIVE_WS_PATH;
  } catch {
    return false;
  }
}

function sanitizeForLog(msg: Record<string, unknown>): unknown {
  if (typeof msg.initData === 'string') {
    return redactarParaLog({ ...msg, initData: '[redactado]' });
  }
  return redactarParaLog(msg);
}

function isApprovalDecision(value: unknown): value is VozLiveApprovalDecision {
  return value === 'once' || value === 'session' || value === 'always' || value === 'deny';
}

type AudioV1Mensaje = Extract<MensajeClienteVozLive, { tipo: 'audio' }>;

class VozLiveSession {
  readonly #ws: WebSocket;
  readonly #deps: VozLiveDeps;

  #estado: EstadoLlamadaVozLive;
  #authenticated = false;
  #authenticating = false;
  #closed = false;
  #authTimer: ReturnType<typeof setTimeout> | null = null;
  #sesionV1: EstadoSesionVozLive | null = null;
  #pendingBinaryChunk: AudioV1Mensaje | null = null;

  #turnGen = 0;
  #utteranceActive = false;
  #sampleRate = DEFAULT_SAMPLE_RATE;
  #pcmChunks: Buffer[] = [];
  #pcmBytes = 0;

  #sonioxStream: SonioxPartialStream | null = null;
  #sonioxSegments: string[] = [];
  #sonioxCurrentFinal = '';
  #sonioxFailed = false;

  #activeCorte: AbortController | null = null;
  #activeLiberar: (() => void) | null = null;
  #approvalTimer: ReturnType<typeof setInterval> | null = null;
  readonly #seenApprovals = new Set<string>();

  constructor(ws: WebSocket, deps: VozLiveDeps) {
    this.#ws = ws;
    this.#deps = deps;
    const inicial = transicionarLlamada('idle', 'conectar');
    this.#estado = inicial.ok ? inicial.valor : 'conectando';

    this.#authTimer = setTimeout(() => {
      if (!this.#authenticated && !this.#closed) {
        this.#failAuth();
      }
    }, AUTH_TIMEOUT_MS);
    this.#authTimer.unref?.();

    this.#ws.on('message', (data, isBinary) => {
      void this.#onMessage(data, isBinary);
    });
    this.#ws.on('close', () => this.dispose());
    this.#ws.on('error', () => this.dispose());
  }

  #transition(evento: EventoLlamadaVozLive): void {
    const next = transicionarLlamada(this.#estado, evento);
    if (next.ok) {
      this.#estado = next.valor;
    }
  }

  dispose(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#turnGen++;
    if (!esEstadoTerminalLlamada(this.#estado)) {
      this.#transition('desconectar');
    }
    if (this.#authTimer) {
      clearTimeout(this.#authTimer);
      this.#authTimer = null;
    }
    this.#pendingBinaryChunk = null;
    this.#sesionV1 = null;
    this.#abortActiveTurn();
    this.#resetUtterance();
  }

  #send(msg: ServerMessage): void {
    if (this.#closed || this.#ws.readyState !== WebSocket.OPEN) return;
    this.#ws.send(JSON.stringify(msg));
  }

  #failAuth(): void {
    if (this.#authTimer) {
      clearTimeout(this.#authTimer);
      this.#authTimer = null;
    }
    this.#transition('fallo');
    this.#send({ type: 'error', message: 'No autorizado', retryable: false });
    try {
      this.#ws.close(4401, 'No autorizado');
    } catch {
      // Ya cerrado.
    }
    this.dispose();
  }

  #hangup(): void {
    this.#transition('terminar');
    this.dispose();
    try {
      this.#ws.close(1000, 'hangup');
    } catch {
      // Ya cerrado.
    }
  }

  async #onMessage(data: RawData, isBinary: boolean): Promise<void> {
    if (this.#closed) return;

    if (!this.#authenticated) {
      if (this.#authenticating || isBinary) {
        this.#failAuth();
        return;
      }
      await this.#handleAuth(data);
      return;
    }

    if (isBinary) {
      const buf = toBuffer(data);
      if (this.#pendingBinaryChunk) {
        const pending = this.#pendingBinaryChunk;
        this.#pendingBinaryChunk = null;
        const marco = validarMarcoBinario(buf.length);
        if (!marco.ok) {
          this.#send({ type: 'error', message: marco.error.mensaje, retryable: true });
          return;
        }
        const sesion = this.#sesionV1 ?? crearEstadoSesionVozLive(pending.llamadaId, Date.now());
        const reg = registrarAudioEnSesion(sesion, pending, Date.now(), buf.length);
        if (!reg.ok) {
          this.#send({ type: 'error', message: reg.error.mensaje, retryable: true });
          return;
        }
        this.#sesionV1 = reg.valor;
        if (pending.codec !== 'pcm16') {
          this.#send({
            type: 'error',
            message: 'Solo se admite audio pcm16 en llamada en vivo.',
            retryable: true,
          });
          return;
        }
        this.#handleAudioChunk(buf, pending.sampleRate);
        return;
      }
      this.#handleAudioChunk(buf);
      return;
    }

    const msg = parseJsonRecord(data);
    if (!msg) return;

    if (typeof msg.tipo === 'string' || msg.v !== undefined) {
      const parsed = analizarMensajeCliente(msg, { ahoraMs: Date.now() });
      if (!parsed.ok) {
        log.warn('voz-live: mensaje v1 rechazado', {
          codigo: parsed.error.codigo,
          campo: parsed.error.campo,
          mensaje: sanitizeForLog(msg),
        });
        this.#send({ type: 'error', message: parsed.error.mensaje, retryable: true });
        return;
      }
      await this.#handleV1Message(parsed.valor);
      return;
    }

    if (typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'start_utterance':
        this.#beginUtterance(msg.sampleRate);
        break;
      case 'end_utterance':
        await this.#finishUtterance();
        break;
      case 'interrupt':
        this.#handleInterrupt();
        break;
      case 'approval_reply':
        await this.#handleApprovalReply(msg);
        break;
      case 'ping':
        this.#send({ type: 'pong' });
        break;
      case 'hangup':
        this.#hangup();
        break;
    }
  }

  #touchV1Session(llamadaId: string): boolean {
    const now = Date.now();
    if (!this.#sesionV1 || this.#sesionV1.llamadaId !== llamadaId) {
      this.#sesionV1 = crearEstadoSesionVozLive(llamadaId, now);
      return true;
    }
    const act = registrarActividadEnSesion(this.#sesionV1, now);
    if (!act.ok) {
      this.#send({ type: 'error', message: act.error.mensaje, retryable: false });
      return false;
    }
    this.#sesionV1 = act.valor;
    return true;
  }

  async #handleV1Message(msg: MensajeClienteVozLive): Promise<void> {
    switch (msg.tipo) {
      case 'hola':
        // Ya autenticado en esta conexión.
        break;
      case 'iniciar-llamada':
        if (!this.#touchV1Session(msg.llamadaId)) return;
        this.#beginUtterance(DEFAULT_SAMPLE_RATE);
        break;
      case 'audio': {
        const now = Date.now();
        const sesion = this.#sesionV1 ?? crearEstadoSesionVozLive(msg.llamadaId, now);
        if (msg.binario === true) {
          if (sesion.llamadaId !== msg.llamadaId) {
            this.#send({
              type: 'error',
              message: 'El chunk es de otra llamada.',
              retryable: true,
            });
            return;
          }
          this.#sesionV1 = sesion;
          this.#pendingBinaryChunk = msg;
          return;
        }
        const reg = registrarAudioEnSesion(sesion, msg, now);
        if (!reg.ok) {
          this.#send({ type: 'error', message: reg.error.mensaje, retryable: true });
          return;
        }
        this.#sesionV1 = reg.valor;
        if (msg.codec !== 'pcm16') {
          this.#send({
            type: 'error',
            message: 'Solo se admite audio pcm16 en llamada en vivo.',
            retryable: true,
          });
          return;
        }
        const pcm = Buffer.from(msg.datosBase64 ?? '', 'base64');
        this.#handleAudioChunk(pcm, msg.sampleRate);
        break;
      }
      case 'fin-de-habla':
        if (!this.#touchV1Session(msg.llamadaId)) return;
        await this.#finishUtterance();
        break;
      case 'interrumpir':
        if (!this.#touchV1Session(msg.llamadaId)) return;
        this.#handleInterrupt();
        break;
      case 'texto':
        if (!this.#touchV1Session(msg.llamadaId)) return;
        await this.#handleTextTurn(msg.texto);
        break;
      case 'ping':
        if (this.#sesionV1) {
          const act = registrarActividadEnSesion(this.#sesionV1, Date.now());
          if (act.ok) this.#sesionV1 = act.valor;
        }
        this.#send({ type: 'pong' });
        break;
      case 'pong':
      case 'silenciar':
      case 'reproduccion':
        if ('llamadaId' in msg) {
          this.#touchV1Session(msg.llamadaId);
        }
        break;
      case 'terminar-llamada':
        this.#hangup();
        break;
    }
  }

  async #handleAuth(data: RawData): Promise<void> {
    const msg = parseJsonRecord(data);
    if (!msg) {
      this.#failAuth();
      return;
    }

    let credentialToken = '';
    let credentialInitData = '';

    if (typeof msg.tipo === 'string' || msg.v !== undefined) {
      const parsed = analizarMensajeCliente(msg, { ahoraMs: Date.now() });
      if (!parsed.ok || parsed.valor.tipo !== 'hola') {
        log.warn('voz-live: hola rechazado', { mensaje: sanitizeForLog(msg) });
        this.#failAuth();
        return;
      }
      credentialToken = parsed.valor.tokenSesion;
      credentialInitData = parsed.valor.tokenSesion;
    } else if (msg.type === 'auth') {
      credentialToken = typeof msg.token === 'string' ? msg.token : '';
      credentialInitData = typeof msg.initData === 'string' ? msg.initData : '';
    } else {
      log.warn('voz-live: primer mensaje no es auth', { mensaje: sanitizeForLog(msg) });
      this.#failAuth();
      return;
    }

    this.#authenticating = true;
    let ok = false;
    try {
      if (credentialToken.length > 0 && tokenMatches(credentialToken, this.#deps.token)) {
        ok = true;
      } else if (credentialInitData.length > 0 && this.#deps.miniApp) {
        ok = Boolean(await this.#deps.miniApp(credentialInitData));
      }
    } catch {
      ok = false;
    } finally {
      this.#authenticating = false;
    }

    if (this.#closed) return;
    if (!ok) {
      log.warn('voz-live: credencial inválida', { mensaje: sanitizeForLog(msg) });
      this.#failAuth();
      return;
    }

    if (this.#authTimer) {
      clearTimeout(this.#authTimer);
      this.#authTimer = null;
    }
    this.#authenticated = true;
    this.#transition('autenticada');

    try {
      this.#deps.prewarm?.();
    } catch {
      // Calentar es opcional.
    }

    const sonioxOn = isSonioxEnabled(this.#deps);
    this.#send({
      type: 'ready',
      sttEngine: sonioxOn ? 'soniox' : 'whisper',
      ttsEngine: this.#deps.ttsLabel?.() ?? 'local',
    });
    this.#send({ type: 'state', state: 'listening' });
  }

  #abortActiveTurn(): void {
    if (this.#approvalTimer) {
      clearInterval(this.#approvalTimer);
      this.#approvalTimer = null;
    }
    if (this.#activeCorte) {
      this.#activeCorte.abort();
      this.#activeCorte = null;
    }
    if (this.#activeLiberar) {
      const liberar = this.#activeLiberar;
      this.#activeLiberar = null;
      try {
        liberar();
      } catch {
        // Ignorar errores al liberar turno.
      }
    }
  }

  #closeSoniox(): void {
    if (!this.#sonioxStream) return;
    try {
      this.#sonioxStream.close();
    } catch {
      // Ignorar errores de cierre.
    }
    this.#sonioxStream = null;
  }

  #resetUtterance(): void {
    this.#utteranceActive = false;
    this.#pcmChunks = [];
    this.#pcmBytes = 0;
    this.#sonioxSegments = [];
    this.#sonioxCurrentFinal = '';
    this.#sonioxFailed = false;
    this.#closeSoniox();
  }

  #beginUtterance(rawSampleRate?: unknown): void {
    this.#turnGen++;
    if (puedeInterrumpirLlamada(this.#estado)) {
      this.#transition('interrumpir');
    }
    this.#abortActiveTurn();
    this.#resetUtterance();

    this.#utteranceActive = true;
    this.#sampleRate = clampSampleRate(rawSampleRate);

    if (!isSonioxEnabled(this.#deps)) return;

    const createStream = this.#deps.soniox?.createStream ?? createSonioxPartialStream;
    const gen = this.#turnGen;
    try {
      this.#sonioxStream = createStream({
        onPartial: (p) => {
          if (this.#closed || this.#turnGen !== gen || !this.#utteranceActive) return;
          if (p.finalText) this.#sonioxCurrentFinal = p.finalText;
          const finals = [...this.#sonioxSegments, this.#sonioxCurrentFinal]
            .filter(Boolean)
            .join(' ');
          const text = [finals, p.provisionalText].filter(Boolean).join(' ').trim();
          if (p.ended && this.#sonioxCurrentFinal) {
            this.#sonioxSegments.push(this.#sonioxCurrentFinal);
            this.#sonioxCurrentFinal = '';
          }
          if (text) this.#send({ type: 'partial', text });
        },
        onError: () => {
          if (this.#turnGen !== gen) return;
          this.#sonioxFailed = true;
          this.#closeSoniox();
        },
      });
    } catch {
      this.#sonioxFailed = true;
      this.#sonioxStream = null;
    }
  }

  #handleAudioChunk(chunk: Buffer, sampleRate?: number): void {
    if (chunk.length === 0) return;
    if (!this.#utteranceActive) {
      if (this.#activeCorte !== null) return;
      this.#beginUtterance(sampleRate ?? DEFAULT_SAMPLE_RATE);
    } else if (sampleRate !== undefined && this.#pcmBytes === 0) {
      this.#sampleRate = clampSampleRate(sampleRate);
    }

    const maxBytes = this.#sampleRate * 2 * MAX_UTTERANCE_SECONDS;
    const remaining = maxBytes - this.#pcmBytes;
    if (remaining <= 0) {
      void this.#finishUtterance();
      return;
    }

    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    this.#pcmChunks.push(slice);
    this.#pcmBytes += slice.length;
    if (this.#sonioxStream && !this.#sonioxFailed) {
      this.#sonioxStream.sendAudio(slice);
    }

    if (this.#pcmBytes >= maxBytes) {
      void this.#finishUtterance();
    }
  }

  #handleInterrupt(): void {
    this.#turnGen++;
    if (puedeInterrumpirLlamada(this.#estado)) {
      this.#transition('interrumpir');
    }
    this.#abortActiveTurn();
    this.#resetUtterance();
    this.#send({ type: 'interrupted' });
    this.#send({ type: 'state', state: 'listening' });
  }

  async #handleTextTurn(texto: string): Promise<void> {
    const clean = texto.trim();
    if (!clean) return;
    this.#turnGen++;
    if (puedeInterrumpirLlamada(this.#estado)) {
      this.#transition('interrumpir');
    }
    this.#abortActiveTurn();
    this.#resetUtterance();
    this.#transition('texto');
    const gen = this.#turnGen;
    this.#send({ type: 'transcript', text: clean });
    this.#send({ type: 'state', state: 'thinking' });
    await this.#runThinkingAndSpeech(clean, 0, Date.now(), gen);
  }

  async #finishUtterance(): Promise<void> {
    if (!this.#utteranceActive) return;

    const gen = this.#turnGen;
    const sampleRate = this.#sampleRate;
    const pcm = Buffer.concat(this.#pcmChunks, this.#pcmBytes);
    const sonioxText = [...this.#sonioxSegments, this.#sonioxCurrentFinal]
      .filter(Boolean)
      .join(' ')
      .trim();
    const sonioxFailed = this.#sonioxFailed;
    this.#resetUtterance();

    if (pcm.length < MIN_UTTERANCE_BYTES && !sonioxText) {
      this.#send({ type: 'state', state: 'listening' });
      return;
    }

    this.#transition('fin-de-habla');
    const turnStarted = Date.now();
    this.#send({ type: 'state', state: 'transcribing' });

    const sttResult = await this.#transcribeUtterance(
      pcm,
      sampleRate,
      sonioxText,
      sonioxFailed,
      gen,
    );
    if (this.#closed || this.#turnGen !== gen || sttResult === null) return;

    const { oido, sttMs } = sttResult;
    this.#send({ type: 'transcript', text: oido });
    this.#send({ type: 'state', state: 'thinking' });

    await this.#runThinkingAndSpeech(oido, sttMs, turnStarted, gen);
  }

  async #transcribeUtterance(
    pcm: Buffer,
    sampleRate: number,
    sonioxText: string,
    sonioxFailed: boolean,
    gen: number,
  ): Promise<{ oido: string; sttMs: number } | null> {
    const t0 = Date.now();
    let oido = !sonioxFailed && sonioxText ? sonioxText : '';

    if (!oido) {
      try {
        const wav = buildPcm16Wav(pcm, sampleRate);
        oido = (await this.#deps.transcribe(wav, 'audio/wav')).trim();
      } catch (err) {
        if (this.#closed || this.#turnGen !== gen) return null;
        this.#transition('sin-respuesta');
        const msg = errorMessage(err) || PERDONA_OIR;
        this.#send({ type: 'error', message: msg, retryable: true });
        this.#send({ type: 'state', state: 'listening' });
        return null;
      }
    }

    if (this.#closed || this.#turnGen !== gen) return null;
    if (!oido) {
      this.#transition('sin-respuesta');
      this.#send({ type: 'error', message: PERDONA_OIR, retryable: true });
      this.#send({ type: 'state', state: 'listening' });
      return null;
    }

    return { oido, sttMs: Date.now() - t0 };
  }

  async #runThinkingAndSpeech(
    oido: string,
    sttMs: number,
    turnStarted: number,
    gen: number,
  ): Promise<void> {
    const corte = new AbortController();
    this.#activeCorte = corte;
    const reg = this.#deps.registrarTurno?.(corte);
    this.#activeLiberar = typeof reg === 'function' ? reg : null;

    const rapida = respuestaRapida(oido);
    const cortador = new CortadorFrases();
    const dichas: string[] = [];
    let streamedText = '';
    let seq = 0;
    let hablado = 0;
    let speakingEmitted = false;
    let ttsMs = 0;
    let firstAudioMs: number | null = null;
    let ttsQueue: Promise<void> = Promise.resolve();

    const isStale = (): boolean => this.#closed || this.#turnGen !== gen || corte.signal.aborted;

    const enqueueSpeak = (frase: string, tipo: 'respuesta' | 'aviso' = 'respuesta'): void => {
      const clean = frase.trim();
      if (!clean || isStale() || hablado >= MAX_HABLADO) return;
      let toSpeak = clean;
      hablado += toSpeak.length;
      if (hablado >= MAX_HABLADO) toSpeak = `${toSpeak} ${RESTO_ESCRITO}`;
      if (tipo === 'respuesta') dichas.push(clean);

      const currentSeq = seq++;
      ttsQueue = ttsQueue.then(async () => {
        if (isStale()) return;
        const audio = await this.#synthesizePhrase(toSpeak, (ms) => {
          ttsMs += ms;
        });
        if (isStale()) return;
        if (!speakingEmitted) {
          speakingEmitted = true;
          this.#transition('empezar-a-hablar');
          this.#send({ type: 'state', state: 'speaking' });
        }
        if (audio && audio.data.length > 0) {
          if (firstAudioMs === null) firstAudioMs = Date.now() - turnStarted;
          this.#send({
            type: 'audio',
            seq: currentSeq,
            text: toSpeak,
            mime: audio.mimeType,
            data: audio.data.toString('base64'),
          });
        } else {
          this.#send({ type: 'audio', seq: currentSeq, text: toSpeak });
        }
      });
    };

    if (this.#deps.approvals && rapida === null) {
      this.#startApprovalPoll(gen, corte.signal);
    }

    const tChat0 = Date.now();
    try {
      let fullText: string;
      try {
        if (rapida !== null) {
          fullText = rapida;
          this.#send({ type: 'delta', text: rapida });
        } else {
          const result = await this.#deps.chat(oido, {
            voz: true,
            signal: corte.signal,
            onDelta: (delta) => {
              if (isStale() || !delta) return;
              streamedText += delta;
              this.#send({ type: 'delta', text: delta });
              for (const frase of cortador.push(delta)) enqueueSpeak(frase);
            },
            onOcupado: () => {
              if (!isStale()) enqueueSpeak(OCUPADA, 'aviso');
            },
          });
          if (isStale()) return;
          const candidate = extractChatText(result, streamedText);
          fullText = candidate.trim() ? candidate : PERDONA_PENSAR;
        }
      } catch {
        if (isStale()) return;
        corte.abort();
        this.#transition(this.#estado === 'hablando' ? 'interrumpir' : 'sin-respuesta');
        this.#send({ type: 'error', message: PERDONA_PENSAR, retryable: true });
        this.#send({ type: 'state', state: 'listening' });
        return;
      }

      const chatMs = Date.now() - tChat0;
      const falta = restoPorDecir(fullText, dichas);
      for (const frase of trocear(falta)) enqueueSpeak(frase);

      await ttsQueue;
      if (isStale()) return;

      this.#transition(this.#estado === 'hablando' ? 'fin-respuesta' : 'sin-respuesta');
      this.#send({
        type: 'turn_done',
        text: fullText,
        timings: {
          sttMs,
          chatMs,
          ttsMs,
          firstAudioMs,
          totalMs: Date.now() - turnStarted,
          rapida: rapida !== null,
        },
      });
      this.#send({ type: 'state', state: 'listening' });
    } finally {
      if (this.#activeCorte === corte) {
        this.#releaseTurn();
      }
    }
  }

  #releaseTurn(): void {
    if (this.#approvalTimer) {
      clearInterval(this.#approvalTimer);
      this.#approvalTimer = null;
    }
    this.#activeCorte = null;
    if (this.#activeLiberar) {
      const liberar = this.#activeLiberar;
      this.#activeLiberar = null;
      try {
        liberar();
      } catch {
        // Ignorar errores al liberar turno.
      }
    }
  }

  async #synthesizePhrase(
    text: string,
    addMs: (ms: number) => void,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    if (!this.#deps.speak) return null;
    const t0 = Date.now();
    try {
      return await this.#deps.speak(text);
    } catch {
      return null;
    } finally {
      addMs(Date.now() - t0);
    }
  }

  #startApprovalPoll(gen: number, signal: AbortSignal): void {
    if (this.#approvalTimer) clearInterval(this.#approvalTimer);
    let polling = false;
    this.#approvalTimer = setInterval(() => {
      if (polling || this.#closed || this.#turnGen !== gen || signal.aborted) return;
      polling = true;
      void this.#pollApprovals(gen, signal).finally(() => {
        polling = false;
      });
    }, APPROVAL_POLL_MS);
    this.#approvalTimer.unref?.();
  }

  async #pollApprovals(gen: number, signal: AbortSignal): Promise<void> {
    if (!this.#deps.approvals) return;
    try {
      const list = await this.#deps.approvals();
      if (this.#closed || this.#turnGen !== gen || signal.aborted || !Array.isArray(list)) return;
      for (const item of list) {
        if (!item || typeof item.id !== 'string' || this.#seenApprovals.has(item.id)) continue;
        this.#seenApprovals.add(item.id);
        this.#send({ type: 'approval', id: item.id, summary: approvalSummary(item) });
      }
    } catch {
      // Fallo puntual al consultar aprobaciones: se reintenta en el siguiente tick.
    }
  }

  async #handleApprovalReply(msg: Record<string, unknown>): Promise<void> {
    const id = typeof msg.id === 'string' ? msg.id : '';
    const decision = msg.decision;
    if (!id || !isApprovalDecision(decision) || !this.#deps.approve) {
      this.#send({ type: 'approval_resolved', id, ok: false });
      return;
    }

    let ok = false;
    try {
      const res = await this.#deps.approve(id, decision);
      ok = res !== false;
    } catch {
      ok = false;
    }
    if (!this.#closed) {
      this.#send({ type: 'approval_resolved', id, ok });
    }
  }
}

export function attachVozLiveWs(
  server: Server,
  deps: VozLiveDeps,
  opts?: VozLiveAttachOptions,
): AttachedVozLiveWs {
  const handleOtherRoutes = opts?.handleOtherRoutes !== false;
  const attachUpgradeListener = opts?.attachUpgradeListener !== false;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
    handleProtocols: (protocols) =>
      protocols.has(SUBPROTOCOLO_VOZ_LIVE) ? SUBPROTOCOLO_VOZ_LIVE : false,
  });
  const sessions = new Set<VozLiveSession>();
  let closing = false;

  wss.on('connection', (ws) => {
    const session = new VozLiveSession(ws, deps);
    sessions.add(session);
    ws.on('close', () => sessions.delete(session));
  });

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): boolean => {
    if (closing) {
      if (handleOtherRoutes || isVozLiveUpgradePath(req)) {
        socket.destroy();
        return true;
      }
      return false;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      rejectUpgrade(socket, 'HTTP/1.1 400 Bad Request');
      return true;
    }

    if (url.pathname !== VOZ_LIVE_WS_PATH) {
      if (handleOtherRoutes) {
        rejectUpgrade(socket, 'HTTP/1.1 404 Not Found');
      }
      return false;
    }

    if (!hostAllowed(req.headers.host, deps.allowedHosts)) {
      rejectUpgrade(socket, 'HTTP/1.1 403 Forbidden');
      return true;
    }

    if (url.searchParams.has('token') || url.searchParams.has('initData')) {
      rejectUpgrade(socket, 'HTTP/1.1 401 Unauthorized');
      return true;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
    return true;
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    handleUpgrade(req, socket, head);
  };

  if (attachUpgradeListener) {
    server.on('upgrade', onUpgrade);
  }

  return {
    handleUpgrade,
    async close(): Promise<void> {
      if (closing) return;
      closing = true;
      if (attachUpgradeListener) {
        server.off('upgrade', onUpgrade);
      }
      for (const session of sessions) session.dispose();
      sessions.clear();
      for (const client of wss.clients) {
        try {
          client.close(1000, 'server closing');
        } catch {
          client.terminate();
        }
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
