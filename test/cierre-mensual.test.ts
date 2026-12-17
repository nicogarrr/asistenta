import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  _resetCierreMensualForTests,
  agregarMes,
  type CierreMensualDeps,
  cierreMensualTexto,
  construirCierre,
  dedupCobros,
  isCierreMensualDue,
  leerCobrosCierre,
  mesAnterior,
  mesCerrado,
  runCierreMensualIfDue,
} from '../src/cierre-mensual.js';
import type { MailMessage } from '../src/mail/types.js';
import { ingestCharges } from '../src/ojo-charges.js';
import { type Cobro, gastosPaginaTexto } from '../src/tools/gastos.js';

const TZ = 'Europe/Madrid';
// 1 nov 2026, 09:00 Madrid: el mes cerrado es octubre de 2026.
const NOW = Date.UTC(2026, 10, 1, 8, 0);
const H = 3_600_000;

const cobro = (sender: string, cents: number, at: number, extra: Partial<Cobro> = {}): Cobro => ({
  sender,
  cents,
  at,
  ...extra,
});

/** Octubre con gasto normal y septiembre con menos, para comparar. */
const base: Cobro[] = [
  cobro('amazon.es', 3000, Date.UTC(2026, 9, 5, 10, 0)),
  cobro('netflix.com', 1299, Date.UTC(2026, 9, 10, 10, 0)),
  cobro('iberdrola.es', 6450, Date.UTC(2026, 9, 15, 10, 0)),
  cobro('amazon.es', 2000, Date.UTC(2026, 8, 5, 10, 0)),
  cobro('netflix.com', 1299, Date.UTC(2026, 8, 10, 10, 0)),
];

const mail = (id: string, subject: string, text: string, at: number, from?: string): MailMessage =>
  ({ id, from: from ?? 'Tienda <pedidos@tienda.es>', subject, text, at }) as unknown as MailMessage;

describe('cierre mensual: meses y agregación', () => {
  it('el mes cerrado es el anterior y enero cierra diciembre', () => {
    expect(mesCerrado(NOW, TZ)).toBe('2026-10');
    expect(mesAnterior('2026-01')).toBe('2025-12');
    expect(mesAnterior('2026-10')).toBe('2026-09');
  });

  it('mes con 0 cargos: total 0 y texto que lo dice, con la etiqueta de inferido', () => {
    const cierre = construirCierre([], NOW, TZ);
    expect(cierre.mes.totalCents).toBe(0);
    expect(cierre.mes.n).toBe(0);
    expect(cierre.hayNovedad).toBe(false);
    const t = cierreMensualTexto(cierre, TZ);
    expect(t).toContain('sin cobros apuntados');
    expect(t).toContain('Inferido de tus correos de cobro, no del banco');
  });

  it('total y top comercios del mes cerrado, comparación con el anterior', () => {
    const cierre = construirCierre(base, NOW, TZ);
    expect(cierre.ym).toBe('2026-10');
    expect(cierre.mes.totalCents).toBe(3000 + 1299 + 6450);
    expect(cierre.mes.n).toBe(3);
    expect(cierre.mes.porComercio[0]).toEqual({ comercio: 'iberdrola.es', cents: 6450, n: 1 });
    expect(cierre.previo.totalCents).toBe(2000 + 1299);
    expect(cierre.deltaCents).toBe(10749 - 3299);
    expect(cierre.deltaPct).toBeCloseTo(225.8, 1);
    const t = cierreMensualTexto(cierre, TZ);
    expect(t).toContain('Cierre de octubre de 2026: 107,49 € en 3 cobros');
    expect(t).toContain('iberdrola.es 64,50 €');
    expect(t).toContain('no del banco');
  });

  it('un duplicado en 48 h cuenta una sola vez (mismo comercio, importe y asunto)', () => {
    const sk = 'recibo del pedido correa charge';
    const cobros = [
      cobro('tienda.es', 2499, Date.UTC(2026, 9, 20, 10, 0), { subjectKey: sk }),
      cobro('tienda.es', 2499, Date.UTC(2026, 9, 20, 12, 0), {
        subjectKey: sk,
        reason: 'repetido',
      }),
      cobro('tienda.es', 2499, Date.UTC(2026, 9, 25, 10, 0), { subjectKey: sk }),
    ];
    expect(dedupCobros(cobros).length).toBe(2); // el del día 25 es otro pedido
    const mes = agregarMes(cobros, '2026-10', TZ);
    expect(mes.totalCents).toBe(2499 * 2);
    expect(mes.n).toBe(2);
    // El repetido sí sale como cargo raro, aunque no sume dos veces.
    expect(mes.raros.map((r) => r.reason)).toContain('repetido');
  });

  it('sin asunto no se quita nada: dos cobros iguales no son afirmablemente el mismo', () => {
    const cobros = [
      cobro('tienda.es', 2499, Date.UTC(2026, 9, 20, 10, 0)),
      cobro('tienda.es', 2499, Date.UTC(2026, 9, 20, 12, 0)),
    ];
    expect(dedupCobros(cobros).length).toBe(2);
  });

  it('una subida frente a la mediana sale como cargo raro del mes', () => {
    const db = new DatabaseSync(':memory:');
    const t0 = Date.UTC(2026, 8, 1, 10, 0); // 1 sep 2026
    // Siembra + 3 cargos normales de 10 € (sep), luego uno de 20 € (> 1,5× mediana).
    ingestCharges(db, [mail('s0', 'Recibo', 'Importe: 10,00 €', t0 - 400 * H)], t0);
    const normales = [1, 15, 30].map((d, i) =>
      mail(`n${i}`, 'Recibo mensual', 'Importe: 10,00 €', Date.UTC(2026, 8, d, 10, 0)),
    );
    ingestCharges(db, normales, Date.UTC(2026, 9, 2, 10, 0));
    ingestCharges(
      db,
      [mail('s1', 'Recibo mensual', 'Importe: 20,00 €', Date.UTC(2026, 9, 12, 10, 0))],
      Date.UTC(2026, 9, 13, 10, 0),
    );
    const cobros = leerCobrosCierre(db, NOW);
    const mes = agregarMes(cobros, '2026-10', TZ);
    expect(mes.raros.map((r) => r.reason)).toContain('subida');
    const cierre = construirCierre(cobros, NOW, TZ);
    expect(cierre.hayNovedad).toBe(true);
    const t = cierreMensualTexto(cierre, TZ);
    expect(t).toContain('Cargos raros');
    expect(t).toContain('1,5 veces lo habitual');
  });

  it('un cargo ambiguo (dos importes) no entra en la tabla y no cuenta', () => {
    const db = new DatabaseSync(':memory:');
    ingestCharges(
      db,
      [
        mail('a1', 'Recibo', 'Importe: 10,00 € y 5,00 € de envío', Date.UTC(2026, 9, 12, 10, 0)),
        mail('a2', 'Recibo', 'Importe: 12,00 $', Date.UTC(2026, 9, 13, 10, 0)),
      ],
      Date.UTC(2026, 9, 14, 10, 0),
    );
    expect(leerCobrosCierre(db, NOW)).toEqual([]);
    expect(construirCierre(leerCobrosCierre(db, NOW), NOW, TZ).mes.totalCents).toBe(0);
  });

  it('sin novedad sale una sola línea (no el informe entero)', () => {
    const cobros = [
      cobro('netflix.com', 1299, Date.UTC(2026, 9, 10, 10, 0)),
      cobro('netflix.com', 1299, Date.UTC(2026, 8, 10, 10, 0)),
    ];
    const cierre = construirCierre(cobros, NOW, TZ);
    expect(cierre.hayNovedad).toBe(false);
    const t = cierreMensualTexto(cierre, TZ);
    expect(t.split('\n')).toHaveLength(1);
    expect(t).toContain('Cierre de octubre de 2026: 12,99 € en 1 cobro');
    expect(t).toContain('Sin cargos raros ni subidas');
  });

  it('el cierre nunca afirma un hecho bancario', () => {
    const variantes = [
      construirCierre([], NOW, TZ),
      construirCierre(base, NOW, TZ),
      construirCierre([cobro('netflix.com', 1299, Date.UTC(2026, 9, 10, 10, 0))], NOW, TZ),
    ];
    for (const c of variantes) {
      const t = cierreMensualTexto(c, TZ);
      expect(t).toContain('Inferido de tus correos de cobro, no del banco');
      expect(t).not.toMatch(/tu banco (dice|cobró|registra)|según el banco|extracto bancario/i);
    }
  });
});

describe('cierre mensual: ritmo (una vez al mes, sin duplicados)', () => {
  it('toca el día 1 a las 08:00 si nunca se envió', () => {
    expect(isCierreMensualDue(new Date(Date.UTC(2026, 10, 1, 8, 0)), 0, TZ)).toBe(true);
  });

  it('antes de las 08:00 no toca (el mes acaba de cerrar; que lleguen los últimos correos)', () => {
    expect(isCierreMensualDue(new Date(Date.UTC(2026, 10, 1, 6, 0)), 0, TZ)).toBe(false);
  });

  it('no se repite en el mismo mes aunque reinicie el daemon', () => {
    const enviadoEl1 = Date.UTC(2026, 10, 1, 8, 5);
    expect(isCierreMensualDue(new Date(Date.UTC(2026, 10, 1, 9, 0)), enviadoEl1, TZ)).toBe(false);
    expect(isCierreMensualDue(new Date(Date.UTC(2026, 10, 20, 9, 0)), enviadoEl1, TZ)).toBe(false);
  });

  it('si el PC estaba apagado el día 1, sale al arrancar otro día del mes', () => {
    const enviadoEnOctubre = Date.UTC(2026, 9, 1, 8, 0);
    expect(isCierreMensualDue(new Date(Date.UTC(2026, 10, 3, 9, 30)), enviadoEnOctubre, TZ)).toBe(
      true,
    );
  });

  it('el runner manda una vez, marca enviado y la segunda vez no toca', async () => {
    _resetCierreMensualForTests();
    let lastSent = 0;
    const sent: string[] = [];
    const deps: CierreMensualDeps = {
      enabled: () => true,
      now: () => new Date(NOW),
      lastSent: () => lastSent,
      markSent: (at) => {
        lastSent = at;
      },
      owner: () => 'chat-dueno',
      send: async (_chat, text) => {
        sent.push(text);
        return true;
      },
      leerCobros: () => base,
      timeZone: () => TZ,
    };
    expect((await runCierreMensualIfDue(deps)).status).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Cierre de octubre de 2026');
    expect(lastSent).toBe(NOW);
    expect((await runCierreMensualIfDue(deps)).status).toBe('not-due');
    expect(sent).toHaveLength(1);
    _resetCierreMensualForTests();
  });

  it('si el envío falla no se marca y se reintenta en el siguiente tick', async () => {
    _resetCierreMensualForTests();
    let lastSent = 0;
    let tries = 0;
    const deps: CierreMensualDeps = {
      enabled: () => true,
      now: () => new Date(NOW),
      lastSent: () => lastSent,
      markSent: (at) => {
        lastSent = at;
      },
      owner: () => 'chat-dueno',
      send: async () => {
        tries++;
        return false;
      },
      leerCobros: () => base,
      timeZone: () => TZ,
    };
    expect((await runCierreMensualIfDue(deps)).status).toBe('send-failed');
    expect(lastSent).toBe(0);
    expect((await runCierreMensualIfDue(deps)).status).toBe('send-failed');
    expect(tries).toBe(2);
    _resetCierreMensualForTests();
  });

  it('apagado o sin dueño verificado no manda nada', async () => {
    _resetCierreMensualForTests();
    const depsBase: CierreMensualDeps = {
      enabled: () => true,
      now: () => new Date(NOW),
      lastSent: () => 0,
      markSent: () => {},
      owner: () => 'chat-dueno',
      send: async () => true,
      leerCobros: () => base,
      timeZone: () => TZ,
    };
    expect((await runCierreMensualIfDue({ ...depsBase, enabled: () => false })).status).toBe(
      'disabled',
    );
    expect((await runCierreMensualIfDue({ ...depsBase, owner: () => null })).status).toBe(
      'no-owner',
    );
    _resetCierreMensualForTests();
  });
});

describe('cierre mensual: tarjeta en «Mis gastos»', () => {
  it('la página lleva el cierre del mes anterior con total, comparación y top', () => {
    const t = gastosPaginaTexto(base, { now: NOW, timeZone: TZ });
    expect(t).toContain('## Cierre de oct 2026');
    expect(t).toContain('Total: 107,49 € en 3 cobros (+225,8 %)');
    expect(t).toContain('Dónde más: iberdrola.es 64,50 €');
    // Sin la hora de ahora: no se reescribe sin cobros nuevos.
    expect(gastosPaginaTexto(base, { now: NOW + H, timeZone: TZ })).toBe(t);
  });

  it('el duplicado no infla el total de la tarjeta', () => {
    const sk = 'recibo del pedido correa charge';
    const cobros = [
      cobro('tienda.es', 2499, Date.UTC(2026, 9, 20, 10, 0), { subjectKey: sk }),
      cobro('tienda.es', 2499, Date.UTC(2026, 9, 20, 12, 0), {
        subjectKey: sk,
        reason: 'repetido',
      }),
    ];
    const t = gastosPaginaTexto(cobros, { now: NOW, timeZone: TZ });
    expect(t).toContain('Total: 24,99 € en 1 cobro');
  });

  it('sin cobros en el mes cerrado lo dice', () => {
    const soloEsteMes = [cobro('netflix.com', 1299, Date.UTC(2026, 10, 2, 10, 0))];
    expect(gastosPaginaTexto(soloEsteMes, { now: NOW, timeZone: TZ })).toContain(
      'En oct 2026 no hay cobros apuntados.',
    );
  });
});
