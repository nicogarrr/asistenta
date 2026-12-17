import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { markQaInbox } from '../src/channels/qa-origin.js';
import type { Inbound } from '../src/channels/types.js';
import { TaskBoard } from '../src/tasks/board.js';
import { conVistaPrincipal } from '../src/tasks/vista-principal.js';
import { createTasksTool } from '../src/tools/tasks.js';
import { panelTareas, resumenTareasPanel } from '../src/webui/tareas.js';

const hoy = '2026-12-17';
const dm = 'telegram:main:71#main';
const panel = 'telegram:dm:71#main';
const tablero = () =>
  new TaskBoard(
    join(mkdtempSync(join(tmpdir(), 'tareas-')), 'tareas.json'),
    () => new Date(`${hoy}T12:00:00`),
  );

function sesion(b: TaskBoard, key: string) {
  const web = key === panel;
  const hilo = {
    key,
    generation: 1,
    active: true,
    gate: { taintOf: vi.fn<() => string | null>(() => null) },
  };
  const entrada: Inbound = {
    channel: 'telegram',
    account: web ? 'dm' : 'main',
    chatId: '71',
    userId: web ? '' : '71',
    text: '¿Qué tengo?',
    isGroup: web ? undefined : false,
    authorised: true,
    messageId: web ? `${panel}#panel` : '120',
    receivedAt: b.now().toISOString(),
  };
  const corte = new AbortController();
  const origen = web ? { panel: true, out: { signal: corte.signal } } : {};
  const tool = createTasksTool({ board: b, scopeOf: () => hilo.key });
  const consulta = async (args: Record<string, string> = {}) => {
    const r = await tool.execute('t', { action: 'ver', ...args } as never);
    return (r.content[0] as { text: string }).text;
  };
  const ver = (args?: Record<string, string>) =>
    conVistaPrincipal(hilo, entrada, 71, 71, origen, () => consulta(args));
  return { hilo, entrada, corte, origen, consulta, ver };
}

describe('tareas.ver: recuento privado para los dos chats principales', () => {
  it.each([dm, panel])(
    'no dice «nada» en %s cuando hay pendientes en el otro canal',
    async (key) => {
      const b = tablero();
      const tarea = b.add(key === dm ? panel : dm, 'PRIVADA', hoy);
      b.toAgent(tarea.id);
      b.agentClaim(tarea.id);
      b.agentAsk(tarea.id, 'PREGUNTA');
      const { ver } = sesion(b, key);
      for (const texto of [await ver(), await ver({ dia: 'hoy' })]) {
        expect(texto).toContain('Hoy: 1');
        expect(texto).toContain(key === dm ? 'abre el panel' : 'abre Telegram');
        expect(texto).not.toMatch(/no tienes nada|PRIVADA|PREGUNTA|\[1\]/i);
      }
      b.setStatus(tarea.id, 'hecho');
      expect(await ver()).toContain('Hoy: 0');
      expect(await ver()).not.toContain('abre');
    },
  );

  it('un mismo corte para ambas listas; títulos y preguntas solo del chat propio', async () => {
    const b = tablero();
    b.add(dm, 'LLAMADA', hoy);
    const otra = b.add(panel, 'TRÁMITE', hoy);
    b.toAgent(otra.id);
    b.agentClaim(otra.id);
    b.agentAsk(otra.id, 'PREGUNTA');
    b.setStatus(b.add(dm, 'LISTA', hoy).id, 'hecho');
    b.add(panel, 'VIERNES', '2026-12-18');
    b.add(dm, 'AYER', '2026-12-16');
    b.add(panel, 'NOVIEMBRE', '2026-11-22');
    b.add(panel, 'FUTURA', '2026-12-23');
    const datos = resumenTareasPanel(panelTareas(b, 71), b.now());
    expect(datos).toMatchObject({ hoy: 2, semana: 4, anteriores: 1 });
    const semana = vi.spyOn(b, 'vistaPrincipal');
    const [a, c] = await Promise.all([sesion(b, dm).ver(), sesion(b, panel).ver()]);
    expect(semana).toHaveBeenCalledTimes(2);
    for (const texto of [a, c]) {
      expect(texto).toContain('chats principales');
      expect(texto).toContain('Hoy: 2');
      expect(texto).toContain('Esta semana: 4');
      expect(texto).toContain('Semanas anteriores: 1');
      expect(texto).not.toMatch(/FUTURA/);
    }
    expect(a).toContain('LLAMADA');
    expect(a).not.toMatch(/TRÁMITE|PREGUNTA|VIERNES|NOVIEMBRE/);
    expect(c).toContain('PREGUNTA');
    expect(c).not.toMatch(/LLAMADA|LISTA|AYER/);
    const soloHoy = await sesion(b, panel).ver({ dia: 'hoy' });
    expect(soloHoy).toContain('Atrasadas: 2');
    expect(soloHoy).not.toMatch(/VIERNES|Esta semana/);
  });

  it('no suma ni describe otros chats, locales o grupos y conserva el alcance de otras fechas', async () => {
    const b = tablero();
    for (const key of [
      'local',
      'telegram:otra:71',
      'telegram:main:71:4',
      'telegram:main:710',
      'telegram:group:71',
      'telegram:main:-71',
    ]) {
      b.add(key, 'FUERA', hoy);
    }
    b.add(dm, 'MAÑANA', '2026-12-18');
    b.add(dm, 'PRÓXIMA', '2026-12-22');
    const { ver } = sesion(b, panel);
    // La tarjeta general sí incluye local, otras cuentas privadas y temas del dueño.
    expect(resumenTareasPanel(panelTareas(b, 71), b.now())?.hoy).toBe(3);
    const texto = await ver();
    expect(texto).toContain('Hoy: 0');
    expect(texto).toContain('Esta semana: 1');
    expect(texto).not.toMatch(/FUERA|MAÑANA|PRÓXIMA/);
    expect(await ver({ dia: 'mañana' })).toBe('Mañana no tienes nada apuntado.');
    expect(await ver({ semana: 'proxima' })).toBe('La semana que viene no tienes nada apuntado.');
  });

  it('no autoriza por clave, grupos, otras cuentas, terceros, reenvíos, QA ni turnos de fondo', async () => {
    const b = tablero();
    b.add(panel, 'PRIVADA', hoy);
    const { hilo, entrada, consulta } = sesion(b, dm);
    const sinCruce = 'Esta semana no tienes nada apuntado.';
    expect(await consulta()).toBe(sinCruce);
    for (const cambios of [
      { authorised: false },
      { isGroup: true },
      { isGroup: undefined },
      { account: 'otra' },
      { threadId: '4' },
      { userId: '72' },
      { chatId: '710' },
      { channel: 'whatsapp' },
      { forwardedFrom: 'otro' },
    ])
      expect(await conVistaPrincipal(hilo, { ...entrada, ...cambios }, 71, 71, {}, consulta)).toBe(
        sinCruce,
      );
    for (const key of [
      'telegram:main:71#tema',
      'telegram:main:71:4#main',
      'telegram:otra:71#main',
      'telegram:main:72#main',
    ])
      expect(await sesion(b, key).ver()).toBe(sinCruce);
    for (const args of [{ external: 'delegado' }, { autoRetry: 0 }, { panel: true }, { out: {} }])
      expect(await conVistaPrincipal(hilo, entrada, 71, 71, args, consulta)).toBe(sinCruce);
    for (const owner of [null, 0, -71, 72])
      expect(await conVistaPrincipal(hilo, entrada, owner, 71, {}, consulta)).toBe(sinCruce);
    markQaInbox(entrada);
    expect(await conVistaPrincipal(hilo, entrada, 71, 71, {}, consulta)).toBe(sinCruce);
  });

  it('sin petición autorizada del panel o si se corta la lectura se limita al propio chat', async () => {
    const b = tablero();
    b.add(dm, 'PRIVADA', hoy);
    const { hilo, entrada, consulta, origen, corte, ver } = sesion(b, panel);
    const sinCruce = 'Esta semana no tienes nada apuntado.';
    for (const args of [{}, { panel: true }, { panel: true, out: {} }, { out: origen.out }]) {
      expect(await conVistaPrincipal(hilo, entrada, 71, 71, args, consulta)).toBe(sinCruce);
    }
    expect(
      await conVistaPrincipal(hilo, { ...entrada, userId: '72' }, 71, 71, origen, consulta),
    ).toBe(sinCruce);
    hilo.gate.taintOf.mockReturnValueOnce('correo');
    expect(await ver()).toBe(sinCruce);
    const resultado = await conVistaPrincipal(hilo, entrada, 71, 71, origen, async () => {
      expect(await consulta()).toContain('Hoy: 1');
      corte.abort();
      return consulta();
    });
    expect(resultado).toBe(sinCruce);
  });

  it('revoca al cambiar de generación, al salir y en una continuación tardía', async () => {
    const b = tablero();
    b.add(panel, 'PRIVADA', hoy);
    const { hilo, entrada, consulta } = sesion(b, dm);
    const sinCruce = 'Esta semana no tienes nada apuntado.';
    const espera = Promise.withResolvers<void>();
    let tarde: Promise<string> | undefined;
    await conVistaPrincipal(hilo, entrada, 71, 71, {}, async () => {
      expect(await consulta()).toContain('Hoy: 1');
      tarde = espera.promise.then(() => consulta());
      hilo.generation++;
      expect(await consulta()).toBe(sinCruce);
    });
    hilo.generation--;
    espera.resolve();
    expect(await tarde).toBe(sinCruce);
    expect(await consulta()).toBe(sinCruce);
  });

  it.each([dm, panel])(
    'ninguna operación de %s recibe autoridad sobre la otra lista',
    async (key) => {
      const b = tablero();
      const otra = b.add(key === dm ? panel : dm, 'AJENA', '2026-12-12');
      b.toAgent(otra.id);
      b.agentClaim(otra.id);
      b.agentAsk(otra.id, 'PREGUNTA');
      const { ver } = sesion(b, key);
      const antes = readFileSync(b.file, 'utf8');
      expect(await ver()).toContain('Semanas anteriores: 1');
      for (const action of [
        'marcar',
        'mover',
        'borrar',
        'renombrar',
        'repetir',
        'al_agente',
        'responder_agente',
        'quitar_agente',
      ]) {
        const r = await ver({
          action,
          tarea: String(otra.id),
          dia: 'hoy',
          titulo: 'cambio',
          repetir: 'cada día',
          respuesta: 'sí',
        });
        expect(r).toContain('No encuentro');
      }
      expect(await ver({ action: 'mover', tarea: 'lo atrasado', dia: 'hoy' })).toBe(
        'No tienes nada atrasado.',
      );
      expect(readFileSync(b.file, 'utf8')).toBe(antes);
      await ver({ action: 'apuntar', titulo: 'PROPIA' });
      expect(await ver({ action: 'marcar', tarea: 'PROPIA' })).toContain('Hecho: PROPIA');
      expect(b.all(key)).toMatchObject([{ title: 'PROPIA', status: 'hecho' }]);
      expect(b.all().find((t) => t.id === otra.id)).toMatchObject({
        title: 'AJENA',
        agent: { phase: 'needs_help' },
      });
    },
  );

  it('no lee la otra cuenta con el mismo chatId ni el tema, y conserva los hilos nombrados', async () => {
    const b = tablero();
    const segundo = 'telegram:secundaria:71#main';
    const tema = 'telegram:main:71:4#main';
    const nombrado = 'telegram:main:71#viajes';
    b.add(panel, 'SOLO WEB', hoy);
    b.add(nombrado, 'MISMO CHAT', hoy);
    b.add(segundo, 'OTRA CUENTA', hoy);
    b.add(tema, 'SOLO TEMA', hoy);
    const principal = await sesion(b, dm).ver();
    expect(principal).toContain('Hoy: 2');
    expect(principal).toContain('MISMO CHAT');
    expect(principal).not.toMatch(/SOLO WEB|OTRA CUENTA|SOLO TEMA/);
    for (const [key, cuenta, id, detalle] of [
      [nombrado, 'main', undefined, 'MISMO CHAT'],
      [segundo, 'secundaria', undefined, 'OTRA CUENTA'],
      [tema, 'main', '4', 'SOLO TEMA'],
    ] as const) {
      const f = sesion(b, key);
      f.entrada.account = cuenta;
      f.entrada.threadId = id;
      const texto = await f.ver();
      expect(texto).toContain(detalle);
      expect(texto).not.toMatch(/chats principales|SOLO WEB/);
      expect(b.all(key).map((t) => t.title)).toEqual([detalle]);
    }
    const vista = b.vistaPrincipal({ owner: 71, cuenta: 'dm' }, hoy, false);
    expect(vista.n.hoy).toBe(2);
    expect(JSON.stringify(vista)).not.toMatch(/MISMO CHAT|OTRA CUENTA|SOLO TEMA/);
  });

  it.each(['corte', 'generación', 'revocación', 'contaminación'])(
    'no entrega el resumen si hay %s entre resolución y lectura',
    async (motivo) => {
      const b = tablero();
      b.add(dm, 'PRIVADA', hoy);
      b.add(panel, 'PROPIA', hoy);
      const f = sesion(b, panel);
      const leer = b.vistaPrincipal.bind(b);
      vi.spyOn(b, 'vistaPrincipal').mockImplementationOnce((...args) => {
        if (motivo === 'corte') f.corte.abort();
        if (motivo === 'generación') f.hilo.generation++;
        if (motivo === 'revocación') f.entrada.authorised = false;
        if (motivo === 'contaminación') f.hilo.gate.taintOf.mockReturnValue('correo');
        return leer(...args);
      });
      const interrumpida = await f.ver();
      expect(interrumpida).toBe('Lectura interrumpida.');
      expect(interrumpida).not.toMatch(/Hoy:|PRIVADA|PROPIA|pendiente|chat/i);
    },
  );

  it('una lista ajena no llega al formateador, ni siquiera al calcular el total', async () => {
    const b = tablero();
    const mia = b.add(dm, 'PROPIA', hoy);
    for (const key of [
      panel,
      'telegram:main:710',
      'telegram:otra:71',
      'telegram:main:71:4',
      'telegram:main:-71',
      'local',
    ]) {
      const otra = b.add(key, 'PRIVADA', hoy);
      b.toAgent(otra.id);
      b.agentClaim(otra.id);
      b.agentAsk(otra.id, 'PREGUNTA');
    }
    const vista = vi.spyOn(b, 'vistaPrincipal');
    const texto = await sesion(b, dm).ver();
    expect(texto).toContain('Hoy: 2');
    expect(texto).not.toMatch(/PRIVADA|PREGUNTA/);
    const proyeccion = vista.mock.results[0]?.value;
    expect(proyeccion?.semana.tasks).toEqual([mia]);
    expect(proyeccion?.semana.overdue).toEqual([]);
    expect(Object.values(proyeccion?.n ?? {}).every(Number.isSafeInteger)).toBe(true);
    expect(JSON.stringify(proyeccion)).not.toMatch(/PRIVADA|PREGUNTA/);
  });

  it('una acción anidada no hereda la autorización del turno anterior', async () => {
    const b = tablero();
    b.add(dm, 'PRIVADA', hoy);
    const f = sesion(b, panel);
    await conVistaPrincipal(f.hilo, f.entrada, 71, 71, f.origen, async () => {
      expect(await f.consulta()).toContain('Hoy: 1');
      expect(
        await conVistaPrincipal(
          f.hilo,
          f.entrada,
          71,
          71,
          { ...f.origen, external: 'resultado externo' },
          f.consulta,
        ),
      ).toBe('Esta semana no tienes nada apuntado.');
      expect(await f.consulta()).toContain('Hoy: 1');
    });
  });

  it('un tablero ilegible no se aparta ni equivale a cero', async () => {
    const b = tablero();
    writeFileSync(b.file, '{roto');
    expect(await sesion(b, dm).ver()).toContain('No he podido leer el tablero');
    expect(readFileSync(b.file, 'utf8')).toBe('{roto');
  });
});
