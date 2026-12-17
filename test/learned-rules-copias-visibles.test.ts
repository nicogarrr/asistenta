import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildContextNote } from '../src/daemon/context-note.js';
import { Store } from '../src/db.js';
import { EntityGraphStore } from '../src/memory/entity-graph.js';
import {
  forgetLearnedRule,
  LEARNED_TAG,
  learnedRules,
  learnFromTurn,
  MAX_LEARNED_RULES,
  saveLearnedRule,
} from '../src/memory/learned-rules.js';
import { ownerReadScopes } from '../src/memory/superficies.js';
import { type MemoryEntry, MemoryStore, serializeEntry } from '../src/memory.js';

const OWNER = 5318;
const DM = 'telegram:principal:5318#main';
const VOZ = 'telegram:dm:5318#main';
const HILO = 'telegram:principal:5318#localizaciones';
const GRUPO = 'telegram:principal:-100151#main';
const OTRO = 'telegram:secundaria:53180#main';
const RULE = 'Usa emojis azules en mis respuestas';
const VARIANT = 'usa EMOJIS AZULES EN MIS RESPÚESTAS';
const CORRECTED = 'Evita las figuras decorativas cuando me respondas';
const OTHER_RULE = 'Usa emojis verdes en mi guía de ejemplo';
const NEW_EDIT = 'Prefiero que me llames Ada en casa';
let dir: string;
let memoryDir: string;
let db: DatabaseSync;
let store: Store;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
  vi.setSystemTime(new Date('2032-03-10T08:13:00Z'));
  dir = mkdtempSync(join(tmpdir(), 'pa-copias-reglas-'));
  memoryDir = join(dir, 'memoria');
  db = new DatabaseSync(join(dir, 'grafo.sqlite'));
  store = new Store(join(dir, 'turnos.sqlite'));
});
afterEach(() => {
  db.close();
  store.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const learned = (extra?: string) => [LEARNED_TAG, extra ?? 'tema-formato'];
const read = (m: MemoryStore, scope = VOZ) => ownerReadScopes(scope, m.scopes(), OWNER);
const texts = (m: MemoryStore, scopes = read(m)) => learnedRules(m, scopes).map((e) => e.text);

function ownerNote(m: MemoryStore, scope: string) {
  return buildContextNote(
    { key: scope, name: 'main' },
    store,
    m,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    'Una pregunta cualquiera',
    true,
    undefined,
    { consumeInterrupted: false, ownerId: OWNER },
  );
}

describe.each([false, true])('copias de reglas y revisión acotada (porTema=%s)', (porTema) => {
  let m: MemoryStore;
  const reload = () => new MemoryStore(memoryDir, { porTema });
  beforeEach(() => {
    m = reload();
  });
  const put = (scope: string, text = RULE, id?: string, tag?: string) =>
    m.remember(scope, text, { id, tags: learned(tag), tema: 'meta', stampTime: true });
  const legacy = () => {
    const voz = put(VOZ);
    vi.setSystemTime(new Date('2032-03-10T08:13:02Z'));
    const dm = put(DM, VARIANT);
    return { dm, voz };
  };

  it.each(['1', 'emojis azules'])(
    'olvidar %s quita todas las copias visibles tras reabrir el almacén, no notas similares',
    (arg) => {
      put(DM, OTHER_RULE, undefined, 'tema-guia');
      const grupo = put(GRUPO);
      const secundario = put(OTRO);
      const { voz, dm } = legacy();
      expect(texts(m)).toEqual([VARIANT, OTHER_RULE]);
      const copyOfWords = m.remember(HILO, RULE, { tema: 'meta' });
      const response = forgetLearnedRule(m, read(m), arg);
      expect(response).toContain('Olvidada');
      const reopened = reload();
      expect(reopened.get(VOZ, voz.id)).toBeNull();
      expect(reopened.get(DM, dm.id)).toBeNull();
      expect(texts(reopened)).toEqual([OTHER_RULE]);
      expect(reopened.get(HILO, copyOfWords.id)?.text).toBe(RULE);
      expect(reopened.get(GRUPO, grupo.id)?.text).toBe(RULE);
      expect(reopened.get(OTRO, secundario.id)?.text).toBe(RULE);
    },
  );

  it.each([VOZ, DM])('corregir desde %s no vuelve a presentar una copia al reabrir', (scope) => {
    put(DM, OTHER_RULE, undefined, 'tema-guia');
    const fuera = put(OTRO);
    const { dm, voz } = legacy();
    vi.setSystemTime(new Date('2032-03-11T08:13:00Z'));
    const update = saveLearnedRule(m, scope, CORRECTED, 'formato', read(m, scope));
    expect(update.status).toBe('updated');
    const reopened = reload();
    expect(reopened.get(VOZ, voz.id)).toBeNull();
    expect(reopened.get(DM, dm.id)).toBeNull();
    expect(texts(reopened, read(reopened, scope))).toEqual([CORRECTED, OTHER_RULE]);
    expect(reopened.get(OTRO, fuera.id)?.text).toBe(RULE);
    for (const surf of [VOZ, DM]) {
      const note = ownerNote(reopened, surf);
      expect(note).toContain(CORRECTED);
      expect(note.toLowerCase()).not.toContain('emojis azules');
    }
  });

  it('el borrado no sale de su lista de ámbitos, aunque exista otro hilo privado', () => {
    const main = put(DM);
    const voz = put(VOZ);
    const hilo = put(HILO);
    const grupo = put(GRUPO);
    expect(forgetLearnedRule(m, [DM, VOZ], '1')).toContain('Olvidada');
    expect(m.get(DM, main.id)).toBeNull();
    expect(m.get(VOZ, voz.id)).toBeNull();
    expect(m.get(HILO, hilo.id)?.text).toBe(RULE);
    expect(m.get(GRUPO, grupo.id)?.text).toBe(RULE);
  });

  it('mismo ID en otro ámbito no es la misma regla', () => {
    const id = 'm-regla-compartida';
    const unrelated = m.remember(VOZ, 'Confirmé la mesa de la biblioteca', { id, tema: 'meta' });
    put(DM, RULE, id);
    expect(forgetLearnedRule(m, read(m), '1')).toContain('Olvidada');
    expect(reload().get(DM, id)).toBeNull();
    expect(reload().get(VOZ, id)?.text).toBe(unrelated.text);
  });

  it('al olvidar las copias solo se quitan las referencias de esas notas de SQLite', () => {
    const g = new EntityGraphStore(db);
    m.attachEntityGraph(g);
    const { dm, voz } = legacy();
    const externo = put(GRUPO);
    const persona = g.upsert('persona', 'Ada Inventada', Date.now());
    if (persona == null) throw new Error('dato simulado inválido');
    for (const [s, h] of [
      [DM, dm],
      [VOZ, voz],
      [GRUPO, externo],
    ] as const) {
      g.link(persona, 'fact', `${s}:${h.id}`, Date.now());
    }
    expect(forgetLearnedRule(m, read(m), '1')).toContain('Olvidada');
    expect(g.linksFor([persona], 'fact').map((r) => r.sourceId)).toEqual([
      `${GRUPO}:${externo.id}`,
    ]);
  });

  it('un ID ambiguo dentro del ámbito no autoriza a borrar la otra nota', () => {
    const first = put(DM);
    const file = porTema ? join(memoryDir, 'meta.md') : m.fileFor(DM);
    const second = serializeEntry(
      { ...first, text: 'Una nota ordinaria con un ID repetido', tags: [] },
      porTema ? DM : undefined,
    );
    writeFileSync(file, `${readFileSync(file, 'utf8') + second}\n`);
    expect(forgetLearnedRule(m, [DM], '1')).not.toMatch(/^🗑️ Olvidada:/);
    expect(
      reload()
        .all(DM)
        .map((e) => e.text),
    ).toEqual([RULE, 'Una nota ordinaria con un ID repetido']);
  });

  it('si una copia no se pudo borrar, el mensaje no lo da por cerrado', () => {
    const { dm, voz } = legacy();
    const forget = m.forget.bind(m);
    vi.spyOn(m, 'forget').mockImplementation((scope, id, revision?: MemoryEntry) => {
      if (scope === VOZ && id === voz.id) throw new Error('archivo de prueba en uso');
      return forget(scope, id, revision);
    });
    expect(forgetLearnedRule(m, read(m), '1')).toContain('pero no todas las copias');
    expect(reload().get(DM, dm.id)).toBeNull();
    expect(reload().get(VOZ, voz.id)?.text).toBe(RULE);
  });

  it('una copia invisible no inicia una corrección por otro tema por sí sola', () => {
    put(VOZ, RULE, undefined, 'tema-despedida');
    vi.setSystemTime(new Date('2032-03-10T08:13:02Z'));
    put(DM, VARIANT, undefined, 'tema-formato');
    const newRule = 'No dejes conclusiones a medias';
    expect(saveLearnedRule(m, VOZ, newRule, 'despedida', read(m)).status).toBe('saved');
    expect(texts(reload())).toContain(VARIANT);
    expect(texts(reload())).toContain(newRule);
  });

  it.each(['borrar', 'corregir'])(
    'una corrección concurrente de la fuente no se pierde al %s copias',
    (action) => {
      const { dm, voz } = legacy();
      const writer = reload();
      const forget = m.forget.bind(m);
      let edited = false;
      vi.spyOn(m, 'forget').mockImplementation((scope, id, revision?: MemoryEntry) => {
        if (!edited && scope === DM && id === dm.id) {
          edited = true;
          writer.remember(DM, NEW_EDIT, { id, tema: 'meta', tags: learned('tema-nombre') });
        }
        return forget(scope, id, revision);
      });
      if (action === 'borrar')
        expect(forgetLearnedRule(m, read(m), '1')).not.toMatch(/^🗑️ Olvidada:/);
      else {
        const updated = learnFromTurn({
          memory: m,
          scope: VOZ,
          reply: `Ahora sí.
[[aprendido: formato | ${CORRECTED}]]`,
          hinted: true,
          tainted: false,
          forgetScopes: read(m),
        });
        expect(updated.outcome?.status).toBe('updated');
        expect(updated.line).toContain('No he podido retirar todas las copias anteriores');
      }
      expect(edited).toBe(true);
      const reopened = reload();
      expect(reopened.get(DM, dm.id)?.text).toBe(NEW_EDIT);
      expect(reopened.get(VOZ, voz.id)).toBeNull();
      expect(texts(reopened)).not.toContain(RULE);
      expect(texts(reopened)).not.toContain(VARIANT);
    },
  );

  it('al superar el tope no reaparece la copia que quedó detrás de la regla 30', () => {
    legacy();
    vi.setSystemTime(new Date('2032-03-11T08:13:00Z'));
    for (let i = 1; i <= MAX_LEARNED_RULES; i++) {
      expect(
        saveLearnedRule(m, DM, `Dato de estilo número ${i}`, `topico-${i}`, read(m)).status,
      ).toBe('saved');
    }
    const visible = texts(reload());
    expect(visible).toHaveLength(MAX_LEARNED_RULES);
    expect(visible).not.toContain(RULE);
    expect(visible).not.toContain(VARIANT);
  });

  it('una copia sustituida o vencida no cuenta como candidata de una regla actual', () => {
    const expired = m.remember(DM, RULE, { tags: learned(), caduca: '2000-01-01', tema: 'meta' });
    const replaced = put(VOZ);
    m.supersede(VOZ, replaced.id, OTHER_RULE);
    expect(texts(m)).toEqual([]);
    const current = put(DM);
    expect(forgetLearnedRule(m, read(m), '1')).toContain('Olvidada');
    expect(reload().get(DM, current.id)).toBeNull();
    expect(reload().get(DM, expired.id)?.caduca).toBe('2000-01-01');
    expect(reload().get(VOZ, replaced.id)?.supersededBy).not.toBeNull();
  });
});

it('una edición manual detectada dentro del candado no se pierde en el borrado', () => {
  let enabled = false;
  let loads = 0;
  let edited = false;
  const m = new MemoryStore(memoryDir, {
    porTema: true,
    trasLeer: (scope) => {
      if (!enabled || scope !== DM || ++loads !== 2) return;
      const path = join(memoryDir, 'meta.md');
      const text = readFileSync(path, 'utf8');
      if (!text.includes(RULE)) throw new Error('fixture no contiene la regla');
      writeFileSync(path, text.replace(RULE, NEW_EDIT));
      edited = true;
    },
  });
  const first = m.remember(DM, RULE, { tags: learned(), tema: 'meta' });
  enabled = true;
  expect(forgetLearnedRule(m, [DM], '1')).not.toMatch(/^🗑️ Olvidada:/);
  expect(edited).toBe(true);
  expect(new MemoryStore(memoryDir, { porTema: true }).get(DM, first.id)?.text).toBe(NEW_EDIT);
});
