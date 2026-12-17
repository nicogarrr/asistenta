import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatKey, type Inbound } from '../src/channels/types.js';
import { type ComandosRutinasDeps, createComandosRutinas } from '../src/daemon/comandos-rutinas.js';
import { parseCommand } from '../src/daemon/command-parse.js';
import { routeInboundControl } from '../src/daemon/inbound.js';
import { PreguntasPendientes } from '../src/daemon/pregunta-pendiente.js';
import type { Thread } from '../src/daemon/thread-tools.js';
import { Store } from '../src/db.js';
import { RoutineHistory } from '../src/routine-history.js';
import { RoutineRunner } from '../src/routines.js';

const owner: Inbound = {
  channel: 'telegram',
  account: 'main',
  chatId: '42',
  userId: '42',
  authorised: true,
  text: '',
  messageId: '1',
  receivedAt: '2026-12-17T08:00:00Z',
};

describe('/cron borrador: enseñar y ensayar en el privado sin activar nada', () => {
  let store: Store;
  let runner: RoutineRunner;
  let preguntas: PreguntasPendientes;
  let cmdCron: ReturnType<typeof createComandosRutinas>['cmdCron'];
  const say = vi.fn<ComandosRutinasDeps['say']>(async () => null);
  const ejecutar = vi.fn(async () => {});
  const escuchar = vi.fn();

  function iniciar(ownerId: number | null = 42) {
    preguntas = new PreguntasPendientes();
    ({ cmdCron } = createComandosRutinas({
      store,
      routineRunner: runner,
      say,
      preguntas,
      runTurn: ejecutar,
      enqueue: ejecutar,
      mailIdle: { start: escuchar },
      vigilanteOwnerId: ownerId,
    } as unknown as ComandosRutinasDeps));
  }

  beforeEach(() => {
    store = new Store(':memory:');
    runner = new RoutineRunner({ store, run: ejecutar, timeoutMs: 1000 });
    vi.spyOn(runner, 'fire').mockResolvedValue(true);
    vi.spyOn(runner, 'sync').mockImplementation(() => {});
    iniciar();
  });

  afterEach(() => {
    runner.stop();
    store.close();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  async function escribir(text: string, patch: Partial<Inbound> = {}, hilo = 'main') {
    const m = { ...owner, text, ...patch };
    const key = chatKey(m);
    const thread = { key: `${key}#${hilo}`, chatKey: key } as Thread;
    say.mockClear();
    const result = await routeInboundControl(m, key, {
      parseCommand,
      consumeErase: () => null,
      eraseCancelled: ejecutar,
      eraseConfirmed: ejecutar,
      mailReply: ejecutar,
      clearAnswer: (k) => preguntas.clear(k),
      runCommand: (msg, command) => {
        expect(command.name).toBe('cron');
        return cmdCron(thread, msg, command.args);
      },
    });
    expect(result).toBe('handled');
    expect(say).toHaveBeenCalledTimes(1);
    expect(say.mock.calls[0]?.[0]).toBe(m);
    return say.mock.calls[0]?.[1] ?? '';
  }

  it('enseña la plantilla, el ámbito, los datos y la salida, sin leer correo', async () => {
    const vista = await escribir(
      '/cron borrador Cuando llegue una factura, prepara un resumen y déjalo aquí.',
    );
    expect(vista).toContain('Borrador de facturas');
    expect(vista).toContain('inactivo');
    expect(vista).toContain('remitente y asunto');
    expect(vista).toContain('cuerpo ni adjuntos');
    expect(vista).toContain('este chat privado');
    expect(vista).toContain('/cron borrador ensayar');
    expect(vista).toContain('/cron borrador descartar');
    expect(vista).not.toContain('49,90');
    expect(escuchar).not.toHaveBeenCalled();
  });

  it.each([
    ['factura', 2],
    ['facturas desde 19,90 €', 2],
    ['factura desde 19,91 €', 1],
    ['factura desde 49,90€', 1],
    ['factura desde 49,91 €', 0],
  ] as const)(
    'evalúa %s con importes en céntimos y no confunde anuncios ni ambigüedades',
    async (plantilla, n) => {
      await escribir(`/cron borrador ${plantilla}`);
      const salida = await escribir('/cron@mi_bot borrador\nensayar');
      expect(salida).toContain('ejemplos ficticios');
      expect(salida).toContain(`Avisos: ${n} de 6`);
      expect(salida.includes('49,90 €')).toBe(n >= 1);
      expect(salida.includes('19,90 €')).toBe(n === 2);
      expect(salida).not.toMatch(/900,00|101,00|199,00|250,00/);
      expect(salida).toContain('No he consultado tu correo');
      expect(salida).toBe(await escribir('/cron borrador ensayar'));
    },
  );

  it('no crea preguntas pendientes ni deja una respuesta normal lista para programar', async () => {
    await escribir('/cron borrador factura');
    expect(preguntas.consume(chatKey(owner), 'cada lunes a las 9 revisar el correo')).toBeNull();
    expect(preguntas.consume(chatKey(owner), 'sí')).toBeNull();
  });

  it('ni el borrador ni el ensayo ni descartarlo tocan una rutina homónima, su historial o el motor', async () => {
    const scope = `${chatKey(owner)}#main`;
    const previa = store.saveRoutine({
      scope,
      name: 'factura',
      kind: 'schedule',
      prompt: 'privado',
      schedule: '0 8 * * *',
    });
    const efectos = [
      vi.spyOn(RoutineHistory.prototype, 'record'),
      vi.spyOn(RoutineHistory.prototype, 'list'),
      vi.spyOn(store, 'saveTrigger'),
      vi.spyOn(store, 'saveRoutine'),
      vi.spyOn(store, 'listRoutines'),
      runner.fire,
      runner.sync,
      ejecutar,
      escuchar,
    ];
    await escribir('/cron borrador factura');
    await escribir('/cron borrador ensayar');
    await escribir('/cron borrador descartar');
    for (const efecto of efectos) expect(efecto).not.toHaveBeenCalled();
    expect(store.getRoutine(scope, 'factura')).toEqual(previa);
    expect(store.listTriggers()).toEqual([]);
    expect(await escribir('/cron probar factura')).toContain('ejecución real');
    expect(runner.fire).toHaveBeenCalledExactlyOnceWith(scope, 'factura');
  });

  it('mantiene cada plantilla en su hilo y cuenta. Descartar en uno no toca otro', async () => {
    await escribir('/cron borrador factura desde 40 €');
    expect(await escribir('/cron borrador ensayar', { account: 'otra' })).toContain(
      'No hay borrador',
    );
    expect(await escribir('/cron borrador ensayar', {}, 'otro')).toContain('No hay borrador');
    await escribir('/cron borrador factura', {}, 'otro');
    expect(await escribir('/cron borrador ensayar')).toContain('Avisos: 1 de 6');
    expect(await escribir('/cron borrador descartar')).toContain('descartado');
    expect(await escribir('/cron borrador ensayar')).toContain('No hay borrador');
    expect(await escribir('/cron borrador ensayar', {}, 'otro')).toContain('Avisos: 2 de 6');
  });

  it('edita el mínimo sin sustituir el filtro por otro si la cifra no se entiende', async () => {
    await escribir('/cron borrador factura');
    expect(await escribir('/cron borrador factura desde 1.200,50 euros')).toContain('1.200,50 €');
    expect(await escribir('/cron borrador factura desde 1.200,5 €')).toContain(
      'No he cambiado nada',
    );
    expect(await escribir('/cron borrador ensayar')).toContain('Mínimo: 1.200,50 €');
    expect(await escribir('/cron borrador ensayar')).toContain('Avisos: 0 de 6');
    await escribir('/cron borrador factura desde 30 €');
    expect(await escribir('/cron borrador ensayar')).toContain('Avisos: 1 de 6');
  });

  it('acota los hilos sin desalojar borradores vigentes y libera sitio al descartar', async () => {
    for (let i = 0; i < 16; i++) {
      expect(await escribir('/cron borrador factura', {}, String(i))).toContain('inactivo');
    }
    expect(await escribir('/cron borrador factura', {}, 'extra')).toContain(
      'demasiados borradores',
    );
    expect(await escribir('/cron borrador factura desde 45 €', {}, '0')).toContain('45,00 €');
    await escribir('/cron borrador descartar', {}, '1');
    expect(await escribir('/cron borrador factura', {}, 'extra')).toContain('inactivo');
    expect(await escribir('/cron borrador ver', {}, '0')).toContain('45,00 €');
  });

  it('caduca sin renovarse al ver o ensayar, y no sobrevive al reinicio', async () => {
    const ahora = Date.now();
    const reloj = vi.spyOn(Date, 'now').mockReturnValue(ahora);
    await escribir('/cron borrador factura desde 30 €');
    reloj.mockReturnValue(ahora + 599_999);
    expect(await escribir('/cron borrador')).toContain('30,00 €');
    expect(await escribir('/cron borrador ensayar')).toContain('Avisos: 1 de 6');
    reloj.mockReturnValue(ahora + 600_000);
    expect(await escribir('/cron borrador ensayar')).toContain('No hay borrador');
    await escribir('/cron borrador factura');
    iniciar();
    expect(await escribir('/cron borrador ensayar')).toContain('No hay borrador');
  });

  it('no acepta datos, acciones ni importes ambiguos; no sustituye el borrador válido', async () => {
    await escribir('/cron borrador factura desde 40 €');
    for (const entrada of [
      'activar',
      'factura desde -1 €',
      'factura desde 4,222 €',
      'factura desde 1 USD',
      'factura | privado',
      'factura y pásasela a privado',
      'factura desde 0 €',
      'ensayar privado',
    ]) {
      const texto = await escribir(`/cron borrador ${entrada}`);
      expect(texto).toContain('No he cambiado nada');
      expect(texto).not.toMatch(/privado|USD/);
    }
    expect(await escribir('/cron borrador ensayar')).toContain('Avisos: 1 de 6');
    expect(store.listTriggers()).toEqual([]);
    expect(store.listRoutines()).toEqual([]);
    expect(escuchar).not.toHaveBeenCalled();
  });

  it.each([
    { channel: 'otro' },
    { chatId: '-1', isGroup: true },
    { isGroup: true },
    { userId: '8' },
    { authorised: false },
    { forwardedFrom: 'otro' },
  ])('niega la vista y el ensayo fuera del privado autorizado: %j', async (patch) => {
    await escribir('/cron borrador factura');
    for (const orden of ['factura desde 80 €', 'ensayar', 'descartar']) {
      expect(await escribir(`/cron borrador ${orden}`, patch)).toBe(
        'Solo el titular puede gestionar borradores en su chat privado.',
      );
    }
    expect(await escribir('/cron borrador ensayar')).toContain('Avisos: 2 de 6');
  });

  it('sin titular o sin borrador, no enseña otra rutina ni arma un alta', async () => {
    iniciar(null);
    expect(await escribir('/cron borrador factura')).toContain('Solo el titular');
    iniciar();
    expect(await escribir('/cron borrador ensayar')).toContain('No hay borrador');
    expect(await escribir('/cron borrador')).toContain('/cron borrador factura');
    expect(preguntas.consume(chatKey(owner), 'cada día a las ocho enviar el informe')).toBeNull();
  });

  it('permite descubrir el ensayo en la lista del titular, sin ofrecerlo en grupos', async () => {
    expect(await escribir('/cron')).toContain('/cron borrador factura');
    expect(await escribir('/cron', { chatId: '-1', isGroup: true })).not.toContain(
      '/cron borrador',
    );
  });
});
