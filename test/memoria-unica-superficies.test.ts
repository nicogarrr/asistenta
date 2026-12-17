/**
 * Memoria única del dueño entre superficies: lo aprendido en el panel/voz,
 * en Telegram y en la consola es una sola memoria al leer, sin filtrar nada
 * a grupos ni a otros chats. Instintos fundidos entre superficies y
 * gobernables (/instintos), y métrica del recall automático de contexto.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildContextNote } from '../src/daemon/context-note.js';
import { Store } from '../src/db.js';
import { InstinctStore, RULE_THRESHOLD } from '../src/memory/instincts.js';
import { instinctsCommand } from '../src/memory/instincts-command.js';
import { LEARNED_TAG, learnedRules } from '../src/memory/learned-rules.js';
import { summarizeRecallEvents } from '../src/memory/recall-metrics.js';
import {
  isOwnerSurfaceScope,
  OWNER_UNIFIED_SCOPE,
  ownerInstinctScopes,
  ownerInstinctWriteScope,
  ownerReadScopes,
} from '../src/memory/superficies.js';
import { MemoryStore } from '../src/memory.js';

const OWNER = 42;
const TELEGRAM = 'telegram:main:42#main';
const PANEL = 'telegram:dm:42#main';
const GRUPO = 'telegram:group:-100123#main';
const OTRO = 'telegram:main:99#main';

let dir = '';
let store: Store;
let memory: MemoryStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-memoria-unica-'));
  store = new Store(join(dir, 'db.sqlite'));
  memory = new MemoryStore(join(dir, 'memory'));
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('ownerReadScopes: unión solo hacia dentro', () => {
  it('desde Telegram lee panel, consola y sus hilos; nunca grupo ni otro chat', () => {
    const scopes = ownerReadScopes(
      TELEGRAM,
      [TELEGRAM, PANEL, 'local', 'telegram:main:42#tema', GRUPO, OTRO],
      OWNER,
    );
    expect(scopes).toContain(PANEL);
    expect(scopes).toContain('local');
    expect(scopes).toContain('telegram:main:42#tema');
    expect(scopes).not.toContain(GRUPO);
    expect(scopes).not.toContain(OTRO);
    expect(scopes[0]).toBe(TELEGRAM);
  });

  it('desde un grupo o el chat de otro no cruza nada', () => {
    expect(ownerReadScopes(GRUPO, [TELEGRAM, PANEL, 'local'], OWNER)).toEqual([GRUPO]);
    expect(ownerReadScopes(OTRO, [TELEGRAM, PANEL, 'local'], OWNER)).toEqual([OTRO]);
  });

  it('sin dueño conocido, la consola sigue siendo superficie propia y Telegram no', () => {
    expect(isOwnerSurfaceScope('local', null)).toBe(true);
    expect(isOwnerSurfaceScope(TELEGRAM, null)).toBe(false);
    expect(ownerInstinctWriteScope(TELEGRAM, OWNER)).toBe(OWNER_UNIFIED_SCOPE);
    expect(ownerInstinctWriteScope(GRUPO, OWNER)).toBe(GRUPO);
  });
});

describe('buildContextNote: una memoria en todas las superficies del dueño', () => {
  it('una regla caducada o sustituida no oculta su copia vigente en otra superficie', () => {
    const rule = 'Los títulos se escriben siempre en minúsculas';
    const previous = 'Responde siempre con un ejemplo concreto';
    memory.remember(TELEGRAM, rule, { tags: [LEARNED_TAG], caduca: '2000-01-01' });
    const old = memory.remember(TELEGRAM, previous, { tags: [LEARNED_TAG] });
    memory.supersede(TELEGRAM, old.id, 'Retirado');
    memory.remember(PANEL, rule, { tags: [LEARNED_TAG] });
    memory.remember(PANEL, previous, { tags: [LEARNED_TAG] });
    const note = buildContextNote(
      { key: TELEGRAM, name: 'main' },
      store,
      memory,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'hola',
      true,
      undefined,
      { ownerId: OWNER },
    );
    expect(note).toContain(rule);
    expect(note).toContain(previous);
    expect(note).not.toContain('vale hasta 2000');
  });

  it('una regla aprendida en el panel y un hecho de consola entran en Telegram', () => {
    memory.remember(PANEL, 'Responde siempre en frases cortas', { tags: [LEARNED_TAG] });
    memory.remember('local', 'El taller de la bici cierra los lunes');
    memory.remember(OTRO, 'Secreto de otro chat que no debe cruzar');
    const metrics: Array<{ returned: number; hiddenByCap: number; crossScope: number }> = [];
    const note = buildContextNote(
      { key: TELEGRAM, name: 'main' },
      store,
      memory,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'hola',
      true,
      undefined,
      { ownerId: OWNER, onMemoryContext: (info) => metrics.push(info) },
    );
    expect(note).toContain('Responde siempre en frases cortas');
    expect(note).toContain('El taller de la bici cierra los lunes');
    expect(note).not.toContain('Secreto de otro chat');
    expect(metrics).toHaveLength(1);
    expect(metrics[0]?.crossScope).toBe(2);
    expect(metrics[0]?.returned).toBeGreaterThanOrEqual(2);
  });

  it('en un grupo no entra la memoria del dueño aunque se pase ownerId', () => {
    memory.remember(PANEL, 'Responde siempre en frases cortas', { tags: [LEARNED_TAG] });
    const note = buildContextNote(
      { key: GRUPO, name: 'main' },
      store,
      memory,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'hola',
      false,
      undefined,
      { ownerId: OWNER },
    );
    expect(note).not.toContain('frases cortas');
  });

  it('la misma regla en dos superficies sale una vez en /aprendido', () => {
    memory.remember(PANEL, 'Sin emojis en las respuestas', { tags: [LEARNED_TAG] });
    memory.remember(TELEGRAM, 'Sin emojis en las respuestas', { tags: [LEARNED_TAG] });
    const rules = learnedRules(memory, ownerReadScopes(TELEGRAM, memory.scopes(), OWNER));
    expect(rules).toHaveLength(1);
  });
});

describe('instintos fundidos y gobernables', () => {
  it('el mismo patrón en dos superficies suma y llega a regla', () => {
    const db = new DatabaseSync(':memory:');
    const instincts = new InstinctStore({ db });
    for (let i = 0; i < 6; i++) instincts.observe('respuestas cortas', 'pref', PANEL);
    for (let i = 0; i < 4; i++) instincts.observe('respuestas cortas', 'pref', TELEGRAM);
    const scopes = ownerInstinctScopes(TELEGRAM, instincts.scopes(), OWNER);
    const rules = instincts.rulesIn(scopes);
    expect(rules).toHaveLength(1);
    expect(rules[0]?.confidence).toBe(RULE_THRESHOLD);
    db.close();
  });

  it('/instintos lista, confirma y olvida en todas las superficies', () => {
    const db = new DatabaseSync(':memory:');
    const instincts = new InstinctStore({ db });
    instincts.observe('mirar el correo antes de salir', 'seq', PANEL);
    instincts.observe('mirar el correo antes de salir', 'seq', TELEGRAM);
    const scopes = ownerInstinctScopes(TELEGRAM, instincts.scopes(), OWNER);
    expect(instinctsCommand(instincts, scopes, '')).toContain('mirar el correo');
    expect(instinctsCommand(instincts, scopes, 'confirmar 1')).toContain('Confirmado');
    expect(instincts.rulesIn(scopes)).toHaveLength(1);
    expect(instinctsCommand(instincts, scopes, 'olvidar 1')).toContain('Olvidado');
    expect(instincts.listIn(scopes)).toHaveLength(0);
    expect(instinctsCommand(instincts, scopes, 'olvidar 9')).toContain('No hay patrones');
    db.close();
  });
});

describe('métrica de recall de contexto', () => {
  it('el resumen semanal incluye la fuente context con presión del tope', () => {
    const summary = summarizeRecallEvents([
      {
        ts: '2026-12-12T10:00:00Z',
        source: 'context',
        mode: 'lexical',
        ms: 12,
        returned: 8,
        fallback: false,
        crossScope: 3,
        hiddenByCap: 4,
      },
      {
        ts: '2026-12-12T11:00:00Z',
        source: 'context',
        mode: 'lexical',
        ms: 8,
        returned: 0,
        fallback: false,
        crossScope: 0,
        hiddenByCap: 0,
      },
    ]);
    expect(summary.bySource.context).toMatchObject({
      n: 2,
      shareWithAny: 0.5,
      meanCrossScope: 1.5,
      meanHiddenByCap: 2,
    });
  });
});
