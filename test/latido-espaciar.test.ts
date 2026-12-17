// biome-ignore assist/source/organizeImports: orden de carga exigido - fija PA_STATE_DIR antes de que paths.ts lo capture
import { FACTORY_TEST_STATE_DIR } from './factory-test-env.js';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Latidos, latidoStopRequest } from '../src/daemon/latido.js';

const tmp = (p: string) => mkdtempSync(join(FACTORY_TEST_STATE_DIR, p));

function setup(replies: string[], every = 10) {
  const sent: string[] = [];
  const waits: number[] = [];
  let now = 1_000_000;
  let i = 0;
  const dir = tmp('lat-esp-');
  const mkLatidos = () =>
    new Latidos({
      run: async () => replies[i++] ?? 'SIN_CAMBIOS',
      send: async (_c, t) => {
        sent.push(t);
      },
      isBusy: () => false,
      now: () => now,
      file: join(dir, 'latidos.json'),
      later: (_fn, ms) => {
        waits.push(ms);
        return { cancel: () => {} };
      },
    });
  const l = mkLatidos();
  const item = l.start('telegram:1', '1', 'mira si vuelve internet', every, 12);
  if (typeof item === 'string') throw new Error(item);
  return {
    l,
    id: item.id,
    sent,
    waits,
    mkLatidos,
    advance: (ms: number) => {
      now += ms;
    },
    everyMin: () => l.list('telegram:1')[0]?.everyMin,
  };
}
const quiet = (n: number) => Array.from({ length: n }, () => 'SIN_CAMBIOS');
const proposals = (sent: string[]) => sent.filter((t) => t.includes('Responde «sí»'));

describe('latido: propuesta de espaciar tras 6 comprobaciones sin novedad', () => {
  it('con 5 sin novedad no avisa; a la 6ª avisa UNA vez y no toca el intervalo', async () => {
    const s = setup(quiet(20));
    for (let i = 0; i < 5; i++) await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(0);
    await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(1);
    expect(s.sent[0]).toContain('cada 30 min');
    expect(s.sent[0]).toContain('cada 10');
    expect(s.everyMin()).toBe(10);
    for (let i = 0; i < 8; i++) await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(1);
    expect(s.everyMin()).toBe(10);
    expect(s.waits.at(-1)).toBe(10 * 60_000);
  });

  it('sin su sí el intervalo NO cambia: ni con silencio, ni con otras frases, ni con «no»', async () => {
    const s = setup(quiet(10));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    expect(s.l.answerProposal('telegram:1', 'qué tal el día')).toBeNull();
    expect(
      s.l.answerProposal('telegram:1', 'sí, y además mándame el informe de ayer por favor'),
    ).toBeNull();
    expect(s.everyMin()).toBe(10);
    expect(s.l.answerProposal('telegram:1', 'no')).toContain('sigo mirando');
    expect(s.everyMin()).toBe(10);
    // cerrada: un «sí» posterior ya no hace nada
    expect(s.l.answerProposal('telegram:1', 'sí')).toBeNull();
    expect(s.everyMin()).toBe(10);
  });

  it('con su «sí» pasa a 30 min y reprograma el siguiente aviso a 30 min', async () => {
    const s = setup(quiet(10));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    const said = s.l.answerProposal('telegram:1', 'Sí');
    expect(said).toContain('cada 30 min');
    expect(s.everyMin()).toBe(30);
    expect(s.waits.at(-1)).toBe(30 * 60_000);
    // se aplica una sola vez
    expect(s.l.answerProposal('telegram:1', 'sí')).toBeNull();
  });

  it.each(['vale', 'dale', 'hazlo', 'si', 'Sí.', 'VALE!'])('«%s» vale como sí', async (word) => {
    const s = setup(quiet(10));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    expect(s.l.answerProposal('telegram:1', word)).toContain('cada 30 min');
  });

  it('«no hace falta que vigiles» no se toma por un «no» (no lo reconoce latidoStopRequest: sigue al modelo)', async () => {
    const s = setup(quiet(10));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    expect(s.l.answerProposal('telegram:1', 'no hace falta que vigiles')).toBeNull();
    expect(s.l.listInChat('telegram:1')).toHaveLength(1);
  });

  it('«ok», «vale, gracias» y otras frases con sí/vale dentro NO cambian el intervalo', async () => {
    for (const said of [
      'ok',
      'vale, gracias',
      'sí, gracias',
      'vale vale',
      'dale caña',
      'de acuerdo',
    ]) {
      const s = setup(quiet(10));
      for (let i = 0; i < 6; i++) await s.l.tick(s.id);
      expect(s.l.answerProposal('telegram:1', said)).toBeNull();
      expect(s.everyMin()).toBe(10);
    }
  });

  it('con propuesta abierta, una orden de parar PARA el latido y no se toma por un «no»', async () => {
    for (const said of ['deja de vigilar', 'deja de vigilar internet', 'para de vigilar']) {
      const s = setup(quiet(10));
      for (let i = 0; i < 6; i++) await s.l.tick(s.id);
      expect(latidoStopRequest(said)).not.toBeNull();
      expect(s.l.answerProposal('telegram:1', said)).toBeNull();
      // el camino que sigue en cli.ts: stopInChat con lo que reconoce latidoStopRequest
      const needle = latidoStopRequest(said) as string;
      expect(s.l.stopInChat('telegram:1', needle)).toHaveLength(1);
      expect(s.l.listInChat('telegram:1')).toHaveLength(0);
    }
  });

  it('una propuesta de otro chat no se acepta desde este', async () => {
    const s = setup(quiet(10));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    expect(s.l.answerProposal('telegram:2', 'sí')).toBeNull();
    expect(s.everyMin()).toBe(10);
  });

  it('la propuesta caduca a los 30 min', async () => {
    const s = setup(quiet(10));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    s.advance(30 * 60_000 + 1);
    expect(s.l.answerProposal('telegram:1', 'sí')).toBeNull();
    expect(s.everyMin()).toBe(10);
  });

  it('justo a los 30 min todavía vale', async () => {
    const s = setup(quiet(10));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    s.advance(30 * 60_000);
    expect(s.l.answerProposal('telegram:1', 'sí')).toContain('cada 30 min');
  });

  it('una novedad rompe la racha: hacen falta otras 6 y se vuelve a avisar', async () => {
    const s = setup([...quiet(5), 'ya hay red', ...quiet(10)]);
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(0);
    for (let i = 0; i < 5; i++) await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(0);
    await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(1);
  });

  it('tras proponer y haber novedad, la siguiente racha de 6 vuelve a proponer', async () => {
    const s = setup([...quiet(6), 'ya hay red', ...quiet(10)]);
    for (let i = 0; i < 7; i++) await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(1);
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(2);
  });

  it('una novedad con propuesta abierta la cierra', async () => {
    const s = setup([...quiet(6), 'ya hay red']);
    for (let i = 0; i < 7; i++) await s.l.tick(s.id);
    expect(s.l.answerProposal('telegram:1', 'sí')).toBeNull();
    expect(s.everyMin()).toBe(10);
  });

  it('un fallo del modelo no cuenta como comprobación sin novedad', async () => {
    const s = setup(quiet(10));
    const bad = new Latidos({
      run: async () => {
        throw new Error('sin red');
      },
      send: async (_c, t) => {
        s.sent.push(t);
      },
      isBusy: () => false,
      later: () => ({ cancel: () => {} }),
    });
    const item = bad.start('telegram:1', '1', 'x');
    if (typeof item === 'string') throw new Error(item);
    for (let i = 0; i < 10; i++) await bad.tick(item.id);
    expect(proposals(s.sent)).toHaveLength(0);
  });

  it('si ya mira cada 30 min o más, no propone nada', async () => {
    const s = setup(quiet(10), 30);
    for (let i = 0; i < 8; i++) await s.l.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(0);
    const s2 = setup(quiet(10), 29);
    for (let i = 0; i < 8; i++) await s2.l.tick(s2.id);
    expect(proposals(s2.sent)).toHaveLength(1);
  });

  it('la marca de «ya propuesto» sobrevive a un reinicio: no repite el aviso', async () => {
    const s = setup(quiet(20));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    const again = s.mkLatidos();
    again.restore();
    for (let i = 0; i < 3; i++) await again.tick(s.id);
    expect(proposals(s.sent)).toHaveLength(1);
    expect(again.answerProposal('telegram:1', 'sí')).toContain('cada 30 min');
  });

  it('con dos propuestas abiertas, un «sí» a secas no cambia nada y pide cuál', async () => {
    const s = setup(quiet(30));
    const b = s.l.start('telegram:1', '1', 'mira la web del banco', 10, 12);
    if (typeof b === 'string') throw new Error(b);
    for (let i = 0; i < 6; i++) {
      await s.l.tick(s.id);
      await s.l.tick(b.id);
    }
    expect(proposals(s.sent)).toHaveLength(2);
    expect(s.l.answerProposal('telegram:1', 'sí')).toContain('varias propuestas');
    expect(s.l.list('telegram:1').map((l) => l.everyMin)).toEqual([10, 10]);
    expect(s.l.answerProposal('telegram:1', 'sí banco')).toContain('banco');
    expect(s.l.list('telegram:1').map((l) => l.everyMin)).toEqual([10, 30]);
  });

  it('cableado en cli.ts: solo el dueño responde, y el contador entra en rutinas, latidos y /consumo', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'cli.ts'), 'utf8');
    expect(src).toMatch(
      /if \(isOwnerDm\(inbound, vigilanteOwnerId\)\) \{\s*const proposed = latidos\.answerProposal\(/,
    );
    expect(src).toContain("onWake: (outcome) => recordWake('rutina', outcome)");
    expect(src).toContain('latidos.stopInChat(chatKey(inbound), stopNeedle)');
    expect(src).toContain("onWake: (outcome) => recordWake('latido', outcome)");
    expect(src).toContain('formatWakes(wakesReport(days))');
  });

  it('con varias abiertas: más de 3 palabras o un nombre que casa con dos tareas no cambia nada', async () => {
    const s = setup(quiet(30));
    const b = s.l.start('telegram:1', '1', 'mira si vuelve internet en casa', 10, 12);
    if (typeof b === 'string') throw new Error(b);
    for (let i = 0; i < 6; i++) {
      await s.l.tick(s.id);
      await s.l.tick(b.id);
    }
    expect(s.l.answerProposal('telegram:1', 'sí internet casa gracias')).toBeNull();
    expect(s.l.answerProposal('telegram:1', 'sí internet')).toBeNull();
    expect(s.l.list('telegram:1').map((l) => l.everyMin)).toEqual([10, 10]);
    expect(s.l.answerProposal('telegram:1', 'sí casa')).toContain('casa');
    expect(s.l.list('telegram:1').map((l) => l.everyMin)).toEqual([10, 30]);
  });

  it('answerProposal no toca nada con una orden de parar (directo, sin pasar por cli)', async () => {
    const s = setup(quiet(10));
    for (let i = 0; i < 6; i++) await s.l.tick(s.id);
    for (const said of ['deja de vigilar', 'deja de vigilar internet', 'para de vigilar']) {
      expect(s.l.answerProposal('telegram:1', said)).toBeNull();
    }
    expect(s.l.list('telegram:1').map((l) => l.everyMin)).toEqual([10]);
  });
});
