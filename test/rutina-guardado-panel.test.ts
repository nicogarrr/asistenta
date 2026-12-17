import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCronCommand } from '../src/daemon/cron-command.js';
import { createRoutineFire } from '../src/daemon/routine-fire.js';
import { RoutineResendQueue } from '../src/daemon/routine-resend-queue.js';
import type { Routine, Store } from '../src/db.js';
import * as salida from '../src/routine-delivery.js';
import { routineHistoryAt } from '../src/routine-history.js';
import { panelRoutines } from '../src/webui/next-up.js';
import { startWebUi } from '../src/webui/server.js';

const scope = 'telegram:main:42#main';
const body = 'Resumen generado: dos citas';
const nombre = 'resumen';
function rutina(s = scope): Routine {
  return {
    id: 'r1',
    scope: s,
    name: nombre,
    kind: 'schedule',
    params: null,
    steps: null,
    prompt: 'resumen',
    schedule: '0 8 * * *',
    enabled: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    lastRunAt: null,
  };
}
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-salida-panel-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function equipo() {
  const outputDir = join(dir, 'salidas');
  const entrega = new salida.RoutineDeliveryStore(join(dir, 'entrega.json'));
  entrega.set(scope, nombre, { target: 'fichero', soloSiCambia: true });
  const deps = {
    store: {} as Store,
    delivery: entrega,
    outputDir,
    droppedRemindersPath: join(dir, 'fallos.jsonl'),
    tickGoal: vi.fn(async () => {}),
    sync: vi.fn(),
    runTask: vi.fn(async () => body),
    send: vi.fn(async () => '42'),
    resendQueue: new RoutineResendQueue(join(dir, 'cola.json')),
    history: routineHistoryAt(dir),
    later: vi.fn((_fn: () => void) => ({ cancel: vi.fn() })),
    onDone: vi.fn(),
    onWake: vi.fn(),
  };
  const disparar = () => createRoutineFire(deps)('', { scope, routine: rutina() });
  return { deps, disparar };
}

function panel(lista: Routine[], owner: string) {
  return panelRoutines(
    lista,
    [],
    () => '',
    owner,
    new Date(),
    (s, n) => routineHistoryAt(dir).list(s, n),
  );
}

function releer() {
  const history = routineHistoryAt(dir);
  const r = rutina();
  const cron = (orden: string) =>
    runCronCommand(
      {
        history,
        threadKey: scope,
        chatKey: 'telegram:main:42',
        store: {
          listRoutines: () => [r],
          getRoutine: (s: string, n: string) => (s === scope && n === nombre ? r : null),
        } as unknown as Store,
        routineRunner: { status: () => [] } as never,
      },
      orden,
    );
  return { ultima: history.list(scope, nombre)[0], cron };
}

describe('la ejecución de una rutina no acredita el guardado', () => {
  it('sin carpeta: conserva el extracto y muestra el fallo al releer /cron, sin reenvíos', async () => {
    const { deps, disparar } = equipo();
    writeFileSync(deps.outputDir, 'no es carpeta');
    await disparar();
    expect(deps.onDone).toHaveBeenCalledWith(expect.objectContaining({ ok: true, salida: body }));
    expect(deps.onWake).toHaveBeenCalledWith('trabajo');
    expect(deps.delivery.get(scope, nombre).lastHash).toBeUndefined();
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.later).not.toHaveBeenCalled();
    const { ultima, cron } = releer();
    expect(ultima).toMatchObject({ ok: false, entrega: 'fichero-sin-confirmar', salida: body });
    const lista = cron('');
    expect(lista).toContain('ejecutada, guardado en fichero sin confirmar');
    expect(lista).not.toContain(body);
    expect(lista).not.toContain('la última falló');
    for (const orden of ['bandeja', 'historial resumen']) {
      const texto = cron(orden);
      expect(texto).toContain('1 con fallo');
      expect(texto).toContain('ejecutada, guardado en fichero sin confirmar');
      expect(texto).toContain(body);
      expect(texto).not.toContain(dir);
    }
  });

  it('si se ha escrito solo un tramo no repite ni avala el fichero', async () => {
    const { deps, disparar } = equipo();
    const parcial = join(dir, 'parcial.md');
    vi.spyOn(salida, 'writeRoutineOutput').mockImplementationOnce((_d, _n, text) => {
      appendFileSync(parcial, text.slice(0, 5));
      throw new Error('EIO');
    });
    await disparar();
    expect(readFileSync(parcial, 'utf8')).toBe(body.slice(0, 5));
    expect(deps.runTask).toHaveBeenCalledTimes(1);
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.later).not.toHaveBeenCalled();
    expect(deps.delivery.get(scope, nombre).lastHash).toBeUndefined();
    expect(releer().ultima).toMatchObject({
      ok: false,
      entrega: 'fichero-sin-confirmar',
      salida: body,
    });
  });

  it('un panel recargado mantiene el fallo solo en la vista autorizada', async () => {
    const { deps, disparar } = equipo();
    writeFileSync(deps.outputDir, 'bloqueado');
    await disparar();
    const otras = ['telegram:main:421#main', 'telegram:group:42#main', 'telegram:main:-42#main'];
    for (const s of otras)
      deps.history.record(s, nombre, {
        at: Date.now(),
        ok: true,
        ms: 1,
        entrega: 'chat',
        salida: 'AJENA',
      });
    const lista = [rutina(), ...otras.map(rutina)];
    let owner = '42';
    const token = 'prueba-rutinas-local';
    const web = await startWebUi({
      token,
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      routines: () => panel(lista, owner),
    });
    try {
      const url = `${web.url}/api/routines`;
      expect((await fetch(url)).status).toBe(401);
      const leer = async () => {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        expect(res.status).toBe(200);
        return res.json();
      };
      for (let i = 0; i < 2; i++) {
        const rows = await leer();
        expect(rows).toHaveLength(1);
        expect(rows).toMatchObject([
          {
            ejecuciones: [
              { ok: false, entrega: 'ejecutada, guardado en fichero sin confirmar', salida: body },
            ],
          },
        ]);
        expect(JSON.stringify(rows)).not.toContain('AJENA');
      }
      owner = '421';
      const ajenas = await leer();
      expect(ajenas).toHaveLength(1);
      expect(JSON.stringify(ajenas)).toContain('AJENA');
      expect(JSON.stringify(ajenas)).not.toContain(body);
      owner = '';
      expect(await leer()).toEqual([]);
      expect(deps.runTask).toHaveBeenCalledTimes(1);
    } finally {
      await web.close();
    }
  });

  it('si falla la huella después de escribir no pierde la confirmación del fichero', async () => {
    const { deps, disparar } = equipo();
    vi.spyOn(deps.delivery, 'commit').mockImplementationOnce(() => {
      throw new Error('índice no disponible');
    });
    await disparar();
    const carpeta = join(deps.outputDir, nombre);
    expect(readFileSync(join(carpeta, readdirSync(carpeta)[0] ?? ''), 'utf8')).toContain(body);
    expect(releer().ultima).toMatchObject({ ok: true, entrega: 'fichero' });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('escritura sana conserva la huella y «solo si cambia»', async () => {
    const { deps, disparar } = equipo();
    await disparar();
    expect(releer().ultima).toMatchObject({ ok: true, entrega: 'fichero' });
    expect(deps.delivery.get(scope, nombre).lastHash).toBe(salida.outputHash(body));
    await disparar();
    expect(releer().ultima).toMatchObject({ ok: true, entrega: 'sin-cambios' });
    const carpeta = join(deps.outputDir, nombre);
    expect(
      readdirSync(carpeta).flatMap((f) =>
        readFileSync(join(carpeta, f), 'utf8').split(body).slice(1),
      ),
    ).toHaveLength(1);
    expect(deps.send).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'si la tarea falla mantiene el acuse del chat y el estado de la copia (archivo: %s)',
    async (guardada) => {
      const { deps, disparar } = equipo();
      deps.runTask.mockRejectedValueOnce(new Error('fallo del modelo'));
      if (!guardada) writeFileSync(deps.outputDir, 'bloqueado');
      await disparar();
      expect(deps.send).toHaveBeenCalledTimes(1);
      expect(releer().ultima).toMatchObject({ ok: false, entrega: 'chat' });
      const etiqueta = guardada
        ? 'enviada · copia guardada en fichero'
        : 'enviada · guardado en fichero sin confirmar';
      expect(releer().cron('historial')).toContain(etiqueta);
      expect(panel([rutina()], '42')[0]?.ejecuciones?.[0]?.entrega).toBe(etiqueta);
    },
  );

  it('un fallo de la huella no borra el envío confirmado ni el estado de la copia', async () => {
    const { deps, disparar } = equipo();
    deps.runTask.mockRejectedValueOnce(new Error('fallo del modelo'));
    writeFileSync(deps.outputDir, 'bloqueado');
    vi.spyOn(deps.delivery, 'commit').mockImplementationOnce(() => {
      throw new Error('EIO');
    });
    await disparar();
    expect(releer().ultima).toMatchObject({
      ok: false,
      entrega: 'chat',
      copiaFichero: 'sin-confirmar',
    });
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.later).not.toHaveBeenCalled();
  });

  it('la huella fallida tras un reenvío aceptado no origina otro envío', async () => {
    const { deps, disparar } = equipo();
    deps.runTask.mockRejectedValueOnce(new Error('fallo del modelo'));
    writeFileSync(deps.outputDir, 'bloqueado');
    deps.send.mockRejectedValueOnce(new Error('sin conexión'));
    vi.spyOn(deps.delivery, 'commit').mockImplementationOnce(() => {
      throw new Error('EIO');
    });
    await disparar();
    expect(releer().ultima?.entrega).toBe('pendiente');
    expect(deps.resendQueue.all()).toHaveLength(1);
    deps.later.mock.calls[0]?.[0]();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(deps.later).toHaveBeenCalledTimes(1);
    expect(deps.send).toHaveBeenCalledTimes(2);
    expect(deps.runTask).toHaveBeenCalledTimes(1);
    expect(deps.resendQueue.all()).toHaveLength(0);
    expect(createRoutineFire(deps).resumePending()).toBe(0);
    expect(releer().ultima).toMatchObject({
      ok: false,
      entrega: 'reenviada',
      copiaFichero: 'sin-confirmar',
    });
    expect(releer().cron('historial')).toContain(
      'enviada con retraso · guardado en fichero sin confirmar',
    );
  });
});
