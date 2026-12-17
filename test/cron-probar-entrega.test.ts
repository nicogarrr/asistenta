import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_PROMPT_PREFIX, CommandRoutineStore } from '../src/command-routine.js';
import { runCronCommand } from '../src/daemon/cron-command.js';
import { Store } from '../src/db.js';
import {
  type DeliveryTarget,
  outputHash,
  planDelivery,
  RoutineDeliveryStore,
} from '../src/routine-delivery.js';
import { RoutineRunner } from '../src/routines.js';

const chatKey = 'telegram:main:42';
const principal = `${chatKey}#main`;
const threadKey = `${chatKey}#viajes`;
const nombre = 'resumen';

describe('/cron probar explica la entrega sin darla por hecha', () => {
  let dir: string;
  let store: Store;
  let routineRunner: RoutineRunner;
  let delivery: RoutineDeliveryStore;

  function guardar(scope: string, name = nombre, prompt = 'texto privado') {
    return store.saveRoutine({ scope, name, prompt, kind: 'schedule', schedule: '0 8 * * *' });
  }
  const deps = () => ({ store, routineRunner, delivery, threadKey, chatKey });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pa-probar-entrega-'));
    store = new Store(join(dir, 'db.sqlite'));
    delivery = new RoutineDeliveryStore(join(dir, 'entrega.json'));
    routineRunner = new RoutineRunner({ store, run: vi.fn(async () => {}) });
    // Ni arrancar el planificador ni ejecutar una tarea: solo comprobar qué se le pide.
    vi.spyOn(routineRunner, 'fire').mockResolvedValue(true);
    guardar(principal);
  });
  afterEach(() => {
    routineRunner.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it.each([
    ['probar', 'chat', false, 'enviar el resultado a este chat'],
    ['test', 'chat', true, 'enviar el resultado a este chat solo si cambia'],
    ['ahora', 'fichero', false, 'guardar el resultado en el fichero diario'],
    ['probar', 'fichero', true, 'guardar el resultado en el fichero diario solo si cambia'],
    ['test', 'ninguno', false, 'Sin entrega del resultado'],
    ['ahora', 'ninguno', true, 'Sin entrega del resultado'],
  ] as const)(
    '%s: %s, solo si cambia = %s',
    (sub, target: DeliveryTarget, soloSiCambia, esperado) => {
      delivery.set(principal, nombre, { target, soloSiCambia });
      delivery.commit(principal, nombre, outputHash('anterior'));
      const antes = delivery.get(principal, nombre);
      const rutina = store.getRoutine(principal, nombre);
      const respuesta = runCronCommand(deps(), `${sub} ${nombre}`);
      expect(routineRunner.fire).toHaveBeenCalledExactlyOnceWith(principal, nombre);
      expect(store.getRoutine(principal, nombre)).toEqual(rutina);
      expect(delivery.get(principal, nombre)).toEqual(antes);
      expect(respuesta).toContain('ejecución real');
      expect(respuesta).toContain('mismos permisos y aprobaciones');
      expect(respuesta).not.toContain('texto privado');
      expect(respuesta).not.toMatch(/llegará|ya (enviado|guardado)/i);
      expect(respuesta).toContain(esperado);
      expect(respuesta.includes('solo si cambia')).toBe(target !== 'ninguno' && soloSiCambia);
      if (target !== 'chat') expect(respuesta).toContain('Si falla la rutina');
      if (target !== 'ninguno') expect(respuesta).toContain('Intentaré');
      const mismo = planDelivery(antes, antes.lastHash, 'anterior');
      expect(mismo.chat).toBe(target === 'chat' && !soloSiCambia);
      expect(mismo.file).toBe(target === 'fichero' && !soloSiCambia);
    },
  );

  it('lee solo el destino del hilo que tiene la rutina, nunca otro chat con el mismo nombre', () => {
    guardar(threadKey);
    delivery.set(principal, nombre, { target: 'ninguno', soloSiCambia: false });
    delivery.set(threadKey, nombre, { target: 'fichero', soloSiCambia: false });
    const leer = vi.spyOn(delivery, 'get');
    const respuesta = runCronCommand(deps(), 'probar resumen');
    expect(leer).toHaveBeenCalledExactlyOnceWith(threadKey, nombre);
    expect(routineRunner.fire).toHaveBeenCalledExactlyOnceWith(threadKey, nombre);
    expect(respuesta).toContain('fichero diario');
    const otra = runCronCommand(
      { ...deps(), chatKey: 'telegram:main:421', threadKey: 'telegram:main:421#main' },
      'probar resumen',
    );
    expect(otra).toContain('No tengo ninguna');
    expect(leer).toHaveBeenCalledTimes(1);
    expect(routineRunner.fire).toHaveBeenCalledTimes(1);
  });

  it('no lee la salida ni dispara si está en marcha o en pausa', () => {
    const leer = vi.spyOn(delivery, 'get');
    vi.spyOn(routineRunner, 'isRunning').mockReturnValueOnce(true);
    expect(runCronCommand(deps(), 'probar resumen')).toContain('ya se está ejecutando');
    store.setRoutineEnabled(principal, nombre, false);
    expect(runCronCommand(deps(), 'ahora resumen')).toContain('en pausa');
    expect(leer).not.toHaveBeenCalled();
    expect(routineRunner.fire).not.toHaveBeenCalled();
  });

  it('ni objetivos ni recordatorios usan el destino de las rutinas normales', () => {
    guardar(principal, 'objetivo:g1');
    guardar(principal, 'recordatorio-1:fecha');
    const leer = vi.spyOn(delivery, 'get');
    expect(runCronCommand(deps(), 'test objetivo:g1')).toContain('Intentaré avanzar el objetivo');
    const aviso = runCronCommand(deps(), 'probar recordatorio-1:fecha');
    expect(aviso).toContain('Intentaré enviar el recordatorio');
    expect(aviso).not.toContain('Su horario no cambia');
    expect(leer).not.toHaveBeenCalled();
    expect(routineRunner.fire).toHaveBeenCalledTimes(2);
  });

  it('la prueba no da permisos al comando ni expone su contenido', () => {
    guardar(principal, 'comando', `${COMMAND_PROMPT_PREFIX}privado`);
    const commands = new CommandRoutineStore(join(dir, 'comandos.json'));
    const aprobar = vi.spyOn(commands, 'approve');
    const respuesta = runCronCommand(
      { ...deps(), commands, isOwner: false, commandsEnabled: false },
      'probar comando',
    );
    expect(respuesta).toContain('mismos permisos y aprobaciones');
    expect(respuesta).not.toContain('privado');
    expect(aprobar).not.toHaveBeenCalled();
    expect(commands.get(principal, 'comando')).toBeNull();
    expect(routineRunner.fire).toHaveBeenCalledExactlyOnceWith(principal, 'comando');
  });

  it('sin ajustes no inventa un destino', () => {
    const texto = runCronCommand({ ...deps(), delivery: undefined }, 'probar resumen');
    expect(texto).toContain('entrega habitual');
    expect(texto).not.toMatch(/chat|fichero/);
    expect(routineRunner.fire).toHaveBeenCalledExactlyOnceWith(principal, nombre);
  });
});
