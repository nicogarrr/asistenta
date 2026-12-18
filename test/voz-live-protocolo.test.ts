import { describe, expect, it } from 'vitest';
import {
  type AudioClienteVozLive,
  analizarMensajeCliente,
  analizarMensajeServidor,
  bytesDeBase64,
  crearEstadoSesionVozLive,
  type EstadoLlamadaVozLive,
  type EventoLlamadaVozLive,
  esEstadoTerminalLlamada,
  eventosValidosLlamada,
  LIMITES_VOZ_LIVE,
  mensajeErrorVozLive,
  presupuestoRestanteVozLive,
  puedeInterrumpirLlamada,
  redactarParaLog,
  registrarActividadEnSesion,
  registrarAudioEnSesion,
  serializarMensajeCliente,
  serializarMensajeServidor,
  serializarParaLog,
  sesionVivaVozLive,
  transicionarLlamada,
  VERSION_PROTOCOLO_VOZ_LIVE,
  validarMarcoBinario,
} from '../src/webui/voz-live-protocolo.js';

const AHORA = 1_800_000_000_000;
const TOKEN = 'sesion-corta-de-un-solo-uso-123456';
// 100 ms de PCM16 mono a 16 kHz = 3200 bytes.
const PCM_100MS = Buffer.alloc(3200, 1).toString('base64');

function hola(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    tipo: 'hola',
    tokenSesion: TOKEN,
    cliente: { plataforma: 'pwa', nombre: 'iPhone de Nico' },
    capacidades: { audioBinario: true, codecs: ['pcm16', 'opus'], sampleRates: [16000, 48000] },
    ts: AHORA,
    ...extra,
  };
}

function audio(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    tipo: 'audio',
    llamadaId: 'llamada-1',
    seq: 1,
    ts: AHORA,
    sampleRate: 16000,
    codec: 'pcm16',
    canales: 1,
    duracionMs: 100,
    datosBase64: PCM_100MS,
    ...extra,
  };
}

function codigoDe(r: { ok: boolean; error?: { codigo: string } }): string {
  return r.ok ? 'ok' : (r.error?.codigo ?? 'sin-codigo');
}

describe('voz-live-protocolo: análisis de mensajes del cliente', () => {
  it('acepta un hola completo en objeto y en JSON', () => {
    const enObjeto = analizarMensajeCliente(hola(), { ahoraMs: AHORA });
    expect(enObjeto.ok).toBe(true);
    if (enObjeto.ok && enObjeto.valor.tipo === 'hola')
      expect(enObjeto.valor.cliente.plataforma).toBe('pwa');
    expect(analizarMensajeCliente(JSON.stringify(hola()), { ahoraMs: AHORA }).ok).toBe(true);
    expect(VERSION_PROTOCOLO_VOZ_LIVE).toBe(1);
  });

  it('acepta todas las plataformas del contrato', () => {
    for (const plataforma of ['pc', 'pwa', 'capacitor', 'telegram-miniapp', 'otro'])
      expect(analizarMensajeCliente(hola({ cliente: { plataforma } }), { ahoraMs: AHORA }).ok).toBe(
        true,
      );
    expect(
      analizarMensajeCliente(hola({ cliente: { plataforma: 'reloj' } }), { ahoraMs: AHORA }).ok,
    ).toBe(false);
  });

  it('rechaza sin lanzar: basura, no-objetos y JSON roto', () => {
    for (const basura of [null, undefined, 42, 'hola', [], '{roto', '{"v":1}'])
      expect(() => analizarMensajeCliente(basura, { ahoraMs: AHORA })).not.toThrow();
    expect(analizarMensajeCliente(null).ok).toBe(false);
    expect(analizarMensajeCliente('{roto').ok).toBe(false);
    expect(analizarMensajeCliente([hola()]).ok).toBe(false);
  });

  it('un getter hostil no tumba el análisis', () => {
    const hostil = {
      v: 1,
      get tipo(): string {
        throw new Error('boom');
      },
    };
    expect(analizarMensajeCliente(hostil).ok).toBe(false);
  });

  it('versión distinta o ausente: version-no-soportada', () => {
    expect(codigoDe(analizarMensajeCliente(hola({ v: 2 })))).toBe('version-no-soportada');
    const sinV = hola();
    delete sinV.v;
    expect(codigoDe(analizarMensajeCliente(sinV))).toBe('version-no-soportada');
  });

  it('tipo desconocido y campos de más se rechazan (fail-closed)', () => {
    expect(analizarMensajeCliente({ v: 1, tipo: 'gritar' }).ok).toBe(false);
    expect(analizarMensajeCliente(hola({ tokenPanel: 'x'.repeat(40) })).ok).toBe(false);
    expect(analizarMensajeCliente(hola({ cliente: { plataforma: 'pc', admin: true } })).ok).toBe(
      false,
    );
    expect(analizarMensajeCliente(audio({ volumen: 11 }), { ahoraMs: AHORA }).ok).toBe(false);
  });

  it('token de sesión: corto, con espacios o enorme no vale, y no se ecoa', () => {
    for (const tokenSesion of ['corto', 'con espacios dentro del token ok', 'x'.repeat(513), 123])
      expect(codigoDe(analizarMensajeCliente(hola({ tokenSesion })))).toBe('no-autenticado');
    const r = analizarMensajeCliente(hola({ tokenSesion: 'corto' }));
    if (!r.ok) expect(r.error.mensaje).not.toContain('corto');
  });

  it('capacidades: códecs y frecuencias fuera de lista o repetidos no valen', () => {
    expect(codigoDe(analizarMensajeCliente(hola({ capacidades: { codecs: ['flac'] } })))).toBe(
      'codec-no-soportado',
    );
    expect(codigoDe(analizarMensajeCliente(hola({ capacidades: { sampleRates: [11025] } })))).toBe(
      'sample-rate-no-soportado',
    );
    expect(analizarMensajeCliente(hola({ capacidades: { codecs: ['opus', 'opus'] } })).ok).toBe(
      false,
    );
    expect(analizarMensajeCliente(hola({ capacidades: { audioBinario: 'sí' } })).ok).toBe(false);
  });

  it('inicio, fin, texto, silencio, reproducción e interrupción válidos', () => {
    const mensajes: Record<string, unknown>[] = [
      {
        v: 1,
        tipo: 'iniciar-llamada',
        llamadaId: 'l1',
        ts: AHORA,
        modo: 'manos-libres',
        idioma: 'es-ES',
      },
      { v: 1, tipo: 'terminar-llamada', llamadaId: 'l1', ts: AHORA, motivo: 'usuario' },
      { v: 1, tipo: 'fin-de-habla', llamadaId: 'l1', ts: AHORA, ultimaSeq: 9 },
      {
        v: 1,
        tipo: 'interrumpir',
        llamadaId: 'l1',
        ts: AHORA,
        motivo: 'barge-in',
        ultimaSeqOida: 3,
      },
      { v: 1, tipo: 'texto', llamadaId: 'l1', ts: AHORA, texto: 'Espera, mejor mañana' },
      { v: 1, tipo: 'silenciar', llamadaId: 'l1', ts: AHORA, silenciado: true },
      {
        v: 1,
        tipo: 'reproduccion',
        llamadaId: 'l1',
        turnoId: 't1',
        ts: AHORA,
        estado: 'terminada',
      },
      { v: 1, tipo: 'ping', ts: AHORA, nonce: 'n1' },
      { v: 1, tipo: 'pong', ts: AHORA },
    ];
    for (const m of mensajes)
      expect(analizarMensajeCliente(m, { ahoraMs: AHORA }).ok, JSON.stringify(m)).toBe(true);
  });

  it('comandos mal formados se rechazan', () => {
    const malos: Record<string, unknown>[] = [
      { v: 1, tipo: 'iniciar-llamada', llamadaId: 'con espacios', ts: AHORA },
      { v: 1, tipo: 'iniciar-llamada', llamadaId: 'l1', ts: AHORA, idioma: 'español' },
      { v: 1, tipo: 'interrumpir', llamadaId: 'l1', ts: AHORA, motivo: 'grito' },
      { v: 1, tipo: 'texto', llamadaId: 'l1', ts: AHORA, texto: '   ' },
      { v: 1, tipo: 'texto', llamadaId: 'l1', ts: AHORA, texto: 'x'.repeat(4001) },
      { v: 1, tipo: 'texto', llamadaId: 'l1', ts: AHORA, texto: 'con\u0007control' },
      { v: 1, tipo: 'silenciar', llamadaId: 'l1', ts: AHORA, silenciado: 'sí' },
      { v: 1, tipo: 'ping', ts: AHORA + 0.5 },
      { v: 1, tipo: 'ping', ts: -1 },
    ];
    for (const m of malos)
      expect(analizarMensajeCliente(m, { ahoraMs: AHORA }).ok, JSON.stringify(m)).toBe(false);
  });

  it('caducidad: comando viejo y marca del futuro se rechazan; sin reloj no se juzga', () => {
    const viejo = {
      v: 1,
      tipo: 'interrumpir',
      llamadaId: 'l1',
      motivo: 'boton',
      ts: AHORA - 60_000,
    };
    expect(codigoDe(analizarMensajeCliente(viejo, { ahoraMs: AHORA }))).toBe('mensaje-caducado');
    expect(analizarMensajeCliente(viejo).ok).toBe(true);
    const futuro = { ...viejo, ts: AHORA + LIMITES_VOZ_LIVE.maxFuturoMs + 1 };
    expect(analizarMensajeCliente(futuro, { ahoraMs: AHORA }).ok).toBe(false);
    const justo = { ...viejo, ts: AHORA - LIMITES_VOZ_LIVE.caducidadComandoMs };
    expect(analizarMensajeCliente(justo, { ahoraMs: AHORA }).ok).toBe(true);
  });

  it('mensaje JSON gigante se rechaza antes de parsear', () => {
    const gigante = JSON.stringify({ v: 1, tipo: 'texto', texto: 'x'.repeat(300_000) });
    expect(codigoDe(analizarMensajeCliente(gigante))).toBe('chunk-demasiado-grande');
  });
});

describe('voz-live-protocolo: chunks de audio', () => {
  it('acepta PCM en base64 y declarado binario', () => {
    expect(analizarMensajeCliente(audio(), { ahoraMs: AHORA }).ok).toBe(true);
    const binario = audio({ binario: true });
    delete binario.datosBase64;
    expect(analizarMensajeCliente(binario, { ahoraMs: AHORA }).ok).toBe(true);
  });

  it('base64 y binario a la vez, o ninguno: fuera', () => {
    expect(analizarMensajeCliente(audio({ binario: true }), { ahoraMs: AHORA }).ok).toBe(false);
    const ninguno = audio();
    delete ninguno.datosBase64;
    expect(analizarMensajeCliente(ninguno, { ahoraMs: AHORA }).ok).toBe(false);
    const falso = audio({ binario: false });
    delete falso.datosBase64;
    expect(analizarMensajeCliente(falso, { ahoraMs: AHORA }).ok).toBe(false);
  });

  it('base64 roto, vacío o con saltos de línea no vale', () => {
    for (const datosBase64 of ['', 'abc', 'ab=c', 'AAAA\nAAAA', '####'])
      expect(analizarMensajeCliente(audio({ datosBase64 }), { ahoraMs: AHORA }).ok).toBe(false);
  });

  it('chunk por encima del tamaño máximo: chunk-demasiado-grande', () => {
    const grande = Buffer.alloc(LIMITES_VOZ_LIVE.maxAudioChunkBytes + 3).toString('base64');
    const r = analizarMensajeCliente(audio({ datosBase64: grande, codec: 'opus' }), {
      ahoraMs: AHORA,
    });
    expect(codigoDe(r)).toBe('chunk-demasiado-grande');
  });

  it('sampleRate y códec fuera de lista tienen su código', () => {
    expect(codigoDe(analizarMensajeCliente(audio({ sampleRate: 11025 }), { ahoraMs: AHORA }))).toBe(
      'sample-rate-no-soportado',
    );
    expect(codigoDe(analizarMensajeCliente(audio({ codec: 'flac' }), { ahoraMs: AHORA }))).toBe(
      'codec-no-soportado',
    );
    for (const sampleRate of [8000, 16000, 22050, 24000, 44100, 48000])
      expect(
        analizarMensajeCliente(audio({ sampleRate, codec: 'opus' }), { ahoraMs: AHORA }).ok,
      ).toBe(true);
  });

  it('mono sí o sí, duración en rango y seq entera no negativa', () => {
    expect(analizarMensajeCliente(audio({ canales: 2 }), { ahoraMs: AHORA }).ok).toBe(false);
    expect(analizarMensajeCliente(audio({ duracionMs: 5 }), { ahoraMs: AHORA }).ok).toBe(false);
    expect(analizarMensajeCliente(audio({ duracionMs: 1001 }), { ahoraMs: AHORA }).ok).toBe(false);
    expect(analizarMensajeCliente(audio({ seq: -1 }), { ahoraMs: AHORA }).ok).toBe(false);
    expect(analizarMensajeCliente(audio({ seq: 1.5 }), { ahoraMs: AHORA }).ok).toBe(false);
  });

  it('en PCM la duración declarada debe cuadrar con los bytes', () => {
    // 3200 bytes a 16 kHz son 100 ms, no 900.
    expect(analizarMensajeCliente(audio({ duracionMs: 900 }), { ahoraMs: AHORA }).ok).toBe(false);
    // En opus no se puede contrastar y se acepta la declarada.
    expect(
      analizarMensajeCliente(audio({ duracionMs: 900, codec: 'opus' }), { ahoraMs: AHORA }).ok,
    ).toBe(true);
  });

  it('chunk viejo caduca antes que un comando', () => {
    const tarde = audio({ ts: AHORA - LIMITES_VOZ_LIVE.caducidadChunkMs - 1 });
    expect(codigoDe(analizarMensajeCliente(tarde, { ahoraMs: AHORA }))).toBe('mensaje-caducado');
  });

  it('bytesDeBase64 y validarMarcoBinario', () => {
    expect(bytesDeBase64('')).toBe(0);
    expect(bytesDeBase64('QQ==')).toBe(1);
    expect(bytesDeBase64('QUI=')).toBe(2);
    expect(bytesDeBase64('QUJD')).toBe(3);
    expect(validarMarcoBinario(3200).ok).toBe(true);
    expect(validarMarcoBinario(0).ok).toBe(false);
    expect(codigoDe(validarMarcoBinario(LIMITES_VOZ_LIVE.maxAudioChunkBytes + 1))).toBe(
      'chunk-demasiado-grande',
    );
  });
});

describe('voz-live-protocolo: mensajes del servidor', () => {
  const mensajes: Record<string, unknown>[] = [
    {
      v: 1,
      tipo: 'bienvenida',
      sesionId: 's1',
      ts: AHORA,
      caducaEn: AHORA + 600_000,
      estado: 'escuchando',
      limites: {
        maxAudioChunkBytes: 65536,
        maxDuracionSesionMs: 1_800_000,
        maxBytesAudioSesion: 33_554_432,
        pingCadaMs: 15_000,
      },
    },
    { v: 1, tipo: 'estado', llamadaId: 'l1', ts: AHORA, estado: 'pensando', turnoId: 't1' },
    { v: 1, tipo: 'parcial', llamadaId: 'l1', turnoId: 't1', seq: 1, ts: AHORA, texto: 'pon la' },
    {
      v: 1,
      tipo: 'final',
      llamadaId: 'l1',
      turnoId: 't1',
      seq: 2,
      ts: AHORA,
      texto: 'pon la alarma',
      confianza: 0.9,
    },
    {
      v: 1,
      tipo: 'respuesta-texto',
      llamadaId: 'l1',
      turnoId: 't1',
      seq: 1,
      ts: AHORA,
      delta: 'Vale, ',
      fin: false,
    },
    {
      v: 1,
      tipo: 'respuesta-texto',
      llamadaId: 'l1',
      turnoId: 't1',
      seq: 2,
      ts: AHORA,
      delta: '',
      fin: true,
    },
    {
      v: 1,
      tipo: 'audio-tts',
      llamadaId: 'l1',
      turnoId: 't1',
      seq: 1,
      ts: AHORA,
      sampleRate: 24000,
      codec: 'mp3',
      canales: 1,
      duracionMs: 400,
      datosBase64: Buffer.alloc(3000, 2).toString('base64'),
      texto: 'Vale.',
    },
    { v: 1, tipo: 'interrumpido', llamadaId: 'l1', ts: AHORA, turnoId: 't1', motivo: 'barge-in' },
    { v: 1, tipo: 'fin-respuesta', llamadaId: 'l1', turnoId: 't1', ts: AHORA },
    { v: 1, tipo: 'llamada-terminada', llamadaId: 'l1', ts: AHORA, motivo: 'sin-actividad' },
    {
      v: 1,
      tipo: 'aviso',
      ts: AHORA,
      codigo: 'sesion-caduca-pronto',
      mensaje: 'Queda un minuto.',
      restanteMs: 60_000,
    },
    {
      v: 1,
      tipo: 'error',
      ts: AHORA,
      codigo: 'ocupado',
      mensaje: 'Estoy con otra llamada.',
      fatal: true,
    },
    { v: 1, tipo: 'ping', ts: AHORA },
  ];

  it('acepta el repertorio completo servidor→cliente', () => {
    for (const m of mensajes)
      expect(analizarMensajeServidor(m, { ahoraMs: AHORA }).ok, JSON.stringify(m)).toBe(true);
  });

  it('un mensaje de cliente no cuela como de servidor ni al revés', () => {
    expect(analizarMensajeServidor(hola(), { ahoraMs: AHORA }).ok).toBe(false);
    expect(analizarMensajeCliente(mensajes[1], { ahoraMs: AHORA }).ok).toBe(false);
  });

  it('bienvenida con límites mayores que el protocolo se rechaza', () => {
    const b = structuredClone(mensajes[0]) as { limites: { maxAudioChunkBytes: number } };
    b.limites.maxAudioChunkBytes = LIMITES_VOZ_LIVE.maxAudioChunkBytes + 1;
    expect(analizarMensajeServidor(b, { ahoraMs: AHORA }).ok).toBe(false);
  });

  it('parcial con confianza, final vacío, delta vacío sin fin y confianza absurda: fuera', () => {
    const base = { v: 1, llamadaId: 'l1', turnoId: 't1', seq: 1, ts: AHORA };
    expect(
      analizarMensajeServidor({ ...base, tipo: 'parcial', texto: 'x', confianza: 0.5 }).ok,
    ).toBe(false);
    expect(analizarMensajeServidor({ ...base, tipo: 'final', texto: ' ' }).ok).toBe(false);
    expect(analizarMensajeServidor({ ...base, tipo: 'final', texto: 'x', confianza: 1.5 }).ok).toBe(
      false,
    );
    expect(
      analizarMensajeServidor({ ...base, tipo: 'respuesta-texto', delta: '', fin: false }).ok,
    ).toBe(false);
    expect(
      analizarMensajeServidor({
        ...base,
        tipo: 'error',
        codigo: 'exploto',
        mensaje: 'x',
        fatal: false,
      }).ok,
    ).toBe(false);
  });

  it('mensajeErrorVozLive produce un error que el cliente acepta', () => {
    const e = mensajeErrorVozLive({ codigo: 'seq-no-monotona', mensaje: 'Seq repetida.' }, AHORA, {
      llamadaId: 'l1',
    });
    expect(e.fatal).toBe(false);
    expect(analizarMensajeServidor(e, { ahoraMs: AHORA }).ok).toBe(true);
  });
});

describe('voz-live-protocolo: máquina de estados', () => {
  function camino(eventos: EventoLlamadaVozLive[]): EstadoLlamadaVozLive {
    let estado: EstadoLlamadaVozLive = 'idle';
    for (const evento of eventos) {
      const r = transicionarLlamada(estado, evento);
      if (!r.ok) throw new Error(`${estado} --${evento}--> ?`);
      estado = r.valor;
    }
    return estado;
  }

  it('camino feliz: conectar, escuchar, pensar, hablar, escuchar', () => {
    expect(
      camino(['conectar', 'autenticada', 'fin-de-habla', 'empezar-a-hablar', 'fin-respuesta']),
    ).toBe('escuchando');
    expect(camino(['conectar', 'autenticada', 'texto', 'sin-respuesta'])).toBe('escuchando');
  });

  it('barge-in desde hablando y desde pensando vuelve a escuchando', () => {
    expect(
      camino(['conectar', 'autenticada', 'fin-de-habla', 'empezar-a-hablar', 'interrumpir']),
    ).toBe('escuchando');
    expect(camino(['conectar', 'autenticada', 'fin-de-habla', 'interrumpir'])).toBe('escuchando');
    expect(puedeInterrumpirLlamada('hablando')).toBe(true);
    expect(puedeInterrumpirLlamada('pensando')).toBe(true);
    expect(puedeInterrumpirLlamada('escuchando')).toBe(false);
  });

  it('transiciones inválidas se rechazan con estado-invalido', () => {
    const invalidas: [EstadoLlamadaVozLive, EventoLlamadaVozLive][] = [
      ['idle', 'autenticada'],
      ['idle', 'fin-de-habla'],
      ['conectando', 'empezar-a-hablar'],
      ['escuchando', 'interrumpir'],
      ['escuchando', 'fin-respuesta'],
      ['escuchando', 'conectar'],
      ['pensando', 'fin-de-habla'],
      ['hablando', 'texto'],
      ['terminada', 'conectar'],
      ['error', 'terminar'],
    ];
    for (const [estado, evento] of invalidas)
      expect(codigoDe(transicionarLlamada(estado, evento)), `${estado}/${evento}`).toBe(
        'estado-invalido',
      );
  });

  it('terminar, desconectar y fallo valen desde cualquier estado vivo; reiniciar desde terminal', () => {
    for (const estado of ['conectando', 'escuchando', 'pensando', 'hablando'] as const) {
      expect(transicionarLlamada(estado, 'terminar')).toEqual({ ok: true, valor: 'terminada' });
      expect(transicionarLlamada(estado, 'desconectar')).toEqual({ ok: true, valor: 'terminada' });
      expect(transicionarLlamada(estado, 'fallo')).toEqual({ ok: true, valor: 'error' });
    }
    expect(esEstadoTerminalLlamada('terminada')).toBe(true);
    expect(esEstadoTerminalLlamada('error')).toBe(true);
    expect(esEstadoTerminalLlamada('hablando')).toBe(false);
    expect(transicionarLlamada('terminada', 'reiniciar')).toEqual({ ok: true, valor: 'idle' });
    expect(eventosValidosLlamada('idle')).toEqual(['conectar']);
  });
});

describe('voz-live-protocolo: sesión, seq y presupuesto', () => {
  function chunk(seq: number, extra: Partial<AudioClienteVozLive> = {}): AudioClienteVozLive {
    return {
      v: 1,
      tipo: 'audio',
      llamadaId: 'llamada-1',
      seq,
      ts: AHORA,
      sampleRate: 16000,
      codec: 'pcm16',
      canales: 1,
      duracionMs: 100,
      datosBase64: PCM_100MS,
      ...extra,
    };
  }

  it('seq creciente con huecos sí; repetida, hacia atrás o salto absurdo no', () => {
    let sesion = crearEstadoSesionVozLive('llamada-1', AHORA);
    const r1 = registrarAudioEnSesion(sesion, chunk(10), AHORA);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    sesion = r1.valor;
    expect(registrarAudioEnSesion(sesion, chunk(25), AHORA).ok).toBe(true);
    expect(codigoDe(registrarAudioEnSesion(sesion, chunk(10), AHORA))).toBe('seq-no-monotona');
    expect(codigoDe(registrarAudioEnSesion(sesion, chunk(9), AHORA))).toBe('seq-no-monotona');
    expect(
      codigoDe(registrarAudioEnSesion(sesion, chunk(10 + LIMITES_VOZ_LIVE.maxSaltoSeq + 1), AHORA)),
    ).toBe('seq-no-monotona');
    // La sesión original no se toca: el estado es inmutable.
    expect(sesion.ultimaSeqAudio).toBe(10);
    expect(sesion.bytesAudio).toBe(3200);
  });

  it('chunk de otra llamada no entra', () => {
    const sesion = crearEstadoSesionVozLive('llamada-1', AHORA);
    expect(codigoDe(registrarAudioEnSesion(sesion, chunk(1, { llamadaId: 'otra' }), AHORA))).toBe(
      'llamada-no-encontrada',
    );
  });

  it('binario: exige marco, lo mide y rechaza marco de más en base64', () => {
    const sesion = crearEstadoSesionVozLive('llamada-1', AHORA);
    const binario = chunk(1, { binario: true });
    delete binario.datosBase64;
    expect(registrarAudioEnSesion(sesion, binario, AHORA).ok).toBe(false);
    const conMarco = registrarAudioEnSesion(sesion, binario, AHORA, 1600);
    expect(conMarco.ok).toBe(true);
    if (conMarco.ok) expect(conMarco.valor.bytesAudio).toBe(1600);
    expect(
      codigoDe(
        registrarAudioEnSesion(sesion, binario, AHORA, LIMITES_VOZ_LIVE.maxAudioChunkBytes + 1),
      ),
    ).toBe('chunk-demasiado-grande');
    expect(registrarAudioEnSesion(sesion, chunk(1), AHORA, 1600).ok).toBe(false);
  });

  it('presupuesto de bytes: al agotarse, presupuesto-agotado', () => {
    const sesion = {
      ...crearEstadoSesionVozLive('llamada-1', AHORA),
      bytesAudio: LIMITES_VOZ_LIVE.maxBytesAudioSesion - 100,
    };
    expect(codigoDe(registrarAudioEnSesion(sesion, chunk(1), AHORA))).toBe('presupuesto-agotado');
    const restante = presupuestoRestanteVozLive(sesion, AHORA + 60_000);
    expect(restante.restanteBytesAudio).toBe(100);
    expect(restante.restanteMs).toBe(LIMITES_VOZ_LIVE.maxDuracionSesionMs - 60_000);
  });

  it('duración máxima y silencio máximo matan la sesión', () => {
    const sesion = crearEstadoSesionVozLive('llamada-1', AHORA);
    expect(sesionVivaVozLive(sesion, AHORA + 1000).ok).toBe(true);
    expect(codigoDe(sesionVivaVozLive(sesion, AHORA + LIMITES_VOZ_LIVE.silencioMaximoMs + 1))).toBe(
      'mensaje-caducado',
    );
    const activa = { ...sesion, ultimoMensajeMs: AHORA + LIMITES_VOZ_LIVE.maxDuracionSesionMs };
    expect(
      codigoDe(sesionVivaVozLive(activa, AHORA + LIMITES_VOZ_LIVE.maxDuracionSesionMs + 1)),
    ).toBe('presupuesto-agotado');
    const r = registrarActividadEnSesion(sesion, AHORA + 5000);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.valor.ultimoMensajeMs).toBe(AHORA + 5000);
  });
});

describe('voz-live-protocolo: serialización y redacción', () => {
  it('el registro nunca lleva el token ni el audio', () => {
    const log = serializarParaLog(hola());
    expect(log).not.toContain(TOKEN);
    expect(log).toContain('[redactado]');
    const logAudio = serializarParaLog(audio());
    expect(logAudio).not.toContain(PCM_100MS.slice(0, 40));
    expect(logAudio).toContain('[audio 3200 bytes]');
  });

  it('redacta secretos anidados y recorta textos largos', () => {
    const redactado = redactarParaLog({
      cabeceras: { Authorization: 'Bearer secreto', token: 'abc' },
      texto: 'x'.repeat(500),
      n: 3,
    }) as { cabeceras: Record<string, string>; texto: string; n: number };
    expect(redactado.cabeceras.Authorization).toBe('[redactado]');
    expect(redactado.cabeceras.token).toBe('[redactado]');
    expect(redactado.texto.length).toBeLessThan(130);
    expect(redactado.n).toBe(3);
    expect(serializarParaLog(undefined)).toBe('"[undefined]"');
  });

  it('serializar para el cable valida antes de salir', () => {
    const bueno = serializarMensajeCliente({ v: 1, tipo: 'ping', ts: AHORA });
    expect(bueno.ok).toBe(true);
    if (bueno.ok) expect(JSON.parse(bueno.valor)).toEqual({ v: 1, tipo: 'ping', ts: AHORA });
    const malo = serializarMensajeCliente({
      v: 1,
      tipo: 'texto',
      llamadaId: 'l1',
      ts: AHORA,
      texto: '',
    });
    expect(malo.ok).toBe(false);
    expect(
      serializarMensajeServidor({
        v: 1,
        tipo: 'estado',
        llamadaId: 'l1',
        ts: AHORA,
        estado: 'hablando',
      }).ok,
    ).toBe(true);
  });

  it('ida y vuelta: lo serializado se vuelve a analizar igual', () => {
    const original = analizarMensajeCliente(audio(), { ahoraMs: AHORA });
    expect(original.ok).toBe(true);
    if (!original.ok) return;
    const cable = serializarMensajeCliente(original.valor);
    expect(cable.ok).toBe(true);
    if (!cable.ok) return;
    expect(analizarMensajeCliente(cable.valor, { ahoraMs: AHORA })).toEqual(original);
  });
});
