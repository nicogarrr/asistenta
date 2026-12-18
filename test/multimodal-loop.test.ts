/**
 * Sesión multimodal única: voz-live/daemon/Soniox → mismo LoopEngine,
 * PuenteMovil continuo, guarda foco/UAC, latencia por etapa, skills S5 y
 * dashboard evals/latencias/failover. Todo simulado: sin Windows, sin
 * iPhone/Android reales, sin red. El hardware real sigue sin medir.
 */
import { describe, expect, it } from 'vitest';
import { ModelCircuitBreaker } from '../src/core/circuit-breaker.js';
import { evaluarGuardaFoco, focoScript, parseFoco, type VentanaFoco } from '../src/screen/foco.js';
import type { LoopCommand, LoopFrame } from '../src/screen/loop.js';
import {
  construirDashboardMultimodal,
  dashboardHtml,
  dashboardTexto,
  dimensionesPng,
  executorMovil,
  frameDesdePuente,
  LatenciasMultimodal,
  ordenDaemonALoop,
  SesionMultimodal,
  sugerirSkillsMultimodal,
  VozLiveALoop,
} from '../src/screen/multimodal.js';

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

function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

const focoChrome: VentanaFoco = { hwnd: '111', pid: 10, proceso: 'chrome.exe', titulo: 'Web' };
const focoOtra: VentanaFoco = { hwnd: '222', pid: 20, proceso: 'notepad.exe', titulo: 'Notas' };
const focoUac: VentanaFoco = { hwnd: '333', pid: 30, proceso: 'consent.exe', titulo: '' };

describe('guarda foco/ventana/UAC', () => {
  const click: LoopCommand = { kind: 'click', x: 1, y: 1, label: 'Aceptar' };
  it('misma ventana permite; ventana cambiada y desconocida solo move', () => {
    expect(evaluarGuardaFoco(focoChrome, focoChrome, click).permitido).toBe(true);
    expect(evaluarGuardaFoco(focoChrome, focoOtra, click)).toEqual({
      permitido: false,
      motivo: 'ventana-cambiada',
    });
    expect(evaluarGuardaFoco(null, focoChrome, { kind: 'type', text: 'hola' }).permitido).toBe(
      false,
    );
    expect(evaluarGuardaFoco(focoChrome, null, click).motivo).toBe('sin-foco');
    expect(evaluarGuardaFoco(focoChrome, focoOtra, { kind: 'move', x: 1, y: 1 }).permitido).toBe(
      true,
    );
  });

  it('UAC/escritorio seguro no se toca ni con move', () => {
    expect(evaluarGuardaFoco(focoChrome, focoUac, click).motivo).toBe('escritorio-seguro');
    expect(evaluarGuardaFoco(focoUac, focoUac, { kind: 'move', x: 1, y: 1 }).permitido).toBe(false);
  });

  it('script y parser de foco: JSON válido, null y basura', () => {
    expect(focoScript()).toContain('GetForegroundWindow');
    expect(
      parseFoco('PA_FOCO {"hwnd":"111","pid":10,"proceso":"Chrome.EXE","titulo":"Web"}'),
    ).toEqual(focoChrome);
    expect(parseFoco('PA_FOCO null')).toBeNull();
    expect(parseFoco('sin salida')).toBeNull();
    expect(parseFoco('PA_FOCO {"hwnd":"0","pid":10,"proceso":"x.exe"}')).toBeNull();
  });
});

describe('voz-live y daemon → mismo LoopSpeech', () => {
  it('parcial prepara, final cierra, seq vieja no pisa, turno nuevo reinicia', () => {
    const v = new VozLiveALoop();
    const base = { v: 1 as const, llamadaId: 'c1' };
    expect(
      v.aceptar({ ...base, tipo: 'parcial', turnoId: 't1', seq: 1, ts: 1, texto: 'pulsa el' }, 100),
    ).toMatchObject({ provisionalText: 'pulsa el', ended: false });
    expect(
      v.aceptar({ ...base, tipo: 'parcial', turnoId: 't1', seq: 1, ts: 2, texto: 'viejo' }, 110),
    ).toBeNull();
    expect(
      v.aceptar(
        { ...base, tipo: 'final', turnoId: 't1', seq: 2, ts: 3, texto: 'pulsa el botón' },
        120,
      ),
    ).toMatchObject({ finalText: 'pulsa el botón', ended: true });
    expect(v.aceptar({ ...base, tipo: 'texto', ts: 4, texto: ' abre notas ' }, 130)).toMatchObject({
      finalText: 'abre notas',
      ended: true,
    });
  });

  it('orden daemon vacía no manda nada', () => {
    expect(ordenDaemonALoop('   ', 1)).toBeNull();
    expect(ordenDaemonALoop('hola', 5)).toMatchObject({ finalText: 'hola', ended: true, at: 5 });
  });
});

describe('PuenteMovil continuo sobre el mismo motor', () => {
  it('frame desde captura PNG; captura inválida o puente caído = null', async () => {
    const ok = {
      llamar: async () => ({
        ok: true,
        entrega: 'hecho' as const,
        texto: 'Pantalla recibida.',
        imagenPngBase64: png(390, 844).toString('base64'),
      }),
    };
    const f = await frameDesdePuente(ok, 'iphone', {
      coordenadas: { width: 390, height: 844 },
      now: 1000,
    });
    expect(f).toMatchObject({ width: 390, height: 844, nativeWidth: 390, mimeType: 'image/png' });
    const mal = {
      llamar: async () => ({ ok: false, entrega: 'no-enviado' as const, texto: 'sin puente' }),
    };
    expect(await frameDesdePuente(mal, 'android')).toBeNull();
    expect(dimensionesPng(Buffer.from('no png'))).toBeNull();
  });

  it('click escala a coordenadas del dispositivo y exige confirmación', async () => {
    const peticiones: unknown[] = [];
    const puente = {
      llamar: async (p: unknown) => {
        peticiones.push(p);
        return { ok: true, entrega: 'hecho' as const, texto: 'Hecho.' };
      },
    };
    const f = { ...frame(1000), seq: 1, hash: 'x', nativeWidth: 400, nativeHeight: 800 };
    const sinConfirmar = executorMovil(puente, 'iphone');
    await sinConfirmar.ejecutar({ kind: 'click', x: 500, y: 250, label: 'Aceptar' }, f);
    expect(peticiones).toEqual([]);
    const conConfirmar = executorMovil(puente, 'iphone', { confirmar: async () => true });
    await conConfirmar.ejecutar({ kind: 'click', x: 500, y: 250, label: 'Aceptar' }, f);
    expect(peticiones).toEqual([
      { plataforma: 'iphone', accion: 'tocar', x: 200, y: 200, etiqueta: 'Aceptar' },
    ]);
    // Sin espacio de coordenadas conocido no se toca a ciegas.
    const sinEspacio = { ...f, nativeWidth: 0, nativeHeight: 0 };
    await conConfirmar.ejecutar({ kind: 'click', x: 500, y: 250, label: 'Aceptar' }, sinEspacio);
    expect(peticiones).toHaveLength(1);
  });
});

describe('SesionMultimodal: un motor, guarda y latencia', () => {
  it('descarta por foco cambiado y mide etapas cuando ejecuta', async () => {
    let ahora = 1000;
    const ejecutados: LoopCommand[] = [];
    const latencias = new LatenciasMultimodal();
    let focoActual: VentanaFoco | null = focoOtra;
    const sesion = new SesionMultimodal({
      fuente: 'pc',
      latencias,
      now: () => ahora,
      sondaFoco: async () => focoActual,
      model: async function* () {
        ahora += 300;
        yield 'CLICK 200 200 Aceptar\n';
      },
      executor: {
        ejecutar: async (cmd) => {
          ejecutados.push(cmd);
          ahora += 50;
        },
      },
    });
    sesion.ofrecerFrame(frame(1000, 1), { foco: focoChrome, capturaMs: 120 });
    sesion.aceptarOrdenDaemon('pulsa aceptar');
    await sesion.maybeTick(new AbortController().signal);
    expect(ejecutados).toEqual([]);
    expect(sesion.contadores.descartadosFoco).toBe(1);

    focoActual = focoChrome;
    ahora = 2000;
    sesion.ofrecerFrame(frame(2000, 2), { foco: focoChrome, capturaMs: 100 });
    sesion.aceptarOrdenDaemon('pulsa aceptar otra vez');
    await sesion.maybeTick(new AbortController().signal);
    expect(ejecutados).toHaveLength(1);
    const snap = latencias.snapshot();
    expect(snap['pc:captura']?.count).toBe(2);
    expect(snap['pc:modelo-primer-comando']?.medianMs).toBe(300);
    expect(snap['pc:ejecucion']?.medianMs).toBe(50);
    expect(snap['pc:instruccion-accion']).toBeDefined();
  });

  it('voz-live alimenta la misma sesión que el frame del puente', async () => {
    const ejecutados: LoopCommand[] = [];
    const sesion = new SesionMultimodal({
      fuente: 'iphone',
      latencias: new LatenciasMultimodal(),
      now: () => 1000,
      model: async function* () {
        yield 'CLICK 500 500 Aceptar\nDONE listo\n';
      },
      executor: {
        ejecutar: async (cmd) => {
          ejecutados.push(cmd);
        },
      },
    });
    sesion.ofrecerFrame({ ...frame(1000), mimeType: 'image/png' });
    sesion.aceptarVozLive({
      v: 1,
      tipo: 'final',
      llamadaId: 'c1',
      turnoId: 't1',
      seq: 1,
      ts: 1,
      texto: 'pulsa aceptar',
    });
    await sesion.maybeTick(new AbortController().signal);
    expect(ejecutados).toHaveLength(1);
    expect(sesion.contadores.done).toBe(true);
  });
});

describe('skills S5 y dashboard', () => {
  const skills = [
    { name: 'correo', description: 'leer y enviar emails de la bandeja' },
    { name: 'calendario', description: 'eventos, citas y recordatorios' },
  ];

  it('léxico sugiere y se abstiene sin encaje', async () => {
    expect((await sugerirSkillsMultimodal('revisa el correo', skills))[0]?.name).toBe('correo');
    expect(await sugerirSkillsMultimodal('xyzzy plover', skills)).toEqual([]);
  });

  it('semántico S5 rescata paráfrasis sin solape léxico', async () => {
    const embedder = {
      embed: async (texts: readonly string[]) =>
        texts.map((t) => (t.includes('mensajes') || t.includes('correo') ? [1, 0] : [0, 1])),
    };
    const hits = await sugerirSkillsMultimodal('mira mis mensajes', skills, { embedder });
    expect(hits[0]?.name).toBe('correo');
    expect(hits[0]?.semanticScore).toBeGreaterThan(0);
  });

  it('dashboard: evals/latencias/failover reales, null honesto, HTML escapado', () => {
    const breaker = new ModelCircuitBreaker({ now: () => 1000 });
    breaker.recordFailure('prov:modelo<x>', 'billing', 1000);
    const latencias = new LatenciasMultimodal();
    latencias.record('pc', 'ejecucion', 200);
    const d = construirDashboardMultimodal({
      latencias,
      failover: breaker.snapshot(1000),
      now: 1000,
    });
    expect(d.evals).toBeNull();
    expect(dashboardTexto(d)).toContain('sin nota en este proceso');
    expect(dashboardTexto(d)).toContain('billing');
    expect(dashboardHtml(d)).not.toContain('modelo<x>');
    expect(dashboardHtml(d)).toContain('modelo&lt;x&gt;');
    const conEvals = construirDashboardMultimodal({
      evals: { nota: 0.83, porCategoria: { voz: 0.9 }, suiteVersion: 2, huella: 'abc', total: 20 },
      latencias,
    });
    expect(conEvals.evals?.nota).toBe('0,83');
  });
});
