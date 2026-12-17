import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildContextNote, splitContextNote } from '../src/daemon/context-note.js';
import { Store } from '../src/db.js';
import { aplicarPreferencias, RegistroAplicaciones } from '../src/memory/perfil-vivo.js';
import { OwnerProfile, type ProfileFact } from '../src/memory/profile.js';
import { buildMemoryPromptSection } from '../src/memory/prompt.js';
import { MemoryStore } from '../src/memory.js';

const OWNER = 5318;
const DM = 'telegram:principal:5318#main';
const VOZ = 'telegram:dm:5318#main';
const OTRO = 'telegram:secundaria:53180#main';
const GRUPO = 'telegram:principal:-100151#main';
const SPANISH = 'Prefiero que me hables en español en las explicaciones con ejemplos de acústica.';
const ENGLISH = 'Prefiero que me respondas en inglés al hacer las comparaciones de música.';
const TEMPORAL =
  'Para el simulacro del 14 de junio, prefiero en español las explicaciones de sonido.';
let dir: string;
let profile: OwnerProfile;
let store: Store;
let memory: MemoryStore;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
  vi.setSystemTime(new Date('2032-06-11T08:13:00Z'));
  dir = mkdtempSync(join(tmpdir(), 'pa-perfil-referencia-'));
  profile = new OwnerProfile(join(dir, 'perfil.json'));
  store = new Store(join(dir, 'turnos.sqlite'));
  memory = new MemoryStore(join(dir, 'memoria'), { porTema: true });
});

afterEach(() => {
  store.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const add = (text: string) =>
  profile.add(text, {
    categoria: 'preferencias',
    source: 'user',
    tags: ['preferencias'],
    confianza: 1,
  });

const contexto = (scope = DM, ownerView = true) =>
  buildContextNote(
    { key: scope, name: 'main' },
    store,
    memory,
    undefined,
    undefined,
    undefined,
    undefined,
    profile,
    'Una pregunta cualquiera',
    ownerView,
    undefined,
    { consumeInterrupted: false, ownerId: OWNER },
  );

const rawPerfil = () => buildMemoryPromptSection({ profile });

function audit(context?: string) {
  const full = new RegistroAplicaciones(join(dir, 'referencia-comparativa.json'));
  const compact = new RegistroAplicaciones(join(dir, 'referencia-resultante.json'));
  const original = aplicarPreferencias(profile, full, 'principal');
  const actual = aplicarPreferencias(profile, compact, 'principal', context);
  expect(actual.aplicadas).toEqual(original.aplicadas);
  expect(compact.listar()).toEqual(full.listar());
  expect(compact.texto()).toBe(full.texto());
  return { original, actual, full, compact };
}

describe('una cita visible no se vuelve a copiar para indicar el efecto', () => {
  it.each([DM, VOZ])('una referencia conserva el texto, el efecto y el registro en %s', (scope) => {
    const f = add(SPANISH);
    const context = contexto(scope);
    const { original, actual, compact } = audit(context);
    expect(context).toContain(SPANISH);
    expect(original.nota).toContain(SPANISH);
    expect(actual.nota).toContain(`- [${f.id}] → respuesta en español`);
    expect(actual.nota).not.toContain(SPANISH);
    expect(compact.texto()).toContain(`«${SPANISH}» → respuesta en español`);
    const combined = `${context}\n${actual.nota}`;
    expect(combined.split(SPANISH)).toHaveLength(2);
    expect(Buffer.byteLength(combined)).toBeLessThan(
      Buffer.byteLength(`${context}\n${original.nota}`),
    );
    expect(splitContextNote(combined).stable).toContain(SPANISH);
  });

  it('conserva los dos efectos de preferencias contradictorias sin decidir por el modelo', () => {
    const a = add(SPANISH);
    const b = add(ENGLISH);
    const context = rawPerfil();
    const { actual } = audit(context);
    expect(context).toContain(SPANISH);
    expect(context).toContain(ENGLISH);
    expect(actual.nota).toContain(`[${a.id}] → respuesta en español`);
    expect(actual.nota).toContain(`[${b.id}] → respuesta en inglés`);
    expect(actual.aplicadas.map((p) => p.preferencia)).toEqual([SPANISH, ENGLISH]);
  });

  it('si la cautela temporal venía en la cita, sigue visible en la misma nota de contexto', () => {
    const f = add(TEMPORAL);
    const context = contexto();
    const { actual } = audit(context);
    expect(context).toContain('del 14 de junio');
    expect(actual.nota).toContain(`[${f.id}] → respuesta en español`);
    expect(actual.aplicadas[0]?.preferencia).toBe(TEMPORAL);
  });

  it('si dos IDs contienen el mismo texto, cada referencia usa su propio ID', () => {
    const a = add(SPANISH);
    const b: ProfileFact = { ...a, id: 'mismo-texto-dos', tags: ['preferencias', 'voz'] };
    writeFileSync(profile.file, JSON.stringify([a, b]));
    const context = rawPerfil();
    const { actual } = audit(context);
    for (const f of [a, b]) {
      expect(context).toContain(`[${f.id}]`);
      expect(actual.nota).toContain(`[${f.id}] → respuesta en español`);
    }
    expect(actual.nota).not.toContain(SPANISH);
    expect(actual.aplicadas.map((p) => p.hechoId)).toEqual([a.id, b.id]);
  });

  it('si la deduplicación del contexto ocultó uno de esos IDs, no enlaza a un ID invisible', () => {
    const a = add(SPANISH);
    const b: ProfileFact = { ...a, id: 'mismo-texto-dos' };
    writeFileSync(profile.file, JSON.stringify([a, b]));
    const context = contexto();
    const { actual } = audit(context);
    expect(context).toContain(`[${a.id}]`);
    expect(context).not.toContain(`[${b.id}]`);
    expect(actual.nota).toContain(`[${a.id}] → respuesta en español`);
    expect(actual.nota).not.toContain(`[${b.id}]`);
    expect(actual.nota).toContain(`«${SPANISH}» → respuesta en español`);
  });
});

describe('cuando la cita no está completa o hay ambigüedad, se conserva íntegra', () => {
  it('el mismo identificador con texto o revisión cambiados no usa la foto anterior', () => {
    const former = add(SPANISH);
    const context = rawPerfil();
    const revised: ProfileFact = {
      ...former,
      text: ENGLISH,
      updatedAt: '2032-06-12T08:13:00Z',
    };
    writeFileSync(profile.file, JSON.stringify([revised]));
    const { actual } = audit(context);
    expect(context).toContain(SPANISH);
    expect(actual.nota).toContain(`«${ENGLISH}» → respuesta en inglés`);
    expect(actual.nota).not.toContain(`[${former.id}]`);
  });

  it('si un perfil importado tiene dos versiones activas con el mismo ID, no usa una referencia ambigua', () => {
    const a = add(SPANISH);
    const b: ProfileFact = { ...a, text: ENGLISH };
    writeFileSync(profile.file, JSON.stringify([a, b]));
    const context = rawPerfil();
    const { actual } = audit(context);
    expect(context.split(`[${a.id}]`)).toHaveLength(3);
    expect(actual.nota).toContain(`«${SPANISH}» → respuesta en español`);
    expect(actual.nota).toContain(`«${ENGLISH}» → respuesta en inglés`);
  });

  it('si el presupuesto corta la línea conservando el ID, la cita se sigue mostrando', () => {
    profile.add(`Archivo de prueba: ${'registro '.repeat(359)}`);
    const text = `${TEMPORAL} ${'Conservar los matices de referencia. '.repeat(11).trim()}`;
    const f = add(text);
    const context = rawPerfil();
    const { actual } = audit(context);
    expect(context).toContain(`[${f.id}]`);
    expect(context).not.toContain(text);
    expect(actual.nota).toContain(`«${text}» → respuesta en español`);
    expect(actual.nota).not.toContain(`[${f.id}]`);
  });

  it('si el perfil no aparece, la cita temporal queda completa', () => {
    profile.add(`Archivo de prueba: ${'registro '.repeat(450)}`);
    const f = add(TEMPORAL);
    const context = rawPerfil();
    const { actual } = audit(context);
    expect(context).not.toContain(`[${f.id}]`);
    expect(actual.nota).toContain(`«${TEMPORAL}» → respuesta en español`);
  });

  it('un fragmento citado fuera del bloque inicial no se trata como perfil', () => {
    add(SPANISH);
    const history = `<historial>\n${rawPerfil()}\n</historial>`;
    const { actual } = audit(history);
    expect(actual.nota).toContain(`«${SPANISH}» → respuesta en español`);
  });

  it('una cita con marcado literal que puede moverse al contexto volátil no se sustituye', () => {
    const text = 'Prefiero en castellano las explicaciones sobre la etiqueta «<now>literal</now>».';
    const f = add(text);
    const context = rawPerfil();
    const partes = splitContextNote(context);
    expect(partes.stable).not.toContain(text);
    const { actual } = audit(context);
    expect(actual.nota).toContain(`«${text}» → respuesta en español`);
    expect(actual.nota).not.toContain(`[${f.id}]`);
  });

  it('si una cita corta ocupa menos que el ID, no se alarga por citarlo', () => {
    const f = add('breve');
    const { actual } = audit(rawPerfil());
    expect(actual.nota).toContain('«breve» → respuesta breve y directa');
    expect(actual.nota).not.toContain(`[${f.id}]`);
  });
});

it.each([OTRO, GRUPO])(
  'el contexto no hace visible el perfil al grupo u otra cuenta %s',
  (scope) => {
    add(SPANISH);
    const note = contexto(scope, false);
    expect(note).not.toContain('<perfil>');
    expect(note).not.toContain(SPANISH);
  },
);

it('cableado: la nota de aplicación recibe el contexto solo en el turno privado y propio', () => {
  const turn = readFileSync(new URL('../src/daemon/run-turn.ts', import.meta.url), 'utf8');
  expect(turn).toMatch(
    /if \(esHiloDueno\(thread\) && !opts\.external\) \{\s*preferenciasNote = aplicarPreferencias\([\s\S]*?thread\.name,\s*contextNote,\s*\)\.nota;/,
  );
});
