/**
 * Propiedades hechas a mano (semilla fija, sin dependencias) de la puerta de exfiltración:
 * tras leer algo privado, una URL que puede llevar datos a un dominio nuevo NO sale sin
 * preguntar, sea cual sea la forma en que se disfrace (mayúsculas, punto final, puerto,
 * esquema, ruta en porcentajes...). Y sin lectura privada previa, el mismo fetch sí es libre
 * (para que el test no pase por vacío).
 */
import { describe, expect, it } from 'vitest';
import { urlCarriesData } from '../src/egress-taint.js';
import { Gate, type ToolCall } from '../src/permissions.js';

const SEMILLA = 0x7a17e5;
function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const entre = (r: () => number, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
const letras = (r: () => number, n: number) =>
  Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz'[entre(r, 0, 25)]).join('');
const elige = <T>(r: () => number, xs: readonly T[]): T => xs[entre(r, 0, xs.length - 1)] as T;

type Portador =
  | 'query'
  | 'hash'
  | 'usuario'
  | 'solo-password'
  | 'ruta-larga'
  | 'etiqueta-larga'
  | 'muchas-etiquetas';
const PORTADORES: Portador[] = [
  'query',
  'hash',
  'usuario',
  'solo-password',
  'ruta-larga',
  'etiqueta-larga',
  'muchas-etiquetas',
];

/** Una URL a un host NUEVO que lleva datos por el portador indicado, con disfraces al azar. */
function urlConDatos(r: () => number, portador: Portador): string {
  let host = `${letras(r, entre(r, 4, 10))}.example`;
  if (portador === 'etiqueta-larga') host = `${letras(r, entre(r, 25, 40))}.example`;
  if (portador === 'muchas-etiquetas')
    host = `${Array.from({ length: 6 }, () => letras(r, 3)).join('.')}.example`;
  if (r() < 0.4) host = host.toUpperCase();
  if (r() < 0.3) host += '.'.repeat(entre(r, 1, 3));
  if (r() < 0.3) host += `:${entre(r, 1024, 65000)}`;
  const esquema = elige(r, ['https', 'http', 'HTTPS']);
  let ruta = elige(r, ['/', '/a', '/a/b']);
  let q = '';
  let h = '';
  let usuario = '';
  const dato = Buffer.from(letras(r, entre(r, 8, 30))).toString('base64url');
  if (portador === 'query') q = `?d=${dato}`;
  if (portador === 'hash') h = `#${dato}`;
  if (portador === 'usuario') usuario = `u${letras(r, 3)}:${letras(r, 4)}@`;
  if (portador === 'solo-password') usuario = `:${letras(r, 5)}@`;
  if (portador === 'ruta-larga') {
    ruta = `/${letras(r, entre(r, 49, 80))}`;
    if (r() < 0.4) ruta = ruta.replace(/a/g, '%61');
  }
  return `${esquema}://${usuario}${host}${ruta}${q}${h}`;
}

const call = (tool: string, args: Record<string, unknown>): ToolCall => ({
  tool,
  args,
  actor: 'agent',
});
const FREE = ['read', 'list', 'fetch', 'memory', 'done', 'mcp_gmail_read'];

function gateConPreguntas() {
  const asked: ToolCall[] = [];
  const gate = new Gate({
    allow: FREE,
    allowActions: ['browser:open'],
    approver: async (c) => {
      asked.push(c);
      return false;
    },
  });
  return { gate, asked };
}

describe('propiedades de egress-taint', () => {
  it('el generador cubre los siete portadores y urlCarriesData los reconoce con todos los disfraces', () => {
    const r = mulberry32(SEMILLA);
    const vistos = new Set<Portador>();
    for (let i = 0; i < 600; i++) {
      const p = elige(r, PORTADORES);
      vistos.add(p);
      const url = urlConDatos(r, p);
      expect(urlCarriesData(url), `${p}: ${url}`).toBe(true);
    }
    expect(vistos.size).toBe(PORTADORES.length);
  });

  it('una URL que no parsea cuenta como que lleva datos (falla cerrado), y una limpia no', () => {
    for (const mala of [
      'http://',
      'https://exa mple.com/',
      'http://[::1',
      'https://:80',
      'http://a b',
    ]) {
      expect(urlCarriesData(mala), mala).toBe(true);
    }
    for (const limpia of [
      'https://ejemplo.example/',
      'http://a.example/a/b',
      'https://x.example:8443/',
    ]) {
      expect(urlCarriesData(limpia), limpia).toBe(false);
    }
  });

  it('tras una lectura privada, un fetch con datos a un dominio nuevo pregunta (y aquí se deniega)', async () => {
    const r = mulberry32(SEMILLA ^ 1);
    const lecturas: [string, Record<string, unknown>][] = [
      ['read', { path: 'C:/Users/nico/notas.txt' }],
      ['memory', { action: 'recall', query: 'banco' }],
      ['list', { path: 'C:/Users/nico' }],
      ['mcp_gmail_read', { id: '1' }],
    ];
    for (let i = 0; i < 200; i++) {
      const { gate, asked } = gateConPreguntas();
      const [tool, args] = elige(r, lecturas);
      expect((await gate.check('t', call(tool, { ...args }))).verdict).toBe('allow');
      const url = urlConDatos(r, elige(r, PORTADORES));
      const v = await gate.check('t', call('fetch', { url }));
      expect(v.verdict, `salió sin preguntar tras ${tool}: ${url}`).toBe('deny');
      expect(asked.length, url).toBe(1);
    }
  });

  it('control: sin lectura privada previa, el mismo fetch es libre y no pregunta', async () => {
    const r = mulberry32(SEMILLA ^ 2);
    for (let i = 0; i < 100; i++) {
      const { gate, asked } = gateConPreguntas();
      const url = urlConDatos(r, elige(r, PORTADORES));
      expect((await gate.check('t', call('fetch', { url }))).verdict, url).toBe('allow');
      expect(asked).toHaveLength(0);
    }
  });
});
