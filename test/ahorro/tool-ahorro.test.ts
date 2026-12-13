import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Signal } from '../../src/ahorro/detector.js';
import { lastScanAt } from '../../src/ahorro/escaner.js';
import {
  initAhorroStore,
  listSubscriptions,
  markBaseline,
  saveSignals,
  setSubscriptionState,
} from '../../src/ahorro/registro.js';
import { Gate } from '../../src/permissions.js';
import { ahorroTexto, createAhorroTool } from '../../src/tools/ahorro.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);
const cargo = (id: string, at: number, o: Partial<Signal> = {}): Signal => ({
  kind: 'charge',
  merchant: 'netflix.com',
  cents: 1299,
  period: 'mensual',
  at,
  msgId: id,
  descriptor: 'recibo',
  ...o,
});
function db() {
  const d = new DatabaseSync(':memory:');
  initAhorroStore(d);
  return d;
}
const texto = async (d: DatabaseSync, args: object, allowed = true) => {
  const t = createAhorroTool({ db: d, allowed: () => allowed });
  const r = await t.execute('1', args as never);
  return (r.content[0] as { text: string }).text;
};

describe('herramienta ahorro', () => {
  it('sin primera pasada lo dice y no inventa nada', async () => {
    expect(await texto(db(), {})).toMatch(/Todavía no he hecho la primera pasada/);
  });

  it('fuera del chat privado del dueño no enseña nada', async () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [cargo('a', T0), cargo('b', T0 + 30 * DAY), cargo('c', T0 + 60 * DAY)]);
    const t = await texto(d, {}, false);
    expect(t).toBe('El ahorro solo se consulta en el chat privado del dueño.');
    expect(t).not.toContain('netflix');
  });

  it('suscripciones: importe, periodo, coste al año y aviso de que sale del correo', async () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [cargo('a', T0), cargo('b', T0 + 30 * DAY), cargo('c', T0 + 60 * DAY)]);
    const t = await texto(d, { ver: 'suscripciones' });
    expect(t).toContain('netflix.com: 12,99 € mensual');
    expect(t).toContain('Al año (solo las de importe y periodo claros): 155,88 €.');
    expect(t).toMatch(/inferido del correo, no de tu banco/i);
  });

  it('una suscripción descartada no sale', async () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [cargo('a', T0), cargo('b', T0 + 30 * DAY), cargo('c', T0 + 60 * DAY)]);
    setSubscriptionState(d, 'netflix.com', 'descartada');
    expect(ahorroTexto(d, 'suscripciones')).toMatch(/No he detectado suscripciones/);
  });

  it('reembolsos: enseña el borrador sin destinatario y nada más', async () => {
    const d = db();
    markBaseline(d, T0);
    const h = 3_600_000;
    saveSignals(d, [
      cargo('a', T0, { period: null, merchant: 'tienda.com', cents: 4990 }),
      cargo('b', T0 + 5 * h, { period: null, merchant: 'tienda.com', cents: 4990 }),
    ]);
    const t = await texto(d, { ver: 'reembolsos' });
    expect(t).toContain('BORRADOR (no enviado)');
    expect(t).toContain('Destinatario: sin elegir');
    expect(t).toContain('49,90 €');
  });

  const baja = (id: string, at: number, o: Partial<Signal> = {}): Signal => ({
    kind: 'cancellation',
    merchant: 'netflix.com',
    cents: null,
    period: null,
    at,
    msgId: id,
    ...o,
  });
  const anuncio = (id: string, at: number, o: Partial<Signal> = {}): Signal => ({
    kind: 'refund',
    merchant: 'tienda.com',
    cents: 2000,
    period: null,
    at,
    msgId: id,
    refundDone: false,
    ...o,
  });
  const NOW = T0 + 100 * DAY;

  it('reembolsos: un cobro tras una baja sale como borrador sin destinatario', () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [baja('b', T0), cargo('c', T0 + 30 * DAY)]);
    const t = ahorroTexto(d, 'reembolsos', NOW);
    expect(t).toContain('BORRADOR (no enviado)');
    expect(t).toContain('Asunto: Cobro de 12,99 € después de la baja');
    expect(t).toContain('Destinatario: sin elegir');
    expect(t).not.toMatch(/No veo cargos repetidos/);
  });

  it('reembolsos: una devolución anunciada sin abono pasados 30 días sale como borrador', async () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [anuncio('a', T0)]);
    const t = ahorroTexto(d, 'reembolsos', NOW);
    expect(t).toContain('Asunto: Devolución de 20,00 € pendiente de abono');
    expect(t).toContain('Destinatario: sin elegir');
    expect(await texto(d, { ver: 'reembolsos' })).toContain('pendiente de abono');
    expect(ahorroTexto(d, 'reembolsos', T0 + 30 * DAY)).toMatch(
      /^No veo cargos repetidos sin abono, cobros tras una baja ni devoluciones sin abono en tu correo\.\n/,
    );
  });

  it('reembolsos: las tres clases salen juntas y la devolución usa el reloj real por defecto', () => {
    const d = db();
    markBaseline(d, T0);
    const h = 3_600_000;
    saveSignals(d, [
      cargo('a', T0, { period: null, merchant: 'tienda.com', cents: 4990 }),
      cargo('b', T0 + 5 * h, { period: null, merchant: 'tienda.com', cents: 4990 }),
      baja('x', T0),
      cargo('y', T0 + 30 * DAY),
      anuncio('z', T0, { merchant: 'otra.com' }),
    ]);
    const t = ahorroTexto(d, 'reembolsos');
    expect(t).toContain('49,90 €');
    expect(t).toContain('después de la baja');
    expect(t).toContain('pendiente de abono');
    expect(t.split('\n\n---\n\n')).toHaveLength(3);
  });

  it('reembolsos: un máximo de 5 borradores en total y el resto se cuenta', () => {
    const d = db();
    markBaseline(d, T0);
    const s: Signal[] = [];
    for (let i = 0; i < 4; i++) s.push(anuncio(`a${i}`, T0, { merchant: `tienda${i}.com` }));
    for (let i = 0; i < 3; i++) {
      s.push(baja(`b${i}`, T0, { merchant: `serv${i}.com` }));
      s.push(cargo(`c${i}`, T0 + 30 * DAY, { merchant: `serv${i}.com` }));
    }
    saveSignals(d, s);
    const t = ahorroTexto(d, 'reembolsos', NOW);
    expect(t.split('BORRADOR (no enviado)')).toHaveLength(6);
    expect(t).toContain('(+2 más)');
  });

  it('reembolsos: con 6 casos mixtos salen 5 en orden duplicados, bajas, devoluciones', () => {
    const d = db();
    markBaseline(d, T0);
    const h = 3_600_000;
    const s: Signal[] = [];
    for (const [i, m] of ['dupa.com', 'dupb.com'].entries()) {
      const at = T0 + i * DAY;
      s.push(cargo(`d${i}a`, at, { period: null, merchant: m, cents: 4990 }));
      s.push(cargo(`d${i}b`, at + 5 * h, { period: null, merchant: m, cents: 4990 }));
    }
    for (const [i, m] of ['baja1.com', 'baja2.com'].entries()) {
      s.push(baja(`x${i}`, T0 + i * DAY, { merchant: m }));
      s.push(cargo(`y${i}`, T0 + (30 + i) * DAY, { merchant: m }));
    }
    s.push(anuncio('v0', T0, { merchant: 'dev1.com' }));
    s.push(anuncio('v1', T0 + DAY, { merchant: 'dev2.com' }));
    saveSignals(d, s);
    const t = ahorroTexto(d, 'reembolsos', NOW);
    const pos = (m: string) => t.indexOf(`reclamación a ${m}`);
    const orden = ['dupa.com', 'dupb.com', 'baja1.com', 'baja2.com', 'dev1.com'].map(pos);
    expect(orden.every((p) => p >= 0)).toBe(true);
    expect([...orden].sort((a, b) => a - b)).toEqual(orden);
    expect(pos('dev2.com')).toBe(-1);
    expect(t).toContain('(+1 más)');
  });

  it('reembolsos sin casos lo dice', async () => {
    const d = db();
    markBaseline(d, T0);
    expect(await texto(d, { ver: 'reembolsos' })).toMatch(/No veo cargos repetidos/);
  });

  it('la herramienta no escribe: la base queda igual tras consultarla', async () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [cargo('a', T0), cargo('b', T0 + 30 * DAY), cargo('c', T0 + 60 * DAY)]);
    const dump = () =>
      JSON.stringify([
        d.prepare('SELECT * FROM ahorro_signals').all(),
        d.prepare('SELECT * FROM ahorro_subs').all(),
        d.prepare('SELECT * FROM ahorro_settings').all(),
      ]);
    const antes = dump();
    await texto(d, {});
    await texto(d, { ver: 'reembolsos' });
    expect(dump()).toBe(antes);
  });

  it('la herramienta no escribe tampoco al proponer bajas y devoluciones', async () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [baja('b', T0), cargo('c', T0 + 30 * DAY), anuncio('z', T0)]);
    const dump = () => JSON.stringify(d.prepare('SELECT * FROM ahorro_signals').all());
    const antes = dump();
    expect(await texto(d, { ver: 'reembolsos' })).toContain('BORRADOR');
    expect(dump()).toBe(antes);
  });

  it('sin argumentos enseña las suscripciones, no los reembolsos', async () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [cargo('a', T0), cargo('b', T0 + 30 * DAY), cargo('c', T0 + 60 * DAY)]);
    expect(await texto(d, {})).toBe(await texto(d, { ver: 'suscripciones' }));
    expect(await texto(d, {})).toContain('netflix.com');
  });

  it('el coste al año usa 52 semanas, 12 meses y 1 año', async () => {
    const d = db();
    markBaseline(d, T0);
    const sig: Signal[] = [];
    const sub = (
      m: string,
      period: 'semanal' | 'mensual' | 'anual',
      cents: number,
      gap: number,
    ) => {
      for (let i = 0; i < 3; i++) {
        sig.push(cargo(`${m}${i}`, T0 + i * gap * DAY, { merchant: m, period, cents }));
      }
    };
    sub('a.com', 'semanal', 100, 7);
    sub('b.com', 'mensual', 1000, 30);
    sub('c.com', 'anual', 10000, 365);
    saveSignals(d, sig);
    const t = await texto(d, {});
    // 100*52 + 1000*12 + 10000 = 27200 céntimos
    expect(t).toContain('Al año (solo las de importe y periodo claros): 272,00 €.');
  });

  it('una fecha de renovación que dice el correo no se llama estimada; la calculada sí', async () => {
    const d = db();
    markBaseline(d, T0);
    saveSignals(d, [
      cargo('a', T0),
      cargo('b', T0 + 30 * DAY),
      cargo('c', T0 + 60 * DAY),
      cargo('r', T0 + 61 * DAY, { kind: 'renewal_notice', renewsAt: T0 + 90 * DAY }),
    ]);
    const t = await texto(d, {});
    expect(t).toContain('próximo 05/04/2026');
    expect(t).not.toContain('(estimado)');
    const d2 = db();
    markBaseline(d2, T0);
    saveSignals(d2, [cargo('a', T0), cargo('b', T0 + 30 * DAY), cargo('c', T0 + 60 * DAY)]);
    expect(await texto(d2, {})).toContain('(estimado)');
  });

  it('con justo 5 casos no dice «más»', async () => {
    const d = db();
    markBaseline(d, T0);
    const sig: Signal[] = [];
    for (let i = 0; i < 5; i++) {
      const m = `tienda${i}.com`;
      sig.push(cargo(`a${i}`, T0, { period: null, merchant: m, cents: 4990 }));
      sig.push(cargo(`b${i}`, T0 + 3_600_000, { period: null, merchant: m, cents: 4990 }));
    }
    saveSignals(d, sig);
    const t = await texto(d, { ver: 'reembolsos' });
    expect(t.match(/BORRADOR \(no enviado\)/g)).toHaveLength(5);
    expect(t).not.toMatch(/más\)/);
  });

  it('la Gate lo trata como lectura, con cualquier argumento', () => {
    for (const ver of [undefined, 'suscripciones', 'reembolsos']) {
      expect(new Gate().classifyEffect({ tool: 'ahorro', args: { ver }, actor: 'test' })).toBe(
        'lee',
      );
    }
  });

  it('con más de 5 casos de reembolso enseña 5 y cuenta el resto', async () => {
    const d = db();
    markBaseline(d, T0);
    const h = 3_600_000;
    const sig: Signal[] = [];
    for (let i = 0; i < 7; i++) {
      const m = `tienda${i}.com`;
      sig.push(cargo(`a${i}`, T0, { period: null, merchant: m, cents: 4990 }));
      sig.push(cargo(`b${i}`, T0 + h, { period: null, merchant: m, cents: 4990 }));
    }
    saveSignals(d, sig);
    const t = await texto(d, { ver: 'reembolsos' });
    expect(t.match(/BORRADOR \(no enviado\)/g)).toHaveLength(5);
    expect(t).toContain('(+2 más)');
  });

  it('una suscripción sin fecha de próximo cargo no muestra «próximo» ni una fecha inventada', async () => {
    const d = db();
    markBaseline(d, T0);
    // Un aviso con fecha ANTERIOR al último cargo no vale como próxima renovación: sin fecha.
    saveSignals(d, [
      cargo('n', T0, { kind: 'renewal_notice', renewsAt: T0 + 5 * DAY }),
      cargo('x', T0 + 10 * DAY, { cents: null }),
    ]);
    const subs = listSubscriptions(d);
    expect(subs).toHaveLength(1);
    expect(subs[0]?.nextEstimatedAt).toBeNull();
    const t = await texto(d, {});
    expect(t).toContain('netflix.com: 12,99 € mensual');
    expect(t).not.toMatch(/próximo/);
    expect(t).not.toMatch(/1970|01\/01\/19/);
  });

  it('con la base fijada y sin ninguna pasada dice «Última pasada: ninguna»', async () => {
    const d = db();
    markBaseline(d, T0);
    expect(lastScanAt(d)).toBeNull();
    expect(await texto(d, {})).toContain('Última pasada: ninguna.');
    expect(await texto(d, { ver: 'reembolsos' })).toContain('Última pasada: ninguna.');
  });

  it('con una pasada hecha dice su fecha', async () => {
    const d = db();
    markBaseline(d, T0);
    d.prepare('INSERT OR REPLACE INTO ahorro_settings (key, value) VALUES (?, ?)').run(
      'ahorro_last_scan_at',
      String(Date.UTC(2026, 2, 7)),
    );
    expect(await texto(d, {})).toContain('Última pasada: 07/03/2026.');
  });
});

describe('cableado en cli.ts (guardas de texto)', () => {
  const cli = readFileSync(new URL('../../src/cli.ts', import.meta.url), 'utf8');
  const threadToolsSrc = readFileSync(
    new URL('../../src/daemon/thread-tools.ts', import.meta.url),
    'utf8',
  );
  it('la herramienta ahorro solo responde al dueño en su chat privado', () => {
    expect(threadToolsSrc).toMatch(
      /createAhorroTool\(\{\s*db: memoryDb,\s*allowed: \(\) => isOwnerDm\(inboundFor\(thread\), vigilanteOwnerId\),\s*scan: \(\) => scanMail\(memoryDb, ahorroFuenteCorreo\),\s*\}\)/,
    );
  });
  it('el escaneo periódico solo corre con PA_AHORRO_ESCANEO, cada 6 h, sobre la fuente IMAP', () => {
    expect(cli).toMatch(/enabled: \(\) => envSwitchOn\('PA_AHORRO_ESCANEO'\)/);
    expect(cli).toMatch(/const ahorroFuenteCorreo = imapMailSource\(\);/);
    expect(cli).toMatch(/source: ahorroFuenteCorreo/);
    expect(cli).toMatch(/ahorroEscaneo\.tick\(\)[^\n]*\n?[^\n]*6 \* 60 \* 60 \* 1000/);
  });
  it('el vigilante propone las suscripciones nuevas con el mismo interruptor y fuente', () => {
    expect(cli).toMatch(/ahorroMail: ahorroFuenteCorreo,/);
    expect(cli).toMatch(/ahorroEnabled: \(\) => envSwitchOn\('PA_AHORRO_ESCANEO'\)/);
  });
});
