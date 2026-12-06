import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { composeDailyBriefing } from '../src/briefing-daily.js';
import { commandFromCallback } from '../src/channels/telegram-shared.js';
import {
  noticiasOrden,
  SILENCIAR_EN,
  TemasStore,
  tarjetasDeTemas,
  temaKey,
  temasFeedbackBotones,
  temasOrdenados,
} from '../src/noticias-temas.js';

/**
 * «Temas curados por el pulgar» (estilo ChatGPT Pulse): bajo cada tema del resumen hay
 * 👍/👎. Con 👍 un tema pasa por delante; con dos 👎 deja de entrar hasta un 👍.
 */
const NOW = Date.parse('2026-11-05T07:00:00Z');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const file = () => {
  const d = mkdtempSync(join(tmpdir(), 'temas-fb-'));
  dirs.push(d);
  return join(d, 'temas.json');
};
const TEMAS = ['Sporting', 'F1', 'Rust', 'Bolsa'];
const keyOf = (t: string) => temaKey(t);

describe('temaKey', () => {
  it('8 hex, estable y sin tildes ni mayúsculas', () => {
    expect(temaKey('Sporting')).toMatch(/^[0-9a-f]{8}$/);
    expect(temaKey('Fórmula 1')).toBe(temaKey('formula 1'));
    expect(temaKey('Sporting')).not.toBe(temaKey('F1'));
  });
});

describe('votos en TemasStore', () => {
  it('👎 baja, dos 👎 silencian, 👍 a un silenciado lo recupera desde cero', () => {
    const s = new TemasStore(file());
    expect(s.vote(keyOf('F1'), -1, TEMAS)).toMatchObject({ tema: 'F1', net: -1, muted: false });
    expect(s.muted('F1')).toBe(false);
    expect(s.vote(keyOf('F1'), -1, TEMAS)).toMatchObject({ net: SILENCIAR_EN, muted: true });
    expect(s.muted('F1')).toBe(true);
    expect(s.vote(keyOf('F1'), 1, TEMAS)).toMatchObject({ net: 0, muted: false });
    expect(s.net('F1')).toBe(0);
  });

  it('el saldo se acota a ±3', () => {
    const s = new TemasStore(file());
    for (let i = 0; i < 9; i++) s.vote(keyOf('Rust'), 1, TEMAS);
    expect(s.net('Rust')).toBe(3);
    for (let i = 0; i < 2; i++) s.vote(keyOf('Bolsa'), -1, TEMAS);
    s.vote(keyOf('Bolsa'), -1, TEMAS); // ya silenciado: sigue -2 o menos, nunca pasa de -3
    expect(s.net('Bolsa')).toBeGreaterThanOrEqual(-3);
  });

  it('una clave de un tema que ya no sigue devuelve null y no guarda nada', () => {
    const f = file();
    const s = new TemasStore(f);
    expect(s.vote('deadbeef', 1, TEMAS)).toBeNull();
    expect(new TemasStore(f).net('Sporting')).toBe(0);
  });

  it('persiste entre arranques', () => {
    const f = file();
    new TemasStore(f).vote(keyOf('Rust'), 1, TEMAS);
    expect(new TemasStore(f).net('Rust')).toBe(1);
  });

  it('un fichero con votos corruptos no rompe: se ignoran claves raras y valores no enteros', () => {
    const f = file();
    writeFileSync(
      f,
      JSON.stringify({
        temas: ['Rust'],
        vistos: [],
        votos: { [keyOf('Rust')]: 2, zzzz: 1, [keyOf('F1')]: 1.5, [keyOf('Bolsa')]: 99 },
      }),
    );
    const s = new TemasStore(f);
    expect(s.net('Rust')).toBe(2);
    expect(s.net('F1')).toBe(0);
    expect(s.net('Bolsa')).toBe(3);
    // Al volver a guardar, lo corrupto no se arrastra al fichero.
    s.vote(keyOf('Rust'), 1, TEMAS);
    const saved = JSON.parse(readFileSync(f, 'utf8')) as { votos: Record<string, number> };
    expect(Object.keys(saved.votos).sort()).toEqual([keyOf('Rust'), keyOf('Bolsa')].sort());
    writeFileSync(f, JSON.stringify({ temas: [], vistos: [], votos: [1, 2] }));
    expect(new TemasStore(f).net('Rust')).toBe(0);
  });

  it('un fichero de antes (sin votos) sigue cargando', () => {
    const f = file();
    writeFileSync(f, JSON.stringify({ temas: ['Rust'], vistos: ['https://a'] }));
    const s = new TemasStore(f);
    expect(s.list()).toEqual(['Rust']);
    expect(s.seen('https://a')).toBe(true);
  });

  it('volver a pedir el tema («sígueme…») borra el descarte', () => {
    const s = new TemasStore(file());
    s.add('Rust');
    s.vote(keyOf('Rust'), -1, s.list());
    s.vote(keyOf('Rust'), -1, s.list());
    expect(s.muted('Rust')).toBe(true);
    expect(s.add('rust')).toBeNull();
    expect(s.muted('Rust')).toBe(false);
  });

  it('un tema del perfil (no está en la lista) descartado y pedido luego con «sígueme» se recupera', () => {
    const s = new TemasStore(file());
    s.vote(keyOf('Sporting'), -1, TEMAS);
    s.vote(keyOf('Sporting'), -1, TEMAS);
    expect(s.list()).toEqual([]);
    expect(s.muted('Sporting')).toBe(true);
    expect(s.add('Sporting')).toBeNull();
    expect(s.muted('Sporting')).toBe(false);
  });

  it('guarda los votos en disco como JSON válido con la clave, no con el nombre', () => {
    const f = file();
    new TemasStore(f).vote(keyOf('Rust'), 1, TEMAS);
    const raw = JSON.parse(readFileSync(f, 'utf8')) as { votos: Record<string, number> };
    expect(raw.votos).toEqual({ [keyOf('Rust')]: 1 });
  });
});

describe('temasOrdenados', () => {
  it('quita los silenciados y pone antes los de más 👍; empate = orden de la lista', () => {
    const s = new TemasStore(file());
    s.vote(keyOf('Rust'), 1, TEMAS);
    s.vote(keyOf('Rust'), 1, TEMAS);
    s.vote(keyOf('F1'), -1, TEMAS);
    s.vote(keyOf('F1'), -1, TEMAS);
    s.vote(keyOf('Bolsa'), 1, TEMAS);
    expect(temasOrdenados(TEMAS, s)).toEqual(['Rust', 'Bolsa', 'Sporting']);
  });

  it('con un store sin votos (los de antes) devuelve la lista tal cual', () => {
    expect(temasOrdenados(TEMAS, {})).toEqual(TEMAS);
  });
});

describe('tarjetasDeTemas con pulgares', () => {
  const feed = (tema: string) =>
    `<?xml version="1.0"?><rss><channel>${[1]
      .map(
        () =>
          `<item><title>Noticia de ${tema} - Fuente</title><link>https://n.example/${encodeURIComponent(tema)}</link><pubDate>Thu, 05 Nov 2026 06:00:00 GMT</pubDate><source url="https://x">Fuente</source></item>`,
      )
      .join('')}</channel></rss>`;

  it('un tema con 👍 entra aunque sea el 4.º; uno silenciado ni se consulta', async () => {
    const s = new TemasStore(file());
    s.vote(keyOf('Bolsa'), 1, TEMAS);
    s.vote(keyOf('F1'), -1, TEMAS);
    s.vote(keyOf('F1'), -1, TEMAS);
    const pedidos: string[] = [];
    const cards = await tarjetasDeTemas(
      TEMAS,
      async (url) => {
        pedidos.push(decodeURIComponent(url));
        const tema = TEMAS.find((t) => decodeURIComponent(url).includes(t)) ?? '?';
        return feed(tema);
      },
      s,
      NOW,
    );
    expect(cards.map((c) => c.tema).sort()).toEqual(['Bolsa', 'Rust', 'Sporting']);
    expect(pedidos.some((u) => u.includes('F1'))).toBe(false);
  });

  it('sin votos todo sigue como antes: los 3 primeros', async () => {
    const cards = await tarjetasDeTemas(
      TEMAS,
      async (url) => feed(TEMAS.find((t) => decodeURIComponent(url).includes(t)) ?? '?'),
      new TemasStore(file()),
      NOW,
    );
    expect(cards.map((c) => c.tema)).toEqual(['Sporting', 'F1', 'Rust']);
  });
});

describe('botones 👍/👎 del resumen', () => {
  const cards = [
    { tema: 'Sporting', titulo: 'a', url: 'https://n.example/a', fuente: 'Marca' },
    { tema: 'Sporting', titulo: 'b', url: 'https://n.example/b' },
    { tema: 'Fórmula 1', titulo: 'c', url: 'https://n.example/c' },
  ];

  it('un par por tema (sin repetir) y cada acción es una orden válida con su clave', () => {
    const b = temasFeedbackBotones(cards);
    expect(b.map((x) => x.label)).toEqual([
      '👍 Sporting',
      '👎 Sporting',
      '👍 Fórmula 1',
      '👎 Fórmula 1',
    ]);
    expect(commandFromCallback(b[0]?.action ?? '')).toBe(`/noticias mas ${temaKey('Sporting')}`);
    expect(commandFromCallback(b[1]?.action ?? '')).toBe(`/noticias menos ${temaKey('Sporting')}`);
    for (const x of b) expect(Buffer.byteLength(x.action)).toBeLessThanOrEqual(64);
  });

  it('un tema con nombre larguísimo recorta la etiqueta y mantiene la acción', () => {
    const b = temasFeedbackBotones([
      { tema: 'x'.repeat(60), titulo: 't', url: 'https://n.example/z' },
    ]);
    expect(b).toHaveLength(2);
    expect(Array.from(b[0]?.label ?? '').length).toBeLessThanOrEqual(40);
  });

  it('sin tarjetas no hay botones', () => {
    expect(temasFeedbackBotones([])).toEqual([]);
  });

  it('el resumen manda primero los 👍/👎 y después los enlaces', async () => {
    const composed = await composeDailyBriefing({
      enabled: () => true,
      now: () => new Date(NOW),
      lastSent: () => 0,
      markSent: () => {},
      owner: () => '1',
      send: async () => true,
      temas: async () => cards,
    });
    const actions = (composed.buttons ?? []).map((b) => b.action);
    expect(actions.slice(0, 4).every((a) => a.startsWith('cmd:noticias '))).toBe(true);
    expect(actions.slice(4).every((a) => a.startsWith('url:'))).toBe(true);
    expect(actions.length).toBe(4 + 3);
  });
});

describe('comando de botón', () => {
  it('solo mas|menos con clave de 8 hex entra por botón; lo demás no', () => {
    expect(commandFromCallback('cmd:noticias mas deadbeef')).toBe('/noticias mas deadbeef');
    expect(commandFromCallback('cmd:noticias borrar deadbeef')).toBeUndefined();
    expect(commandFromCallback('cmd:noticias mas')).toBeUndefined();
  });
});

describe('noticiasOrden (lo que contesta /noticias)', () => {
  it('👍, 👎 y silenciado dicen cada uno lo suyo y cambian el saldo', () => {
    const s = new TemasStore(file());
    const k = keyOf('Rust');
    expect(noticiasOrden(`mas ${k}`, s, TEMAS)).toBe('👍 Vale, más de «Rust».');
    expect(s.net('Rust')).toBe(1);
    expect(noticiasOrden(`menos ${k}`, s, TEMAS)).toContain('Anotado: menos de «Rust»');
    expect(noticiasOrden(`menos ${k}`, s, TEMAS)).toContain('Anotado');
    expect(noticiasOrden(`menos ${k}`, s, TEMAS)).toContain('fuera del resumen');
    expect(s.muted('Rust')).toBe(true);
  });

  it('un tema que ya no sigue o una orden mal formada no tocan nada', () => {
    const s = new TemasStore(file());
    expect(noticiasOrden('mas deadbeef', s, TEMAS)).toBe('Ese tema ya no lo sigo.');
    for (const bad of [
      '',
      'mas',
      'borrar deadbeef',
      `mas ${keyOf('Rust')} extra`,
      'mas XYZ12345',
    ]) {
      expect(noticiasOrden(bad, s, TEMAS)).toContain('botones');
    }
    expect(s.net('Rust')).toBe(0);
  });
});
