/**
 * Frente proactividad: compromisos rastreados con actividad y avisos
 * anti-spam tras flag+árbitro, actividad de objetivos, vista unificada de
 * programados/hooks.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/log.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

import { GoalStore } from '../src/goals/store.js';
import { saludProgramados, textoProgramados } from '../src/proactividad/programados.js';
import { enviarAvisosCompromisos } from '../src/seguimiento/avisos.js';
import { CompromisoStore } from '../src/seguimiento/compromisos.js';
import { createCompromisosTool } from '../src/tools/compromisos.js';

const dirs: string[] = [];
function newDb(): DatabaseSync {
  const dir = mkdtempSync(join(tmpdir(), 'pa-proact-'));
  dirs.push(dir);
  return new DatabaseSync(join(dir, 't.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SCOPE = 'telegram:test:1#main';

describe('compromisos', () => {
  it('apunta, deduplica al re-apuntar y cierra solo con evidencia', () => {
    const store = new CompromisoStore({ db: newDb() });
    const a = store.apuntar({
      scope: SCOPE,
      tipo: 'reserva',
      titulo: 'Hotel en Gijón',
      venceAt: '2026-12-20T10:00:00Z',
    });
    expect(a.existia).toBe(false);
    const b = store.apuntar({
      scope: SCOPE,
      tipo: 'reserva',
      titulo: 'hotel en gijon',
      venceAt: '2026-12-21T10:00:00Z',
    });
    expect(b.existia).toBe(true);
    expect(b.compromiso.id).toBe(a.compromiso.id);
    expect(store.list(SCOPE)).toHaveLength(1);
    expect(() => store.cerrar(a.compromiso.id, '  ')).toThrow(/motivo/);
    store.anotar(a.compromiso.id, 'Confirmada por correo.');
    const cerrado = store.cerrar(a.compromiso.id, 'Estancia hecha.');
    expect(cerrado.estado).toBe('cerrado');
    expect(
      store
        .actividad(a.compromiso.id)
        .map((f) => f.texto)
        .join(' '),
    ).toMatch(/Confirmada/);
    // Re-apuntar un cerrado no lo resucita en silencio; reabrir sí, con motivo.
    expect(() =>
      store.apuntar({ scope: SCOPE, tipo: 'reserva', titulo: 'Hotel en Gijón' }),
    ).toThrow(/reábrelo/i);
    expect(store.reabrir(a.compromiso.id, 'Nueva estancia.').estado).toBe('abierto');
  });

  it('avisos: solo vencidos/próximos, escalado y tope; marcar solo tras envío', () => {
    const store = new CompromisoStore({ db: newDb() });
    const now = new Date('2026-12-12T12:00:00Z');
    const vencido = store.apuntar({
      scope: SCOPE,
      tipo: 'entrega',
      titulo: 'Paquete A',
      venceAt: '2026-12-11T12:00:00Z',
    }).compromiso;
    store.apuntar({
      scope: SCOPE,
      tipo: 'reserva',
      titulo: 'Lejano',
      venceAt: '2026-12-30T12:00:00Z',
    });
    store.apuntar({ scope: SCOPE, tipo: 'otro', titulo: 'Sin fecha' });
    expect(store.avisosDebidos(SCOPE, now).map((c) => c.titulo)).toEqual(['Paquete A']);
    // Sin marcar, sigue debido (un envío fallido no consume el aviso).
    expect(store.avisosDebidos(SCOPE, now)).toHaveLength(1);
    store.marcarAvisado(vencido.id, now);
    expect(store.avisosDebidos(SCOPE, new Date(now.getTime() + 12 * 3600_000))).toHaveLength(0);
    expect(store.avisosDebidos(SCOPE, new Date(now.getTime() + 25 * 3600_000))).toHaveLength(1);
  });

  it('envío: flag apagado o sin árbitro no sale nada; con ambos, digest y marca', async () => {
    const store = new CompromisoStore({ db: newDb() });
    store.apuntar({
      scope: SCOPE,
      tipo: 'entrega',
      titulo: 'Paquete B',
      venceAt: '2026-12-11T12:00:00Z',
    });
    const send = vi.fn(async () => true);
    const now = new Date('2026-12-12T12:00:00Z');
    expect(
      (await enviarAvisosCompromisos({ store, scope: SCOPE, send, env: {}, now })).motivo,
    ).toBe('flag-apagado');
    expect(
      (
        await enviarAvisosCompromisos({
          store,
          scope: SCOPE,
          send,
          env: { PA_COMPROMISOS_AVISOS: '1' },
          now,
        })
      ).motivo,
    ).toBe('sin-arbitro');
    expect(send).not.toHaveBeenCalled();
    const reserva = { confirmar: vi.fn(), liberar: vi.fn() };
    const arbitro = { intentar: vi.fn(() => ({ permitido: true as const, reserva })) };
    const r = await enviarAvisosCompromisos({
      store,
      scope: SCOPE,
      send,
      arbitro,
      env: { PA_COMPROMISOS_AVISOS: '1' },
      now,
    });
    expect(r).toEqual({ enviados: 1, motivo: 'enviado' });
    expect(arbitro.intentar).toHaveBeenCalledWith(
      expect.objectContaining({ carril: 'compromisos', prioridad: 'alta' }),
    );
    expect(reserva.confirmar).toHaveBeenCalled();
    expect(store.avisosDebidos(SCOPE, now)).toHaveLength(0);
  });

  it('herramienta: ámbito fijado y id corto', async () => {
    const db = newDb();
    const tool = createCompromisosTool({ db, scopeOf: () => SCOPE });
    const out = await tool.execute('t', {
      action: 'apuntar',
      tipo: 'reserva',
      titulo: 'Tren a Madrid',
      vence: '2026-12-20T09:00:00',
    });
    expect(out.isError).toBeFalsy();
    const lista = await tool.execute('t', { action: 'listar' });
    expect(JSON.stringify(lista.content)).toMatch(/Tren a Madrid/);
    const otro = createCompromisosTool({ db, scopeOf: () => 'telegram:test:2#main' });
    expect(JSON.stringify((await otro.execute('t', { action: 'listar' })).content)).toMatch(
      /No hay compromisos/,
    );
  });
});

describe('actividad de objetivos', () => {
  it('registra transiciones, pasos y notas en orden', () => {
    const goals = new GoalStore({ db: newDb() });
    const g = goals.propose({
      scope: SCOPE,
      title: 'Meta',
      verbatim: 'hazlo',
      plan: [{ text: 'uno', done: false }],
      cadence: '20 * * * *',
    });
    goals.activate(g.id, null);
    goals.updatePlan(g.id, [{ text: 'uno', done: true, note: 'ok' }]);
    goals.anotarActividad(g.id, 'Nota del tick.');
    goals.pause(g.id);
    const textos = goals
      .actividad(g.id)
      .map((f) => f.texto)
      .reverse();
    expect(textos.join(' | ')).toMatch(
      /Propuesto.*Activado.*Paso 1 hecho.*Nota del tick.*Pausado/s,
    );
  });
});

describe('programados y disparadores', () => {
  it('propone espaciar la racha sin cambios y marca atrasados, sin aplicar nada', () => {
    const now = new Date('2026-12-12T12:00:00Z');
    const salud = saludProgramados(
      [
        {
          tipo: 'rutina',
          nombre: 'resumen',
          cuando: '0 9 * * *',
          activo: true,
          proximaAt: '2026-12-13T09:00:00Z',
          despertares: { trabajo: 0, sinCambios: 9, fallo: 0 },
        },
        {
          tipo: 'disparador',
          nombre: 'correo renfe',
          cuando: 'correo de renfe',
          activo: true,
          proximaAt: null,
        },
        {
          tipo: 'objetivo',
          nombre: 'meta x',
          cuando: '20 * * * *',
          activo: true,
          proximaAt: '2026-12-12T10:00:00Z',
        },
      ],
      now,
    );
    expect(salud[0]?.propuesta).toMatch(/espaciarlo o apagarlo/);
    expect(salud[1]?.propuesta).toBeNull();
    expect(salud[2]?.atrasado).toBe(true);
    expect(textoProgramados([], now)).toMatch(/No hay nada programado/);
  });
});

