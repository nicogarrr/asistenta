/**
 * Servidor de voz en vivo (`/api/voz/live`, protocolo v1 de
 * voz-live-protocolo.ts): el WebSocket que faltaba para que Orbit, la PWA o
 * la app hablen con el daemon sin pasar por notas de voz.
 *
 * - Apagado por defecto: el panel solo lo monta con PA_VOZ_LIVE=1 exacto
 *   (o inyección en tests) y emitir sesión exige el token del panel.
 * - El cliente nunca usa el token del panel: `POST /api/voz/live/sesion`
 *   (autenticado) emite un token corto de UN SOLO USO que viaja en el `hola`.
 * - Turno real: audio → transcribe (whisper local) → chat del core con
 *   `voz: true` (misma Gate y memoria) → respuesta-texto en streaming y
 *   audio-tts troceado si hay voz local. Interrumpir aborta el turno.
 * - Fail-closed: todo mensaje se valida con el protocolo; lo que no encaja
 *   se rechaza con error tipado y, si es de autenticación, se cierra.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import {
  analizarMensajeCliente,
  crearEstadoSesionVozLive,
  type EstadoSesionVozLive,
  LIMITES_VOZ_LIVE,
  type MensajeServidorVozLive,
  mensajeErrorVozLive,
  RUTA_VOZ_LIVE,
  registrarActividadEnSesion,
  registrarAudioEnSesion,
  SUBPROTOCOLO_VOZ_LIVE,
  serializarMensajeServidor,
  VERSION_PROTOCOLO_VOZ_LIVE,
} from './voz-live-protocolo.js';

export const FLAG_VOZ_LIVE = 'PA_VOZ_LIVE';
export { RUTA_VOZ_LIVE } from './voz-live-protocolo.js';

const SESION_TTL_MS = 2 * 60_000;
const MAX_SESIONES_PENDIENTES = 16;
const TTS_CHUNK_BYTES = 48 * 1024;

/** Tokens de sesión de un solo uso: en memoria, hasheados, con caducidad. */
export class SesionesVozLive {
  readonly #pendientes = new Map<string, number>();
  readonly #ahora: () => number;

  constructor(ahora: () => number = Date.now) {
    this.#ahora = ahora;
  }

  emitir(): { tokenSesion: string; caducaEn: number } {
    const ahora = this.#ahora();
    for (const [hash, caduca] of this.#pendientes) {
      if (caduca <= ahora) this.#pendientes.delete(hash);
    }
    if (this.#pendientes.size >= MAX_SESIONES_PENDIENTES) {
      const primera = this.#pendientes.keys().next().value;
      if (primera) this.#pendientes.delete(primera);
    }
    const tokenSesion = randomBytes(32).toString('base64url');
    const caducaEn = ahora + SESION_TTL_MS;
    this.#pendientes.set(createHash('sha256').update(tokenSesion).digest('hex'), caducaEn);
    return { tokenSesion, caducaEn };
  }

  /** Canjea el token: vale una vez y solo antes de caducar. */
  canjear(tokenSesion: string): boolean {
    const hash = createHash('sha256').update(tokenSesion).digest('hex');
    for (const [guardado, caduca] of this.#pendientes) {
      const a = Buffer.from(hash);
      const b = Buffer.from(guardado);
      if (a.length === b.length && timingSafeEqual(a, b)) {
        this.#pendientes.delete(guardado);
        return caduca > this.#ahora();
      }
    }
    return false;
  }
}

export interface VozLiveDeps {
  sesiones: SesionesVozLive;
  chat(
    text: string,
    opts: { voz: true; signal?: AbortSignal; onDelta?: (delta: string) => void },
  ): Promise<{ text: string }>;
  transcribe?(audio: Buffer, mime: string): Promise<string>;
  speak?(text: string): Promise<{ data: Buffer; mimeType: string } | null>;
  registrarTurno?(corte: AbortController): () => void;
  ahora?: () => number;
}

function wavPcm16(pcm: Buffer, sampleRate: number): Buffer {
  const cabecera = Buffer.alloc(44);
  cabecera.write('RIFF', 0);
  cabecera.writeUInt32LE(36 + pcm.length, 4);
  cabecera.write('WAVEfmt ', 8);
  cabecera.writeUInt32LE(16, 16);
  cabecera.writeUInt16LE(1, 20); // PCM
  cabecera.writeUInt16LE(1, 22); // mono
  cabecera.writeUInt32LE(sampleRate, 24);
  cabecera.writeUInt32LE(sampleRate * 2, 28);
  cabecera.writeUInt16LE(2, 32);
  cabecera.writeUInt16LE(16, 34);
  cabecera.write('data', 36);
  cabecera.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([cabecera, pcm]);
}

const MIME_CODEC: Record<string, string> = {
  pcm16: 'audio/wav',
  wav: 'audio/wav',
  opus: 'audio/ogg',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
};

function codecDeMime(mime: string): 'wav' | 'mp3' | 'aac' | 'opus' | null {
  if (/wav/.test(mime)) return 'wav';
  if (/mpeg|mp3/.test(mime)) return 'mp3';
  if (/aac|mp4/.test(mime)) return 'aac';
  if (/ogg|opus/.test(mime)) return 'opus';
  return null;
}

/**
 * Monta el upgrade WS en RUTA_VOZ_LIVE sobre el servidor del panel.
 * Devuelve el cierre; las demás rutas de upgrade no se tocan.
 */
export function attachVozLive(server: Server, deps: VozLiveDeps): { close: () => void } {
  const ahora = deps.ahora ?? Date.now;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: LIMITES_VOZ_LIVE.maxMensajeBytes,
    handleProtocols: (protocolos) =>
      protocolos.has(SUBPROTOCOLO_VOZ_LIVE) ? SUBPROTOCOLO_VOZ_LIVE : false,
  });

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      return;
    }
    if (pathname !== RUTA_VOZ_LIVE) return;
    wss.handleUpgrade(req, socket, head, (ws) => atender(ws, deps, ahora));
  };
  server.on('upgrade', onUpgrade);
  return {
    close: () => {
      server.off('upgrade', onUpgrade);
      for (const cliente of wss.clients) cliente.terminate();
      wss.close();
    },
  };
}

function atender(ws: WebSocket, deps: VozLiveDeps, ahora: () => number): void {
  let autenticada = false;
  let sesion: EstadoSesionVozLive | null = null;
  let turno: AbortController | null = null;
  let turnoId = '';
  let captura = 0;
  let corteAudioEnCurso: { turno: AbortController; ultimaSeq: number | undefined } | null = null;
  let seqRespuesta = 0;
  let audio: Buffer[] = [];
  let codecAudio = 'pcm16';
  let sampleRateAudio = 16000;
  let binarioPendiente: Extract<
    import('./voz-live-protocolo.js').MensajeClienteVozLive,
    { tipo: 'audio' }
  > | null = null;

  const enviar = (mensaje: MensajeServidorVozLive) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const serializado = serializarMensajeServidor(mensaje);
    if (serializado.ok) ws.send(serializado.valor);
  };
  const error = (
    codigo: Parameters<typeof mensajeErrorVozLive>[0]['codigo'],
    mensaje: string,
    fatal = false,
  ) => {
    enviar(
      mensajeErrorVozLive({ codigo, mensaje }, ahora(), {
        fatal,
        ...(sesion ? { llamadaId: sesion.llamadaId } : {}),
      }),
    );
    if (fatal) ws.close(4401, 'voz-live');
  };
  const estado = (visible: 'escuchando' | 'pensando' | 'hablando') => {
    if (!sesion) return;
    enviar({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'estado',
      llamadaId: sesion.llamadaId,
      ts: ahora(),
      estado: visible,
      ...(turnoId ? { turnoId } : {}),
    });
  };

  const plazoHola = setTimeout(() => {
    if (!autenticada) error('no-autenticado', 'Falta el saludo de la llamada.', true);
  }, 10_000);
  plazoHola.unref?.();

  async function conTurno(fn: (corte: AbortController) => Promise<void>): Promise<void> {
    if (!sesion) return;
    turno?.abort('corte-voz-live');
    const corte = new AbortController();
    const llamadaId = sesion.llamadaId;
    turno = corte;
    const liberar = deps.registrarTurno?.(corte);
    const parar = () => {
      if (corte.signal.reason === 'corte-voz-live') return;
      if (turno !== corte || sesion?.llamadaId !== llamadaId) return;
      enviar({
        v: VERSION_PROTOCOLO_VOZ_LIVE,
        tipo: 'interrumpido',
        llamadaId,
        ts: ahora(),
        motivo: 'servidor',
      });
    };
    corte.signal.addEventListener('abort', parar, { once: true });
    try {
      if (corte.signal.aborted) parar();
      else await fn(corte);
    } finally {
      corte.signal.removeEventListener('abort', parar);
      liberar?.();
      if (turno === corte) turno = null;
    }
  }

  async function correrTurno(texto: string, corte: AbortController): Promise<void> {
    if (!sesion || corte.signal.aborted) return;
    const llamadaId = sesion.llamadaId;
    turnoId = randomUUID().slice(0, 16);
    const esteTurno = turnoId;
    seqRespuesta = 0;
    estado('pensando');
    let respuesta = '';
    try {
      const r = await deps.chat(texto, {
        voz: true,
        signal: corte.signal,
        onDelta: (delta) => {
          if (corte.signal.aborted || !delta) return;
          respuesta += delta;
          enviar({
            v: VERSION_PROTOCOLO_VOZ_LIVE,
            tipo: 'respuesta-texto',
            llamadaId,
            turnoId: esteTurno,
            seq: seqRespuesta++,
            ts: ahora(),
            delta: delta.slice(0, LIMITES_VOZ_LIVE.maxDeltaChars),
            fin: false,
          });
        },
      });
      if (corte.signal.aborted) return;
      const final = r.text || respuesta;
      if (!respuesta && final) {
        enviar({
          v: VERSION_PROTOCOLO_VOZ_LIVE,
          tipo: 'respuesta-texto',
          llamadaId,
          turnoId: esteTurno,
          seq: seqRespuesta++,
          ts: ahora(),
          delta: final.slice(0, LIMITES_VOZ_LIVE.maxDeltaChars),
          fin: false,
        });
      }
      enviar({
        v: VERSION_PROTOCOLO_VOZ_LIVE,
        tipo: 'respuesta-texto',
        llamadaId,
        turnoId: esteTurno,
        seq: seqRespuesta++,
        ts: ahora(),
        delta: '',
        fin: true,
      });
      const voz = deps.speak && final ? await deps.speak(final).catch(() => null) : null;
      if (corte.signal.aborted) return;
      const codec = voz ? codecDeMime(voz.mimeType) : null;
      if (voz && codec && voz.data.length > 0) {
        estado('hablando');
        // El cliente reensambla los trozos en orden antes de reproducir.
        const trozos = Math.ceil(voz.data.length / TTS_CHUNK_BYTES);
        const duracionTotal = Math.min(120_000, Math.max(300, final.length * 65));
        for (let i = 0; i < trozos; i++) {
          if (corte.signal.aborted) return;
          const trozo = voz.data.subarray(i * TTS_CHUNK_BYTES, (i + 1) * TTS_CHUNK_BYTES);
          enviar({
            v: VERSION_PROTOCOLO_VOZ_LIVE,
            tipo: 'audio-tts',
            llamadaId,
            turnoId: esteTurno,
            seq: i,
            ts: ahora(),
            sampleRate: 24000,
            codec,
            canales: 1,
            duracionMs: Math.max(10, Math.round(duracionTotal / trozos)),
            datosBase64: trozo.toString('base64'),
            ...(i === 0 ? { texto: final.slice(0, 400) } : {}),
          });
        }
      }
      enviar({
        v: VERSION_PROTOCOLO_VOZ_LIVE,
        tipo: 'fin-respuesta',
        llamadaId,
        turnoId: esteTurno,
        ts: ahora(),
      });
      estado('escuchando');
    } catch {
      if (!corte.signal.aborted) {
        error('interno', 'No he podido completar el turno. Prueba otra vez.');
        estado('escuchando');
      }
    }
  }

  ws.on('message', (data: RawData, esBinario: boolean) => {
    void (async () => {
      if (esBinario) {
        // Marco binario del chunk declarado antes con binario:true.
        if (!binarioPendiente || !sesion) {
          error('mensaje-invalido', 'Marco binario sin chunk declarado.');
          return;
        }
        const declarado = binarioPendiente;
        binarioPendiente = null;
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        const registro = registrarAudioEnSesion(sesion, declarado, ahora(), bytes.length);
        if (!registro.ok) {
          error(registro.error.codigo, registro.error.mensaje);
          return;
        }
        sesion = registro.valor;
        audio.push(bytes);
        return;
      }
      const analizado = analizarMensajeCliente(data.toString(), { ahoraMs: ahora() });
      if (!analizado.ok) {
        error(analizado.error.codigo, analizado.error.mensaje, !autenticada);
        return;
      }
      const mensaje = analizado.valor;
      if (!autenticada) {
        if (mensaje.tipo !== 'hola' || !deps.sesiones.canjear(mensaje.tokenSesion)) {
          error('no-autenticado', 'Sesión de voz no válida o caducada.', true);
          return;
        }
        autenticada = true;
        clearTimeout(plazoHola);
        enviar({
          v: VERSION_PROTOCOLO_VOZ_LIVE,
          tipo: 'bienvenida',
          sesionId: randomUUID().slice(0, 16),
          ts: ahora(),
          caducaEn: ahora() + LIMITES_VOZ_LIVE.maxDuracionSesionMs,
          estado: 'escuchando',
          limites: {
            maxAudioChunkBytes: LIMITES_VOZ_LIVE.maxAudioChunkBytes,
            maxDuracionSesionMs: LIMITES_VOZ_LIVE.maxDuracionSesionMs,
            maxBytesAudioSesion: LIMITES_VOZ_LIVE.maxBytesAudioSesion,
            pingCadaMs: LIMITES_VOZ_LIVE.pingCadaMs,
          },
        });
        return;
      }
      switch (mensaje.tipo) {
        case 'hola':
          error('estado-invalido', 'La llamada ya saludó.');
          return;
        case 'ping':
          enviar({
            v: VERSION_PROTOCOLO_VOZ_LIVE,
            tipo: 'pong',
            ts: ahora(),
            ...(mensaje.nonce ? { nonce: mensaje.nonce } : {}),
          });
          return;
        case 'pong':
          return;
        case 'iniciar-llamada':
          captura++;
          turno?.abort('corte-voz-live');
          sesion = crearEstadoSesionVozLive(mensaje.llamadaId, ahora());
          audio = [];
          binarioPendiente = null;
          estado('escuchando');
          return;
        default:
          break;
      }
      if (!sesion || mensaje.llamadaId !== sesion.llamadaId) {
        error('llamada-no-encontrada', 'Primero inicia la llamada.');
        return;
      }
      const actividad = registrarActividadEnSesion(sesion, ahora());
      if (!actividad.ok) {
        error(actividad.error.codigo, actividad.error.mensaje, true);
        return;
      }
      sesion = actividad.valor;
      switch (mensaje.tipo) {
        case 'terminar-llamada': {
          turno?.abort('corte-voz-live');
          enviar({
            v: VERSION_PROTOCOLO_VOZ_LIVE,
            tipo: 'llamada-terminada',
            llamadaId: sesion.llamadaId,
            ts: ahora(),
            motivo: 'usuario',
          });
          sesion = null;
          ws.close(1000, 'fin');
          return;
        }
        case 'interrumpir':
          captura++;
          audio = [];
          binarioPendiente = null;
          turno?.abort('corte-voz-live');
          enviar({
            v: VERSION_PROTOCOLO_VOZ_LIVE,
            tipo: 'interrumpido',
            llamadaId: sesion.llamadaId,
            ts: ahora(),
            ...(turnoId ? { turnoId } : {}),
            motivo: mensaje.motivo,
          });
          estado('escuchando');
          return;
        case 'texto':
          await conTurno((corte) => correrTurno(mensaje.texto, corte));
          return;
        case 'audio': {
          codecAudio = mensaje.codec;
          sampleRateAudio = mensaje.sampleRate;
          if (mensaje.binario) {
            // El presupuesto se liquida al llegar el marco, con su tamaño real.
            binarioPendiente = mensaje;
            return;
          }
          const registro = registrarAudioEnSesion(sesion, mensaje, ahora());
          if (!registro.ok) {
            error(registro.error.codigo, registro.error.mensaje);
            return;
          }
          sesion = registro.valor;
          if (mensaje.datosBase64) audio.push(Buffer.from(mensaje.datosBase64, 'base64'));
          return;
        }
        case 'fin-de-habla': {
          const trozos = audio;
          if (trozos.length === 0) {
            // Si el cliente repite el cierre de la captura que ya está en
            // curso, no invalida su STT ni manda un error al cierre original.
            if (
              corteAudioEnCurso &&
              corteAudioEnCurso.turno === turno &&
              corteAudioEnCurso.ultimaSeq === mensaje.ultimaSeq &&
              turno &&
              !turno.signal.aborted
            ) {
              return;
            }
            error('mensaje-invalido', 'No llegó audio en este turno.');
            return;
          }
          audio = [];
          if (!deps.transcribe) {
            error('interno', 'La transcripción local no está disponible en este PC.');
            return;
          }
          const intento = ++captura;
          const vigente = () =>
            intento === captura &&
            ws.readyState === WebSocket.OPEN &&
            sesion?.llamadaId === mensaje.llamadaId;
          const transcribe = deps.transcribe;
          await conTurno(async (corte) => {
            corteAudioEnCurso = { turno: corte, ultimaSeq: mensaje.ultimaSeq };
            estado('pensando');
            const crudo = Buffer.concat(trozos);
            const fichero = codecAudio === 'pcm16' ? wavPcm16(crudo, sampleRateAudio) : crudo;
            let texto = '';
            try {
              texto = (await transcribe(fichero, MIME_CODEC[codecAudio] ?? 'audio/wav')).trim();
            } catch {
              if (corte.signal.aborted || !vigente()) return;
              error('interno', 'No he podido transcribir el audio.');
              estado('escuchando');
              return;
            }
            if (corte.signal.aborted || !vigente()) return;
            if (!texto) {
              error('mensaje-invalido', 'No se detectó voz.');
              estado('escuchando');
              return;
            }
            enviar({
              v: VERSION_PROTOCOLO_VOZ_LIVE,
              tipo: 'final',
              llamadaId: mensaje.llamadaId,
              turnoId: randomUUID().slice(0, 16),
              seq: 0,
              ts: ahora(),
              texto: texto.slice(0, LIMITES_VOZ_LIVE.maxTextoChars),
            });
            await correrTurno(texto, corte);
          });
          return;
        }
        case 'silenciar':
        case 'reproduccion':
          return;
      }
    })().catch(() => error('interno', 'Error interno de la llamada.'));
  });

  ws.on('close', () => {
    captura++;
    clearTimeout(plazoHola);
    turno?.abort('corte-voz-live');
  });
}
