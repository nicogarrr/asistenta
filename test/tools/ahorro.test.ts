import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Signal } from '../../src/ahorro/detector.js';
import { type MailSource, type ScanResult, scanMail } from '../../src/ahorro/escaner.js';
import { markBaseline, saveSignals } from '../../src/ahorro/registro.js';
import type { MailMessage } from '../../src/mail/types.js';
import { Gate } from '../../src/permissions.js';
import { createAhorroTool } from '../../src/tools/ahorro.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 3, 15, 10, 0);

const textOf = (r: { content: { type: string; text?: string }[] }): string =>
  r.content.map((c) => c.text ?? '').join('');

const senales: Signal[] = [
  {
    kind: 'charge',
    merchant: 'netflix.com',
    cents: 1299,
    period: 'mensual',
    at: NOW - 60 * DAY,
    msgId: 'n1',
  },
  {
    kind: 'charge',
    merchant: 'netflix.com',
    cents: 1299,
    period: 'mensual',
    at: NOW - 30 * DAY,
    msgId: 'n2',
  },
  {
    kind: 'charge',
    merchant: 'hbo.com',
    cents: 899,
    period: 'mensual',
    at: NOW - 30 * DAY,
    msgId: 'h1',
  },
];

function tool(opts: { allowed?: boolean; scan?: () => Promise<ScanResult> } = {}) {
  const db = new DatabaseSync(':memory:');
  markBaseline(db, NOW - 90 * DAY);
  saveSignals(db, senales, NOW);
  return {
    db,
    tool: createAhorroTool({
      db,
      allowed: () => opts.allowed ?? true,
      now: () => NOW,
      ...(opts.scan ? { scan: opts.scan } : {}),
    }),
  };
}

describe('tool ahorro: acciones de seguimiento y extracto', () => {
  it('listar: suscripciones con importe, periodo, coste al año y nota de que es del correo', async () => {
    const { tool: t } = tool();
    const out = textOf(await t.execute('1', {}));
    expect(out).toContain('netflix.com: 12,99 € mensual');
    expect(out).toContain('hbo.com: 8,99 € mensual');
    expect(out).toContain('Al año (solo las de importe y periodo claros): 263,76 €.');
    expect(out).toContain('inferido del correo, no de tu banco');
  });

  it('listar sin suscripciones lo dice y no inventa', async () => {
    const db = new DatabaseSync(':memory:');
    markBaseline(db, NOW);
    const t = createAhorroTool({ db, allowed: () => true, now: () => NOW });
    expect(textOf(await t.execute('1', {}))).toContain('No he detectado suscripciones');
  });

  it('descartar y en_uso marcan el seguimiento y no se vuelven a listar', async () => {
    const { tool: t } = tool();
    expect(textOf(await t.execute('1', { accion: 'descartar', comercio: 'hbo.com' }))).toContain(
      'queda descartada',
    );
    const out = textOf(await t.execute('1', {}));
    expect(out).not.toContain('hbo.com');
    expect(out).toContain('netflix.com');
    expect(textOf(await t.execute('1', { accion: 'en_uso', comercio: 'netflix.com' }))).toContain(
      'queda marcada en uso',
    );
  });

  it('descartar un comercio desconocido lo dice y enseña los conocidos', async () => {
    const { tool: t } = tool();
    const out = textOf(await t.execute('1', { accion: 'descartar', comercio: 'nope.com' }));
    expect(out).toContain('No conozco «nope.com»');
    expect(out).toContain('netflix.com');
  });

  it('extracto: lee un CSV, guarda las señales y resume sin adivinar', async () => {
    const { db, tool: t } = tool();
    const csv = [
      'Fecha;Concepto;Importe',
      '01/02/2026;SPOTIFY PREMIUM; -10,99',
      '01/03/2026;SPOTIFY PREMIUM; -10,99',
      '01/04/2026;SPOTIFY PREMIUM; -10,99',
      '02/04/2026;NOMINA EMPRESA; 1500,00',
      '03/04/2026;SIN IMPORTE; xx',
    ].join('\n');
    const out = textOf(await t.execute('1', { accion: 'extracto', csv }));
    expect(out).toContain('5 filas, 3 cargos o reembolsos, 3 señales nuevas');
    expect(out).toContain('Descartadas 1 filas');
    expect(out).toContain('Ignoradas 1 (ingresos o a cero)');
    expect(out).toContain('Suscripciones detectadas ahora: 3');
    expect(db.prepare('SELECT COUNT(*) AS n FROM ahorro_signals').get()).toEqual({ n: 6 });
  });

  it('extracto con cabecera desconocida lo dice, sin guardar nada', async () => {
    const { db, tool: t } = tool();
    const out = textOf(await t.execute('1', { accion: 'extracto', csv: 'a;b;c\n1;2;3' }));
    expect(out).toContain('cabecera no reconocida');
    expect(db.prepare('SELECT COUNT(*) AS n FROM ahorro_signals').get()).toEqual({ n: 3 });
  });

  it('escanear: usa el mismo escaneo del vigilante y dice las nuevas', async () => {
    const mail: MailMessage[] = [
      {
        id: 'd1',
        from: 'Disney <a@disney.com>',
        to: ['yo@example.com'],
        subject: 'Recibo de tu suscripción',
        text: 'Te hemos cobrado 5,99 € de tu suscripción mensual.',
        at: NOW - 30 * DAY,
        seen: true,
        folder: 'INBOX',
      },
      {
        id: 'd2',
        from: 'Disney <a@disney.com>',
        to: ['yo@example.com'],
        subject: 'Recibo de tu suscripción',
        text: 'Te hemos cobrado 5,99 € de tu suscripción mensual.',
        at: NOW,
        seen: true,
        folder: 'INBOX',
      },
    ];
    const src: MailSource = {
      async fetchSince(since) {
        return mail.filter((m) => since === null || m.at >= since);
      },
    };
    const db = new DatabaseSync(':memory:');
    const t = createAhorroTool({
      db,
      allowed: () => true,
      now: () => NOW,
      scan: () => scanMail(db, src, NOW),
    });
    const out = textOf(await t.execute('1', { accion: 'escanear' }));
    expect(out).toContain('Primera pasada');
    expect(out).toContain('2 señales');
  });

  it('escanear sin lector lo dice', async () => {
    const { tool: t } = tool();
    expect(textOf(await t.execute('1', { accion: 'escanear' }))).toContain('no está disponible');
  });

  it('fuera del DM del dueño no dice nada', async () => {
    const { tool: t } = tool({ allowed: false });
    expect(textOf(await t.execute('1', {}))).toContain(
      'El ahorro solo se consulta en el chat privado del dueño.',
    );
  });

  it('la Gate lo trata como lectura al listar y como escritura local al resto', () => {
    const gate = new Gate();
    expect(gate.classifyEffect({ tool: 'ahorro', args: {}, actor: 'test' })).toBe('lee');
    expect(gate.classifyEffect({ tool: 'ahorro', args: { accion: 'listar' }, actor: 'test' })).toBe(
      'lee',
    );
    expect(
      gate.classifyEffect({ tool: 'ahorro', args: { ver: 'reembolsos' }, actor: 'test' }),
    ).toBe('lee');
    expect(
      gate.classifyEffect({ tool: 'ahorro', args: { accion: 'descartar' }, actor: 'test' }),
    ).toBe('escribe-local');
    expect(
      gate.classifyEffect({ tool: 'ahorro', args: { accion: 'extracto' }, actor: 'test' }),
    ).toBe('escribe-local');
    expect(
      gate.classifyEffect({ tool: 'ahorro', args: { accion: 'escanear' }, actor: 'test' }),
    ).toBe('escribe-local');
  });
});
