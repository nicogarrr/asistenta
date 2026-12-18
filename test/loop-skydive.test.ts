/**
 * Loop continuo tipo Skydive: frames que cambian, tick con comandos en
 * streaming, caducidad por frame y Gate en lo irreversible. Sin Windows, sin
 * red y sin micrófono: modelo, ejecutor y reloj inyectados.
 */
import { describe, expect, it } from 'vitest';
import {
  LatestFrame,
  LineStream,
  type LoopCommand,
  LoopEngine,
  type LoopEvent,
  type LoopFrame,
  loopHabilitado,
  necesitaGate,
  parseLoopCommand,
} from '../src/screen/loop.js';
import { aPixel, loopCommand } from '../src/screen/loop-cli.js';
import {
  createSonioxPartialStream,
  type SonioxSocket,
  sonioxLoopHabilitado,
} from '../src/voice/soniox.js';

function frame(at: number, byte = 1): Omit<LoopFrame, 'seq' | 'hash'> {
  return {
    at,
    image: Buffer.alloc(4096, byte),
    mimeType: 'image/jpeg',
    width: 1280,
    height: 720,
    nativeWidth: 1920,
    nativeHeight: 1080,
  };
}

describe('loopHabilitado: apagado por defecto', () => {
  it('solo PA_LOOP=1 exacto y ordenador no apagado', () => {
    expect(loopHabilitado({})).toBe(false);
    expect(loopHabilitado({ PA_LOOP: 'true' })).toBe(false);
    expect(loopHabilitado({ PA_LOOP: '1', PA_COMPUTER_USE: '0' })).toBe(false);
    expect(loopHabilitado({ PA_LOOP: '1' })).toBe(true);
  });
});

describe('LatestFrame: solo frames que cambian, cola de uno', () => {
  it('descarta el frame idéntico y el nuevo pisa al anterior', () => {
    const q = new LatestFrame();
    const a = q.offer(frame(1000, 1));
    expect(a?.seq).toBe(1);
    expect(q.offer(frame(1100, 1))).toBeNull();
    const b = q.offer(frame(1200, 2));
    expect(b?.seq).toBe(2);
    expect(q.latest()?.seq).toBe(2);
  });

  it('vigente exige misma secuencia y edad dentro del tope', () => {
    const q = new LatestFrame();
    q.offer(frame(1000, 1));
    expect(q.vigente(1, 2000, 2500)).toBe(true);
    expect(q.vigente(1, 4000, 2500)).toBe(false);
    q.offer(frame(4100, 2));
    expect(q.vigente(1, 4200, 2500)).toBe(false);
  });
});

describe('gramática de comandos', () => {
  it('parsea las líneas válidas y descarta el resto', () => {
    expect(parseLoopCommand('NOOP')).toEqual({ kind: 'noop' });
    expect(parseLoopCommand('CLICK 500 250 Enviar')).toEqual({
      kind: 'click',
      x: 500,
      y: 250,
      label: 'Enviar',
    });
    expect(parseLoopCommand('SCROLL 500 500 -3')).toEqual({
      kind: 'scroll',
      x: 500,
      y: 500,
      notches: -3,
    });
    expect(parseLoopCommand('TYPE hola mundo')).toEqual({ kind: 'type', text: 'hola mundo' });
    expect(parseLoopCommand('CLICK 2000 5')).toBeNull();
    expect(parseLoopCommand('SHELL rm -rf /')).toBeNull();
    expect(parseLoopCommand('')).toBeNull();
  });

  it('LineStream emite cada línea al cerrarse, no al final', () => {
    const ls = new LineStream();
    expect(ls.push('CLI')).toEqual([]);
    expect(ls.push('CK 1 2\nNO')).toEqual(['CLICK 1 2']);
    expect(ls.push('OP\n')).toEqual(['NOOP']);
    expect(ls.flush()).toEqual([]);
  });
});

describe('necesitaGate: lo irreversible pregunta, lo reversible no', () => {
  it('enviar/pagar/borrar/Enter sí; mover/scroll/clic normal no', () => {
    expect(necesitaGate({ kind: 'click', x: 1, y: 1, label: 'Enviar' })).toBe(true);
    expect(necesitaGate({ kind: 'click', x: 1, y: 1, label: 'Pay now' })).toBe(true);
    expect(necesitaGate({ kind: 'click', x: 1, y: 1, label: 'Aceptar' })).toBe(false);
    expect(necesitaGate({ kind: 'key', key: 'Enter' })).toBe(true);
    expect(necesitaGate({ kind: 'key', key: 'Escape' })).toBe(false);
    expect(necesitaGate({ kind: 'move', x: 1, y: 1 })).toBe(false);
    expect(necesitaGate({ kind: 'type', text: 'hola' })).toBe(false);
  });
});

describe('LoopEngine', () => {
  it('ejecuta cada comando en streaming, sin esperar al final del tick', async () => {
    const ejecutados: LoopCommand[] = [];
    let release: (() => void) | undefined;
    const engine = new LoopEngine({
      model: async function* () {
        yield 'MOVE 100 100\n';
        await new Promise<void>((r) => {
          release = r;
        });
        yield 'CLICK 200 200 Aceptar\nDONE listo\n';
      },
      executor: {
        ejecutar: async (cmd) => {
          ejecutados.push(cmd);
        },
      },
      now: () => 1000,
    });
    engine.frames.offer(frame(1000, 1));
    engine.setSpeech({ finalText: 'pulsa aceptar', provisionalText: '', ended: true, at: 1000 });
    const tick = engine.maybeTick(new AbortController().signal);
    await new Promise((r) => setTimeout(r, 20));
    // El MOVE ya corrió aunque el modelo aún no terminó de responder.
    expect(ejecutados).toEqual([{ kind: 'move', x: 100, y: 100 }]);
    if (release) release();
    await tick;
    expect(ejecutados).toHaveLength(2);
    expect(engine.done).toBe(true);
  });

  it('descarta comandos de un frame que ya no es el vigente', async () => {
    const ejecutados: LoopCommand[] = [];
    const eventos: LoopEvent[] = [];
    let engine: LoopEngine;
    engine = new LoopEngine({
      model: async function* () {
        // La pantalla cambia mientras el modelo piensa.
        engine.frames.offer(frame(1100, 2));
        yield 'CLICK 200 200 Aceptar\n';
      },
      executor: {
        ejecutar: async (cmd) => {
          ejecutados.push(cmd);
        },
      },
      now: () => 1200,
      onEvent: (e) => eventos.push(e),
    });
    engine.frames.offer(frame(1000, 1));
    engine.setSpeech({ finalText: 'pulsa', provisionalText: '', ended: true, at: 1000 });
    await engine.maybeTick(new AbortController().signal);
    expect(ejecutados).toEqual([]);
    expect(eventos.some((e) => e.type === 'descartado-caducado')).toBe(true);
  });

  it('lo irreversible sin aprobador no se ejecuta; con sí, sí', async () => {
    const ejecutados: LoopCommand[] = [];
    const mk = (approver?: () => Promise<boolean>) =>
      new LoopEngine({
        model: async function* () {
          yield 'CLICK 500 500 Enviar\n';
        },
        executor: {
          ejecutar: async (cmd) => {
            ejecutados.push(cmd);
          },
        },
        approver,
        now: () => 1000,
      });
    const sin = mk();
    sin.frames.offer(frame(1000, 1));
    sin.setSpeech({ finalText: 'envía', provisionalText: '', ended: true, at: 1000 });
    await sin.maybeTick(new AbortController().signal);
    expect(ejecutados).toEqual([]);

    const con = mk(async () => true);
    con.frames.offer(frame(1000, 1));
    con.setSpeech({ finalText: 'envía', provisionalText: '', ended: true, at: 1000 });
    await con.maybeTick(new AbortController().signal);
    expect(ejecutados).toHaveLength(1);
  });

  it('sin frame ni voz nuevos no tickea; el presupuesto corta', async () => {
    let llamadas = 0;
    const engine = new LoopEngine({
      model: async function* () {
        llamadas += 1;
        yield 'NOOP\n';
      },
      executor: { ejecutar: async () => undefined },
      maxTicks: 1,
      now: () => 1000,
    });
    engine.frames.offer(frame(1000, 1));
    expect(await engine.maybeTick(new AbortController().signal)).toBe(true);
    expect(await engine.maybeTick(new AbortController().signal)).toBe(false);
    engine.frames.offer(frame(1100, 2));
    expect(await engine.maybeTick(new AbortController().signal)).toBe(false);
    expect(llamadas).toBe(1);
    expect(engine.done).toBe(true);
  });
});

describe('pa loop: puerta de entrada', () => {
  it('sin PA_LOOP=1 no arranca; fuera de Windows tampoco', async () => {
    const lines: string[] = [];
    const print = (l: string) => lines.push(l);
    expect(await loopCommand([], { env: {}, platform: 'win32', print })).toBe(1);
    expect(await loopCommand([], { env: { PA_LOOP: '1' }, platform: 'linux', print })).toBe(1);
    expect(lines.join(' ')).toContain('PA_LOOP=1');
  });

  it('con flag y Windows delega en la sesión', async () => {
    const code = await loopCommand(['--orden', 'abre el bloc', '--minutos', '2'], {
      env: { PA_LOOP: '1' },
      platform: 'win32',
      print: () => undefined,
      run: async (o) => (o.orden === 'abre el bloc' && o.minutos === 2 ? 0 : 9),
    });
    expect(code).toBe(0);
  });

  it('aPixel convierte 0–1000 a píxeles reales con origen', () => {
    const f = { ...frame(0), seq: 1, hash: 'x', originX: -1920, originY: 0 };
    expect(aPixel(f, 500, 500)).toEqual({ x: -960, y: 540 });
  });
});

describe('Soniox parciales para el loop', () => {
  it('doble llave del loop', () => {
    expect(sonioxLoopHabilitado({ PA_LOOP: '1' })).toBe(false);
    expect(sonioxLoopHabilitado({ SONIOX_API_KEY: 'k' })).toBe(false);
    expect(sonioxLoopHabilitado({ PA_LOOP: '1', SONIOX_API_KEY: 'k' })).toBe(true);
  });

  it('emite parciales según llegan y reinicia al fin de frase', () => {
    const handlers: Record<string, ((arg?: unknown) => void)[]> = {};
    const sent: (string | Buffer)[] = [];
    const socket: SonioxSocket = {
      on: (event, cb) => {
        handlers[event] = [...(handlers[event] ?? []), cb as (arg?: unknown) => void];
      },
      send: (d) => sent.push(d),
      close: () => undefined,
    };
    const parciales: { finalText: string; provisionalText: string; ended: boolean }[] = [];
    const stream = createSonioxPartialStream({
      apiKey: 'k',
      socketFactory: () => socket,
      onPartial: (p) => parciales.push(p),
    });
    stream.sendAudio(Buffer.from([1, 2]));
    for (const cb of handlers.open ?? []) cb();
    // Configuración PCM primero, luego el audio encolado.
    expect(String(sent[0])).toContain('pcm_s16le');
    expect(Buffer.isBuffer(sent[1])).toBe(true);
    const msg = (tokens: unknown) => {
      for (const cb of handlers.message ?? []) cb(JSON.stringify({ tokens }));
    };
    msg([
      { text: 'pulsa el ', is_final: true },
      { text: 'bot', is_final: false },
    ]);
    msg([
      { text: 'botón', is_final: true },
      { text: '<end>', is_final: true },
    ]);
    expect(parciales[0]).toMatchObject({ finalText: 'pulsa el', provisionalText: 'bot' });
    expect(parciales[1]).toMatchObject({ finalText: 'pulsa el botón', ended: true });
    stream.close();
  });
});
