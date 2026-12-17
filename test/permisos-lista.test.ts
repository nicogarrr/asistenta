import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatPermisosLista, permisosListaReply } from '../src/channels/permisos-lista.js';
import { Gate, runPermisosCommand, scopeKey } from '../src/permissions.js';

const YES = () => true;
const DAY = Date.UTC(2026, 9, 30, 12, 0, 0);

describe('/permisos lista: herramienta, dónde vale y desde cuándo (solo lectura)', () => {
  let dir = '';
  let dbPath = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pa-permisos-lista-'));
    dbPath = join(dir, 'approvals.db');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const gateIn = (chat: string) =>
    new Gate({ allow: ['read'], approver: YES, dbPath, approvalChat: chat });

  it('una línea por permiso, el chat actual como «este chat» y con fecha', () => {
    const a = gateIn('telegram:111');
    a.registerSession('s');
    a.setScope('s', 'exec', 'always');
    const b = gateIn('telegram:222');
    b.registerSession('s');
    b.setScope('s', 'fetch', 'always');
    const text = permisosListaReply([], dbPath, 'telegram:111');
    const today = new Date().toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid' });
    expect(text).toContain('Grupos de permisos «siempre» (2):');
    expect(text).toContain(`• exec — este chat — desde ${today}`);
    expect(text).toContain(`• fetch — chat telegram:222 — desde ${today}`);
    expect(text).toContain('/permisos revocar');
  });

  it('agrupa dos permisos exactos sin presentarlos como un grant general ni revelar sus argumentos', () => {
    const chat = 'telegram:111';
    const gate = gateIn(chat);
    const keys = ['Abrir detalles ficticios A', 'Abrir detalles ficticios B'].map((selector) =>
      scopeKey('browser', 'click', { action: 'click', selector }),
    );
    gate.registerSession('s');
    for (const key of keys) gate.setScope('s', key, 'always');

    const text = permisosListaReply([gate], dbPath, chat);
    expect(text).toContain('Grupos de permisos «siempre» (1):');
    expect(text).toContain('no implica permiso para todas sus acciones');
    expect(text).toContain('se quitan sus permisos del ámbito indicado');
    expect(text).not.toContain('Abrir detalles ficticios');
    expect(gate.scopeFor('s', 'browser')).toBe('unset');
    for (const key of keys) expect(gate.scopeFor('s', key)).toBe('always');

    runPermisosCommand([gate], dbPath, 'revocar browser este chat', chat);
    expect(permisosListaReply([gate], dbPath, chat)).toBe(
      'No me has dado ningún permiso «siempre».',
    );
    for (const key of keys) expect(gate.scopeFor('s', key)).toBe('unset');
  });

  it('solo nombres de herramienta: nunca la clave guardada con sus argumentos', () => {
    const text = formatPermisosLista(
      [{ tool: 'exec', chat: 'telegram:1', since: DAY }],
      'telegram:1',
    );
    expect(text).toBe(
      [
        'Grupos de permisos «siempre» (1):',
        '• exec — este chat — desde 30/10/2026',
        'Cada línea agrupa los permisos de una herramienta en un chat. Que aparezca aquí no implica permiso para todas sus acciones. La fecha es la del primero que se guardó.',
        'Al revocar una herramienta se quitan sus permisos del ámbito indicado. Para hacerlo, escribe, por ejemplo /permisos revocar exec (o añade «este chat» para quitarlos solo aquí).',
      ].join('\n'),
    );
  });

  it('un «Siempre» que solo está en la memoria de un gate sale sin fecha', () => {
    const gate = {
      listPersistedAlwaysWithChat: () => [{ tool: 'shell', chat: 'local' }],
    };
    expect(permisosListaReply([gate], dbPath, 'telegram:9')).toContain(
      '• shell — consola local — fecha desconocida',
    );
  });

  it('vacío lo dice y una lista muy larga se recorta para caber en Telegram', () => {
    expect(permisosListaReply([], dbPath)).toBe('No me has dado ningún permiso «siempre».');
    const many = Array.from({ length: 60 }, (_, i) => ({
      tool: `herramienta_${String(i).padStart(2, '0')}`,
      chat: 'telegram:1',
      since: DAY,
    }));
    const text = formatPermisosLista(many, 'telegram:1');
    expect(text).toContain('… y 20 más.');
    expect(text.length).toBeLessThan(4000);
  });
});
