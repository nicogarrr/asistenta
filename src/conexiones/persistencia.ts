import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setAsideCorrupt, uniqueTmpPath } from '../fs-tmp.js';
import { log } from '../log.js';
import { CONECTORES, type Estado, type Ficha } from './ficha.js';

/**
 * Persistencia de las fichas de /conexiones. Guarda SOLO metadatos (id, conector, cuenta,
 * estado, alcances, recursos, fechas): jamás un token, que vive únicamente en el vault.
 * Sin esto, un reinicio borraba las fichas y dejaba tokens huérfanos en el vault.
 */
export interface PersistenciaFichas {
  /** Fichas guardadas, ya validadas. Un fichero ilegible se aparta y se arranca vacío. */
  cargar(): Ficha[];
  /** Escribe todas las fichas de forma atómica. Puede lanzar: quien llama decide. */
  guardar(fichas: readonly Ficha[]): void;
}

const ESTADOS: readonly Estado[] = [
  'no_conectada',
  'pendiente',
  'conectada',
  'caducada',
  'revocada',
];
const ID_VALIDO = /^[a-z0-9-]{1,40}$/;

const fecha = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/** Una ficha del disco, o null si no vale. Nunca concede más de lo que v1 permite (solo leer). */
export function fichaValida(raw: unknown): Ficha | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !ID_VALIDO.test(r.id)) return null;
  if (typeof r.conector !== 'string' || !CONECTORES.includes(r.conector as Ficha['conector']))
    return null;
  if (typeof r.estado !== 'string' || !ESTADOS.includes(r.estado as Estado)) return null;
  if (typeof r.cuenta !== 'string') return null;
  if (!Array.isArray(r.alcances) || !Array.isArray(r.recursos)) return null;
  const recursos = r.recursos.filter((x): x is string => typeof x === 'string' && x !== '');
  const estado = r.estado as Estado;
  const alcances = r.alcances.includes('leer') && estado === 'conectada' ? (['leer'] as const) : [];
  return {
    id: r.id,
    conector: r.conector as Ficha['conector'],
    cuenta: r.cuenta,
    estado,
    alcances: [...alcances],
    recursos: estado === 'conectada' ? recursos : [],
    conectadaEn: fecha(r.conectadaEn),
    ultimoUso: fecha(r.ultimoUso),
    revocadaEn: fecha(r.revocadaEn),
    tokenSinBorrar: r.tokenSinBorrar === true,
  };
}

export function persistenciaEnFichero(file: string): PersistenciaFichas {
  // Si el fichero estaba corrupto y no se pudo apartar, NO se escribe encima: sería perder la copia.
  let bloqueado = false;
  return {
    cargar() {
      if (!existsSync(file)) return [];
      let datos: unknown;
      try {
        datos = JSON.parse(readFileSync(file, 'utf8'));
        const f = (datos as { v?: unknown; fichas?: unknown } | null)?.fichas;
        if ((datos as { v?: unknown } | null)?.v !== 1 || !Array.isArray(f))
          throw new Error('forma');
      } catch {
        try {
          const copia = setAsideCorrupt(file);
          log.warn('conexiones: fichero de fichas ilegible, apartado', { copia });
        } catch (e) {
          bloqueado = true;
          log.warn('conexiones: fichero de fichas ilegible y no se pudo apartar', {
            err: e instanceof Error ? e.message : String(e),
          });
        }
        return [];
      }
      const vistos = new Set<string>();
      const out: Ficha[] = [];
      let descartadas = 0;
      for (const raw of (datos as { fichas: unknown[] }).fichas) {
        const f = fichaValida(raw);
        if (!f || vistos.has(f.id)) {
          descartadas++;
          continue;
        }
        vistos.add(f.id);
        out.push(f);
      }
      if (descartadas > 0)
        log.warn('conexiones: fichas descartadas por no ser válidas', { descartadas });
      return out;
    },
    guardar(fichas) {
      if (bloqueado)
        throw new Error(
          'el fichero de fichas está corrupto y no se pudo apartar: no se sobrescribe',
        );
      mkdirSync(dirname(file), { recursive: true });
      const tmp = uniqueTmpPath(file);
      writeFileSync(tmp, `${JSON.stringify({ v: 1, fichas }, null, 2)}\n`, { mode: 0o600 });
      try {
        chmodSync(tmp, 0o600);
      } catch {
        // Windows: sin permisos POSIX.
      }
      renameSync(tmp, file);
    },
  };
}
