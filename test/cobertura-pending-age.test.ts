import { describe, expect, it } from 'vitest';
import {
  OLD_PENDING_DAYS,
  oldPending,
  oldPendingOffer,
  pendingAge,
  pendingDays,
} from '../src/credentials/pending-age.js';
import type { Account } from '../src/credentials/store.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const cuenta = (created: string, status: Account['status'] = 'pendiente'): Account => ({
  domain: 'ejemplo.com',
  username: 'nico',
  created,
  notes: '',
  status,
});
const haceDias = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

describe('pendingDays y pendingAge', () => {
  it('fecha rota o vacía: no se sabe, y no dice nada', () => {
    expect(pendingDays(cuenta('no-es-una-fecha'), NOW)).toBeNull();
    expect(pendingDays(cuenta(''), NOW)).toBeNull();
    expect(pendingAge(cuenta('basura'), NOW)).toBe('');
  });
  it('de hoy, de ayer, de hace N días; una fecha futura cuenta como hoy', () => {
    expect(pendingAge(cuenta(haceDias(0)), NOW)).toBe('de hoy');
    expect(pendingAge(cuenta(haceDias(1)), NOW)).toBe('de ayer');
    expect(pendingAge(cuenta(haceDias(12)), NOW)).toBe('de hace 12 días');
    expect(pendingAge(cuenta(haceDias(-1)), NOW)).toBe('de hoy');
  });
});

describe('oldPending y su oferta', () => {
  it('solo altas a medias con una semana o más; fecha rota no cuenta', () => {
    const viejas = oldPending(
      [
        cuenta(haceDias(OLD_PENDING_DAYS)),
        cuenta(haceDias(6)),
        cuenta(haceDias(30), 'activa'),
        cuenta('rota'),
      ],
      NOW,
    );
    expect(viejas).toHaveLength(1);
    expect(viejas[0]?.domain).toBe('ejemplo.com');
  });
  it('sin viejas no ofrece nada; con una, en chat la descarta el dueño y en cli es la orden', () => {
    expect(oldPendingOffer([], NOW)).toBe('');
    const una = [cuenta(haceDias(9))];
    expect(oldPendingOffer(una, NOW)).toContain('descarta lo de ejemplo.com');
    expect(oldPendingOffer(una, NOW)).toContain(`más de ${OLD_PENDING_DAYS} días`);
    expect(oldPendingOffer(una, NOW, true)).toContain('pa cuentas descartar ejemplo.com');
  });
  it('con varias las nombra a todas', () => {
    const otra = { ...cuenta(haceDias(8)), domain: 'otra.net' };
    const oferta = oldPendingOffer([cuenta(haceDias(9)), otra], NOW);
    expect(oferta).toContain('2 altas a medias');
    expect(oferta).toContain('ejemplo.com');
    expect(oferta).toContain('otra.net');
  });
});
