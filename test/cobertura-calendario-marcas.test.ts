import { describe, expect, it } from 'vitest';
import {
  addedKey,
  calendarioResuelto,
  cancelKey,
  gidKey,
  mismaCita,
  uidKey,
} from '../src/bandeja/calendario-marcas.js';
import type { BandejaItem } from '../src/bandeja/store.js';

const item = (id: number, extra: BandejaItem['extra'], chatId = 'chat1'): BandejaItem =>
  ({ id, chatId, extra }) as unknown as BandejaItem;
const ev = (inicio: string, lugar?: string, fin?: string) => ({
  nombre: 'Cita',
  inicio,
  fin,
  lugar,
});

const storeFalso = (
  metas: Record<string, string>,
  items: Record<number, BandejaItem> = {},
): Pick<import('../src/bandeja/store.js').BandejaStore, 'get' | 'getMeta'> => ({
  get: (id: number) => items[id] ?? null,
  getMeta: (k: string) => metas[k] ?? null,
});

describe('mismaCita', () => {
  it('mismo inicio y fin; sin sitio nuevo no borra el de antes', () => {
    // Mismo inicio Y mismo fin: cambiar el fin también es otra cita.
    expect(
      mismaCita(
        ev('2026-01-10', 'Bar', '2026-01-10T14:00'),
        ev('2026-01-10', 'Bar', '2026-01-10T14:00'),
      ),
    ).toBe(true);
    expect(
      mismaCita(
        ev('2026-01-10', 'Bar', '2026-01-10T14:00'),
        ev('2026-01-10', 'Bar', '2026-01-10T15:00'),
      ),
    ).toBe(false);
    expect(mismaCita(ev('2026-01-10', 'Bar', '2026-01-10T14:00'), ev('2026-01-10', 'Bar'))).toBe(
      false,
    );
    expect(mismaCita(ev('2026-01-10', 'Bar'), ev('2026-01-10'))).toBe(true);
    expect(mismaCita(ev('2026-01-10', 'Bar'), ev('2026-01-10', 'Bar'))).toBe(true);
    expect(mismaCita(ev('2026-01-10', 'Bar'), ev('2026-01-10', 'Casa'))).toBe(false);
    expect(mismaCita(ev('2026-01-10'), ev('2026-01-11'))).toBe(false);
    expect(mismaCita(undefined, ev('2026-01-10'))).toBe(false);
  });
});

describe('calendarioResuelto', () => {
  const it5 = () => item(5, { evento: ev('2026-01-10'), icsUid: 'uid-1' });
  it('sin evento no hay nada que resolver', () => {
    expect(calendarioResuelto(storeFalso({}), item(5, {}))).toBe(false);
  });
  it('una invitación cancelada ya no se ofrece', () => {
    const metas = { [cancelKey('chat1', 'uid-1')]: '7' };
    expect(calendarioResuelto(storeFalso(metas), it5())).toBe(true);
  });
  it('apuntada con la misma fecha, o con marca antigua sin fecha, está resuelta', () => {
    expect(calendarioResuelto(storeFalso({ [addedKey(5)]: 'inicio=2026-01-10' }), it5())).toBe(
      true,
    );
    expect(calendarioResuelto(storeFalso({ [addedKey(5)]: '1' }), it5())).toBe(true);
  });
  it('si cambió la fecha, tocar «Al calendario» sí propone cambio', () => {
    expect(calendarioResuelto(storeFalso({ [addedKey(5)]: 'inicio=2026-01-09' }), it5())).toBe(
      false,
    );
  });
  it('la misma invitación apuntada con otra cosa a la misma hora también resuelve', () => {
    const metas = { [uidKey('chat1', 'uid-1')]: '8', [gidKey(8)]: 'gid-8' };
    const prev = item(8, { evento: ev('2026-01-10', 'Bar') });
    expect(calendarioResuelto(storeFalso(metas, { 8: prev }), it5())).toBe(true);
    // Otra hora o sin evento en Google: no resuelve.
    const otraHora = item(8, { evento: ev('2026-01-11') });
    expect(calendarioResuelto(storeFalso(metas, { 8: otraHora }), it5())).toBe(false);
    expect(calendarioResuelto(storeFalso({ [uidKey('chat1', 'uid-1')]: '8' }), it5())).toBe(false);
  });
});
