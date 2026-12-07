import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { detectSignal, groupSubscriptions, type Signal } from '../../src/ahorro/detector.js';
import { type MailSource, scanMail } from '../../src/ahorro/escaner.js';
import { redactarPropuesta } from '../../src/ahorro/propuesta.js';
import { initAhorroStore } from '../../src/ahorro/registro.js';
import type { MailMessage } from '../../src/mail/types.js';

/**
 * Invariantes del carril de ahorro, con entradas generadas (PRNG con semilla: cada fallo
 * se reproduce con el mismo número de caso). No hay fast-check en el repo.
 */
function rng(seed: number): () => number {
  // mulberry32: las primeras salidas ya están bien repartidas aunque las semillas sean seguidas.
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 2 ** 32;
  };
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
const int = (r: () => number, n: number) => Math.floor(r() * n);
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);

// ───────────────────────── 1. sanitizador ─────────────────────────
const LABELS = ['evil', 'cancela-ya', 'banco', 'x9', 'pagos', 'a'];
const TLDS = ['example', 'com', 'es', 'co.uk', 'io'];
const DOTS = [
  '.',
  ' . ',
  '[.]',
  '(.)',
  '&#46;',
  '&#x2e;',
  '&period;',
  '[dot]',
  '(dot)',
  '{dot}',
  '[ DOT ]',
  '( Dot )',
  '\u200b.',
  '\uFF0E',
  ' .',
  '\u00a0.\u00a0',
];
// Solo invisibles: un espacio suelto tras el punto («a. io») no es enlazable, es una frase.
const SEPS = ['', '\u0007', '\u200b'];
// Con esquema o email el host va pegado: un espacio corta el enlace.
const DOTS_PEGADOS = DOTS.filter((d) => !/\s/.test(d.replace('\u200b', '')));
const PATHS = ['', '/cancel', '/baja?x=1', '/a/b/c'];
const FILLER = [
  'Cancela',
  'antes',
  'del',
  'dia',
  '5',
  'o',
  'pagaras',
  'cuota',
  'Total',
  '9,99',
  '€',
];

function genLink(r: () => number): string {
  const kind = int(r, 7);
  const host = (dots: readonly string[] = DOTS) =>
    `${pick(r, LABELS)}${pick(r, SEPS)}${pick(r, dots)}${pick(r, SEPS)}${pick(r, TLDS)}`;
  const path = pick(r, PATHS);
  let s: string;
  if (kind === 0)
    s = `${pick(r, ['http', 'https', 'ftp', 'sftp', 'ws', 'hxxp', 'hXXps'])}://${host(DOTS_PEGADOS)}${path}`;
  else if (kind === 1)
    s = `${pick(r, ['mailto', 'javascript', 'tel', 'data'])}:${pick(r, LABELS)}${path}`;
  else if (kind === 2) s = `${pick(r, LABELS)}@${host(DOTS_PEGADOS)}`;
  else if (kind === 3) s = `${host()}${path}`;
  else if (kind === 4) s = `${int(r, 223) + 1}.${int(r, 256)}.${int(r, 256)}.${int(r, 256)}${path}`;
  else if (kind === 5)
    s = `${r() < 0.5 ? '[' : ''}2001:db8::${(int(r, 65535) + 1).toString(16)}${r() < 0.5 ? ']' : ''}${path}`;
  else s = `www.${host(DOTS_PEGADOS)}${path}`;
  return r() < 0.4 ? s.toUpperCase() : s;
}

const LEAK = [
  /:\/\//,
  /@/,
  /\//,
  /[a-z0-9]\s?\.\s?[a-z]{2,}/i,
  /\b(?:mailto|javascript|tel|data|ftp|http|https)\s*:/i,
  /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/,
  /::/,
  /[[\]]/,
];

function leak(line: string): string | null {
  const stripped = line.replaceAll('[enlace quitado]', '');
  for (const re of LEAK) if (re.test(stripped)) return String(re);
  return null;
}

describe('invariante: el sanitizador no deja salir esquema, email, IP ni dominio', () => {
  const N = 400;
  it(`${N} entradas generadas (enlaces ofuscados entre palabras normales)`, () => {
    const bad: string[] = [];
    for (let i = 0; i < N; i++) {
      const r = rng(1000 + i);
      const words: string[] = [];
      const links: string[] = [];
      const n = 3 + int(r, 6);
      for (let k = 0; k < n; k++) {
        if (r() < 0.4) {
          const l = genLink(r);
          links.push(l);
          words.push(l);
        } else words.push(pick(r, FILLER));
      }
      if (links.length === 0) continue;
      const text = words.join(' ');
      const out = redactarPropuesta({
        sub: {
          merchant: 'netflix.com',
          cents: 1299,
          period: 'mensual',
          confidence: 'alta',
          charges: 3,
          lastAt: T0,
          nextEstimatedAt: T0 + 30 * DAY,
          estimated: true,
        },
        motivo: 'sin_uso',
        condiciones: [text],
      });
      const line = out.split('\n').find((l) => l.startsWith('- ')) ?? '';
      const why = leak(line);
      if (why) bad.push(`caso ${i} (${why}): ${JSON.stringify(text)} -> ${JSON.stringify(line)}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it('texto sin enlaces pasa intacto (palabras, importes y fechas)', () => {
    for (let i = 0; i < 100; i++) {
      const r = rng(5000 + i);
      const text = Array.from({ length: 3 + int(r, 6) }, () => pick(r, FILLER)).join(' ');
      const out = redactarPropuesta({
        sub: {
          merchant: 'netflix.com',
          cents: 1299,
          period: 'mensual',
          confidence: 'alta',
          charges: 3,
          lastAt: T0,
          nextEstimatedAt: T0 + 30 * DAY,
          estimated: true,
        },
        motivo: 'sin_uso',
        condiciones: [text],
      });
      expect(out).toContain(`- ${text}`);
    }
  });
});

// ───────────────────────── 2. agrupación ─────────────────────────
const neutral = (id: string, at: number, card: string, subject = 'Cobro realizado'): Signal =>
  detectSignal({
    id,
    from: 'Pagos <no-reply@billing.example>',
    to: ['yo@example.com'],
    subject,
    text: `Hemos cobrado 9,99 EUR en tu tarjeta terminada en ${card}.`,
    at,
    seen: true,
    folder: 'INBOX',
  }) as Signal;

describe('invariante: descriptores fuertes distintos no se agrupan', () => {
  it('N cargos mensuales del mismo importe, todos con tarjeta distinta -> ninguna suscripción', () => {
    for (let i = 0; i < 100; i++) {
      const r = rng(9000 + i);
      const n = 2 + int(r, 6);
      const cards = new Set<string>();
      while (cards.size < n) cards.add(String(1000 + int(r, 9000)));
      const sigs = [...cards].map((c, k) => neutral(`s${k}`, T0 + k * 30 * DAY, c));
      expect(groupSubscriptions(sigs), `caso ${i}`).toEqual([]);
    }
  });

  it('un grupo nunca tiene más cargos que el mayor número de cargos con el mismo descriptor', () => {
    for (let i = 0; i < 150; i++) {
      const r = rng(12_000 + i);
      const cards = ['1111', '2222', '3333'];
      const n = 2 + int(r, 9);
      const per = new Map<string, number>();
      const sigs: Signal[] = [];
      for (let k = 0; k < n; k++) {
        const c = pick(r, cards);
        per.set(c, (per.get(c) ?? 0) + 1);
        sigs.push(neutral(`g${k}`, T0 + k * 30 * DAY, c));
      }
      const max = Math.max(...per.values());
      for (const s of groupSubscriptions(sigs)) {
        expect(s.charges, `caso ${i}`).toBeLessThanOrEqual(max);
        expect(s.confidence, `caso ${i}`).toBe('baja');
      }
    }
  });

  it('sin dato fuerte, menos de 3 cargos neutros nunca dan suscripción', () => {
    for (let i = 0; i < 60; i++) {
      const n = 1 + (i % 2);
      const sigs = Array.from({ length: n }, (_, k) =>
        detectSignal({
          id: `w${i}-${k}`,
          from: 'Pagos <no-reply@billing.example>',
          to: ['yo@example.com'],
          subject: 'Cobro realizado',
          text: 'Hemos cobrado 9,99 EUR en tu tarjeta.',
          at: T0 + k * 30 * DAY,
          seen: true,
          folder: 'INBOX',
        }),
      ) as Signal[];
      expect(groupSubscriptions(sigs), `caso ${i}`).toEqual([]);
    }
  });
});

// ───────────────────────── 3. escáner ─────────────────────────
function source(all: MailMessage[]): MailSource {
  return {
    async fetchSince(since) {
      return all.filter((m) => since === null || m.at >= since);
    },
  };
}

describe('invariante: el escáner no pierde ningún mensaje (tope de 2000 con hasMore)', () => {
  const sizes = [0, 1, 1999, 2000, 2001, 2500, 4001, 5000];
  for (const n of sizes) {
    for (const ties of [false, true]) {
      it(`${n} correos${ties ? ' con marcas de tiempo repetidas' : ''}: repitiendo pasadas se registran todos`, async () => {
        const r = rng(n * 7 + (ties ? 1 : 0));
        const msgs: MailMessage[] = Array.from({ length: n }, (_, i) => ({
          id: `m${i}`,
          from: `Tienda${i} <a@tienda${i}.com>`,
          to: ['yo@example.com'],
          subject: 'Recibo de tu suscripción',
          text: 'Te hemos cobrado 5,00 € de tu suscripción mensual.',
          at: T0 + (ties ? int(r, 50) : i) * 1000,
          seen: true,
          folder: 'INBOX',
        }));
        // IMAP no garantiza el orden.
        msgs.sort(() => r() - 0.5);
        const db = new DatabaseSync(':memory:');
        initAhorroStore(db);
        const src = source(msgs);
        let passes = 0;
        let more = true;
        while (more && passes < 20) {
          const res = await scanMail(db, src, T0 + 400 * DAY + passes);
          expect(res.scanned).toBeLessThanOrEqual(2000);
          more = res.hasMore;
          passes++;
        }
        expect(more, 'terminó').toBe(false);
        expect(passes).toBeLessThanOrEqual(Math.max(1, Math.ceil(n / 2000)) + 1);
        const total = db.prepare('SELECT COUNT(*) AS n FROM ahorro_signals').get() as { n: number };
        expect(total.n).toBe(n);
      }, 60_000);
    }
  }
});

describe('invariante: más de 2000 correos con la MISMA marca de tiempo tampoco se pierden', () => {
  for (const n of [2501, 4001, 4501, 6001])
    it(`${n} correos con el mismo \`at\``, async () => {
      const msgs: MailMessage[] = Array.from({ length: n }, (_, i) => ({
        id: `t${i}`,
        from: `Tienda${i} <a@tienda${i}.com>`,
        to: ['yo@example.com'],
        subject: 'Recibo de tu suscripción',
        text: 'Te hemos cobrado 5,00 € de tu suscripción mensual.',
        at: T0,
        seen: true,
        folder: 'INBOX',
      }));
      const db = new DatabaseSync(':memory:');
      initAhorroStore(db);
      const src = source(msgs);
      let more = true;
      let passes = 0;
      while (more && passes < 20) {
        more = (await scanMail(db, src, T0 + 400 * DAY + passes)).hasMore;
        passes++;
      }
      const total = db.prepare('SELECT COUNT(*) AS n FROM ahorro_signals').get() as { n: number };
      expect({ more, total: total.n }).toEqual({ more: false, total: n });
    }, 60_000);
});
