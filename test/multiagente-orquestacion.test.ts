import { describe, expect, it } from 'vitest';
import { type SubagentBudget, type SubagentDeps, SubagentPool } from '../src/core/subagent.js';
import { createSubagentDeps } from '../src/core/subagent-runner.js';
import { createDelegateTool } from '../src/tools/delegate.js';

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('registro del pool: spawn/list/wait/onFinish', () => {
  it('spawn da id al momento, list lo ve en marcha y onFinish avisa sin polling', async () => {
    const gate = deferred();
    const pool = new SubagentPool({
      run: async () => {
        await gate.promise;
        return { text: 'hecho', toolCalls: 3 };
      },
    });
    const finished: string[] = [];
    const off = pool.onFinish((info) => finished.push(`${info.id}:${info.status}`));

    const { id, result } = pool.spawn({ task: 'revisa fuentes', label: 'fuentes', owner: 'chat1' });
    await flush();
    expect(id).toMatch(/^sub-/);
    expect(pool.list('chat1')).toMatchObject([
      { id, label: 'fuentes', status: 'en-marcha', owner: 'chat1', maxToolCalls: 25 },
    ]);
    // Otro dueño no lo ve: ni list ni get ni wait filtran que existe.
    expect(pool.list('chat2')).toEqual([]);
    expect(pool.get(id, 'chat2')).toBeUndefined();
    expect(pool.wait(id, 'chat2')).toBeUndefined();
    expect(pool.close(id, 'chat2').ok).toBe(false);

    gate.resolve();
    await expect(result).resolves.toMatchObject({ id, text: 'hecho', toolCalls: 3 });
    await expect(pool.wait(id, 'chat1')).resolves.toMatchObject({ text: 'hecho' });
    expect(finished).toEqual([`${id}:hecho`]);
    expect(pool.get(id, 'chat1')).toMatchObject({
      status: 'hecho',
      toolCalls: 3,
      resultExcerpt: 'hecho',
    });
    off();
  });

  it('poda los terminados viejos y nunca los vivos', async () => {
    const gate = deferred();
    const pool = new SubagentPool(
      {
        run: async ({ task }) => {
          if (task === 'larga') await gate.promise;
          return { text: task };
        },
      },
      { historyMax: 2, maxConcurrent: 3 },
    );
    const larga = pool.spawn({ task: 'larga' });
    for (const t of ['a', 'b', 'c']) await pool.run({ task: t });
    const ids = pool.list().map((e) => e.id);
    expect(ids).toContain(larga.id);
    expect(pool.list().filter((e) => e.status === 'hecho')).toHaveLength(2);
    gate.resolve();
    await larga.result;
  });

  it('un id del caller repetido o inválido no pisa el registro', async () => {
    const gate = deferred();
    const pool = new SubagentPool({
      run: async () => {
        await gate.promise;
        return { text: 'ok' };
      },
    });
    const first = pool.spawn({ task: 'uno', id: 'bg-1' });
    const dup = await pool.run({ task: 'dos', id: 'bg-1' });
    expect(dup.error).toMatch(/ya hay un subagente/i);
    const bad = await pool.run({ task: 'tres', id: 'con espacios!' });
    expect(bad.error).toMatch(/no valido/i);
    expect(pool.list()).toHaveLength(1);
    gate.resolve();
    await first.result;
  });
});

describe('close y send por id', () => {
  it('cerrar uno en cola: no llega a empezar y el de al lado sigue', async () => {
    const gate = deferred();
    const started: string[] = [];
    const pool = new SubagentPool(
      {
        run: async ({ task }) => {
          started.push(task);
          await gate.promise;
          return { text: task };
        },
      },
      { maxConcurrent: 1 },
    );
    const a = pool.spawn({ task: 'a' });
    const b = pool.spawn({ task: 'b' });
    await flush();
    expect(pool.list().map((e) => e.status)).toEqual(['en-marcha', 'en-cola']);
    expect(pool.close(b.id).ok).toBe(true);
    await expect(b.result).resolves.toMatchObject({ error: expect.stringMatching(/cerrado/i) });
    expect(pool.get(b.id)?.status).toBe('cancelado');
    gate.resolve();
    await expect(a.result).resolves.toMatchObject({ text: 'a' });
    expect(started).toEqual(['a']);
    expect(pool.close(a.id).ok).toBe(false); // ya terminó
  });

  it('cerrar uno en marcha lo corta sin esperar a que acabe', async () => {
    const pool = new SubagentPool({ run: async () => new Promise(() => {}) });
    const a = pool.spawn({ task: 'colgada' });
    await flush();
    expect(pool.close(a.id).ok).toBe(true);
    await expect(a.result).resolves.toMatchObject({ error: expect.stringMatching(/cerrado/i) });
  });

  it('send encola antes de arrancar y entrega al registrarse el canal; a un terminado, no', async () => {
    const gate = deferred();
    const steers: string[] = [];
    const deps: SubagentDeps = {
      run: async ({ budget }) => {
        (budget as SubagentBudget).registerSteer((m) => steers.push(m));
        await gate.promise;
        return { text: 'ok' };
      },
    };
    const pool = new SubagentPool(deps, { maxConcurrent: 1 });
    const blocker = pool.spawn({ task: 'bloquea' });
    const queued = pool.spawn({ task: 'espera' });
    await flush();
    // En cola: se encola; en marcha con canal: se entrega.
    expect(pool.send(queued.id, 'mira también X')).toEqual({ ok: true, delivered: false });
    expect(pool.send(blocker.id, 'prioriza Y')).toEqual({ ok: true, delivered: true });
    expect(steers).toEqual(['prioriza Y']);
    expect(pool.send(blocker.id, '   ').ok).toBe(false);
    expect(pool.send(blocker.id, 'x'.repeat(2001)).ok).toBe(false);
    gate.resolve();
    await blocker.result;
    await flush();
    expect(steers).toEqual(['prioriza Y', 'mira también X']);
    await queued.result;
    const late = pool.send(queued.id, 'tarde');
    expect(late.ok).toBe(false);
    expect(late.reason).toMatch(/ya termino/i);
  });

  it('la cola tiene tope: delegar de más se rechaza al momento, sin ejecutar', async () => {
    const gate = deferred();
    let calls = 0;
    const pool = new SubagentPool(
      {
        run: async () => {
          calls++;
          await gate.promise;
          return { text: 'ok' };
        },
      },
      { maxConcurrent: 1, maxQueued: 1 },
    );
    const a = pool.spawn({ task: 'a' });
    const b = pool.spawn({ task: 'b' });
    const c = await pool.run({ task: 'c' });
    expect(c.error).toMatch(/cola de subagentes llena/i);
    gate.resolve();
    await a.result;
    await b.result;
    expect(calls).toBe(2);
  });
});

describe('presupuesto y contexto por hijo', () => {
  it('maxToolCalls y timeout del hijo nunca superan los del pool', async () => {
    let seen: SubagentBudget | undefined;
    const pool = new SubagentPool(
      {
        run: async ({ budget }) => {
          seen = budget as SubagentBudget;
          return { text: 'ok', toolCalls: 4 };
        },
      },
      { maxToolCalls: 25 },
    );
    const over = await pool.run({ task: 'x', maxToolCalls: 3 });
    expect(seen?.maxToolCalls).toBe(3);
    expect(over.error).toMatch(/supero el limite de 3/i);
    await pool.run({ task: 'y', maxToolCalls: 999 });
    expect(seen?.maxToolCalls).toBe(25);
    const bad = await pool.run({ task: 'z', maxToolCalls: -1 });
    expect(bad.error).toMatch(/presupuesto/i);
  });

  it('contexto acotado llega al ejecutor; el exceso se recorta cabeza+cola con nota', async () => {
    let seenContexto: string | undefined;
    const pool = new SubagentPool({
      run: async (req) => {
        seenContexto = req.contexto;
        return { text: 'ok' };
      },
    });
    await pool.run({ task: 'x', contexto: 'hecho comprobado: 42' });
    expect(seenContexto).toBe('hecho comprobado: 42');
    // Contrato vigente: no se rechaza la delegación (costaba un turno de
    // reintento); se conserva cabeza y cola y la nota dice cuánto falta.
    const big = await pool.run({
      task: 'x',
      contexto: `INICIO ${'x'.repeat(6000)} FINAL`,
    });
    expect(big.error).toBeUndefined();
    expect(seenContexto?.length).toBeLessThanOrEqual(4000);
    expect(seenContexto).toContain('INICIO');
    expect(seenContexto).toContain('FINAL');
    expect(seenContexto).toMatch(/caracteres de contexto omitidos/);
  });
});

describe('tool delegate: acciones y presupuesto', () => {
  function toolWith(deps: SubagentDeps, owner = 'chat1') {
    const pool = new SubagentPool(deps);
    const tool = createDelegateTool(pool, () => 0, {
      parentTools: () => [],
      owner,
    });
    return { pool, tool };
  }

  it('presupuesto y contexto llegan al hijo y el handoff trae id y coste', async () => {
    let seenBudget: SubagentBudget | undefined;
    let seenContexto: string | undefined;
    const { tool } = toolWith({
      run: async (req) => {
        seenBudget = req.budget as SubagentBudget;
        seenContexto = req.contexto;
        return { text: 'resultado', toolCalls: 2 };
      },
    });
    const r = await tool.execute('t1', {
      task: 'fuentes A',
      etiqueta: 'A',
      contexto: 'precio ya comprobado: 10 €',
      presupuesto: 7,
    });
    expect(seenBudget?.maxToolCalls).toBe(7);
    expect(seenContexto).toBe('precio ya comprobado: 10 €');
    expect(r.content[0]?.type === 'text' ? r.content[0].text : '').toBe('resultado');
    expect(r.details).toMatchObject({ toolCalls: 2 });
    expect(r.details.id).toMatch(/^sub-/);
  });

  it('listar/enviar/cerrar por la tool, acotados al dueño', async () => {
    const gate = deferred();
    const steers: string[] = [];
    const { pool, tool } = toolWith({
      run: async ({ budget }) => {
        (budget as SubagentBudget).registerSteer((m) => steers.push(m));
        await gate.promise;
        return { text: 'ok' };
      },
    });
    const running = pool.spawn({ task: 'larga', label: 'larga', owner: 'chat1' });
    const ajeno = pool.spawn({ task: 'ajena', owner: 'chat2' });
    await flush();

    const list = await tool.execute('l1', { accion: 'listar' });
    const listText = list.content[0]?.type === 'text' ? list.content[0].text : '';
    expect(listText).toContain(running.id);
    expect(listText).not.toContain(ajeno.id);

    const sent = await tool.execute('s1', {
      accion: 'enviar',
      id: running.id,
      mensaje: 'prioriza precios',
    });
    expect(sent.content[0]?.type === 'text' ? sent.content[0].text : '').toMatch(/entregada/i);
    expect(steers).toEqual(['prioriza precios']);

    // Cerrar el ajeno desde este chat: como si no existiera.
    const denied = await tool.execute('c1', { accion: 'cerrar', id: ajeno.id });
    expect(denied.details.error).toMatch(/no hay ningun subagente/i);
    const closed = await tool.execute('c2', { accion: 'cerrar', id: running.id });
    expect(closed.details.error).toBeUndefined();
    await expect(running.result).resolves.toMatchObject({
      error: expect.stringMatching(/cerrado/i),
    });
    gate.resolve();
    await ajeno.result;
  });

  it('sin task ni accion, error claro; enviar sin id o mensaje, también', async () => {
    const { tool } = toolWith({ run: async () => ({ text: 'ok' }) });
    const empty = await tool.execute('e1', {});
    expect(empty.details.error).toMatch(/falta task/i);
    const noId = await tool.execute('e2', { accion: 'cerrar' });
    expect(noId.details.error).toMatch(/necesita el id/i);
    const noMsg = await tool.execute('e3', { accion: 'enviar', id: 'sub-1' });
    expect(noMsg.details.error).toMatch(/necesita mensaje/i);
  });

  it('segundo plano anuncia su id y queda en el registro al arrancar', async () => {
    const pool = new SubagentPool({ run: async () => ({ text: 'fondo ok' }) });
    let jobRun: ((signal: AbortSignal) => Promise<string>) | undefined;
    const tool = createDelegateTool(pool, () => 0, {
      parentTools: () => [],
      owner: 'chat1',
      background: (job) => {
        jobRun = job.run;
        return true;
      },
    });
    const r = await tool.execute('b1', { task: 'lectura larga', background: true });
    const text = r.content[0]?.type === 'text' ? r.content[0].text : '';
    expect(r.details.id).toMatch(/^bg-/);
    expect(text).toContain(r.details.id as string);
    const ctl = new AbortController();
    await expect(jobRun?.(ctl.signal)).resolves.toBe('fondo ok');
    expect(pool.get(r.details.id as string, 'chat1')?.status).toBe('hecho');
  });
});

describe('runner: contexto en el prompt y canal send', () => {
  it('el contexto va como material acotado y el steer llega marcado como del padre', async () => {
    let prompt = '';
    const steers: string[] = [];
    const gate = deferred();
    const deps = createSubagentDeps({
      parentTools: () => [],
      makeChild: async (spec) => ({
        run: async (p) => {
          prompt = p;
          void spec;
          await gate.promise;
          return { text: 'ok' };
        },
        abort: () => {},
        steer: (m) => steers.push(m),
      }),
    });
    const pool = new SubagentPool(deps);
    const { id, result } = pool.spawn({
      task: 'compara',
      contexto: 'precio ya comprobado: 10 €',
    });
    await flush();
    expect(pool.send(id, 'solo fuentes oficiales').ok).toBe(true);
    gate.resolve();
    await result;
    expect(prompt).toContain('Contexto acotado que te pasa quien te delega');
    expect(prompt).toContain('precio ya comprobado: 10 €');
    expect(steers[0]).toMatch(/agente que te delego/i);
    expect(steers[0]).toMatch(/no amplia tus permisos/i);
  });
});
