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
  it('la herramienta ahorro solo responde al dueño en su chat privado', () => {
    expect(cli).toMatch(
      /createAhorroTool\(\{\s*db: memoryDb,\s*allowed: \(\) => isOwnerDm\(inboundFor\(thread\), vigilanteOwnerId\),\s*\}\)/,
    );
  });
  it('el escaneo periódico solo corre con PA_AHORRO_ESCANEO, cada 6 h, sobre la fuente IMAP', () => {
    expect(cli).toMatch(/enabled: \(\) => envSwitchOn\('PA_AHORRO_ESCANEO'\)/);
    expect(cli).toMatch(/source: imapMailSource\(\)/);
    expect(cli).toMatch(/ahorroEscaneo\.tick\(\)[^\n]*\n?[^\n]*6 \* 60 \* 60 \* 1000/);
  });
});
