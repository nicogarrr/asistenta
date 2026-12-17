import { createHmac, randomUUID } from 'node:crypto';
import {
  type Corte,
  equiposMencionados,
  PasosEncargo,
  presentarCorte,
  resumenCorte,
} from '../core/pasos-encargo.js';
import type { Store } from '../db.js';
import type { ChatsPrincipales } from '../tasks/board.js';

export type PanelEncargos = { kind: 'start'; token: string } | { kind: 'off' | 'problem' };
type Cuenta = ChatsPrincipales['cuenta'];
type Guardia = { id: string; inicio: number; corte: Corte };
const DIA = 24 * 60 * 60_000;
const clave = (cuenta: Cuenta) => `encargo:v1:${cuenta}`;
const CONSULTA =
  /^(?:\/encargo|¿?(?:cu[aá]l es el )?estado del [uú]ltimo encargo(?: entre dispositivos)?[.?!]?)$/iu;

export type VistaEncargo = { inicio: number; pasos: string[]; parcial: boolean };

// Una foto del último turno por cada chat principal, no una cola de trabajos.
// El id evita que un cierre tardío pise el turno nuevo. Ni claves de gestos
// ni instrucciones ni resultados crudos pasan a kv. Rotar token o titular
// invalida la lectura. No activa el diario ni el ejecutor de PA_RECUPERACION.
export function crearEncargos(
  store: Pick<Store, 'kvGet' | 'kvSet'>,
  panel: PanelEncargos,
  titular: number | null,
  ahora: () => number = Date.now,
) {
  const llave =
    panel.kind === 'start' && panel.token && titular && Number.isSafeInteger(titular) && titular > 0
      ? createHmac('sha256', panel.token).update(`asistenta:encargos:v1:${titular}`).digest()
      : null;
  const firma = (cuenta: Cuenta, cuerpo: string) => {
    if (!llave) throw new Error('El panel no tiene titular.');
    return createHmac('sha256', llave)
      .update(clave(cuenta))
      .update('\0')
      .update(cuerpo)
      .digest('hex');
  };
  const actual = new Map<Cuenta, string>();
  const sinGuardar = new Set<Cuenta>();

  const leer = (cuenta: Cuenta): Guardia | null => {
    try {
      if (sinGuardar.has(cuenta)) return null;
      const dato = store.kvGet(clave(cuenta));
      if (!dato || dato.length > 8192) return null;
      const { cuerpo, sello } = JSON.parse(dato);
      if (typeof cuerpo !== 'string' || sello !== firma(cuenta, cuerpo)) return null;
      const r: Guardia = JSON.parse(cuerpo);
      if (actual.has(cuenta) && actual.get(cuenta) !== r.id) return null;
      const edad = ahora() - r.inicio;
      return edad >= 0 && edad < DIA ? r : null;
    } catch {
      return null;
    }
  };

  function iniciar(
    ambito: ChatsPrincipales | undefined,
    texto: string,
    vigente: () => boolean,
  ): PasosEncargo | undefined {
    if (!llave || !ambito || ambito.owner !== titular || !vigente()) return;
    const equipos = equiposMencionados(texto);
    if (equipos.length < 2) return;
    const cuenta = ambito.cuenta;
    const id = randomUUID();
    const inicio = ahora();
    actual.set(cuenta, id);
    return new PasosEncargo(equipos, (corte) => {
      if (!vigente()) return;
      if (actual.get(cuenta) !== id) return;
      try {
        const cuerpo = JSON.stringify({ id, inicio, corte });
        store.kvSet(clave(cuenta), JSON.stringify({ cuerpo, sello: firma(cuenta, cuerpo) }));
        sinGuardar.delete(cuenta);
      } catch {
        // No mostrar como actual una foto anterior si no se ha podido guardar.
        sinGuardar.add(cuenta);
      }
    });
  }

  function recientes(owner: number | null): Guardia[] {
    if (!llave || owner !== titular) return [];
    return [leer('dm'), leer('main')]
      .filter((r): r is Guardia => !!r)
      .sort((a, b) => b.inicio - a.inicio);
  }
  function ver(owner: number | null): VistaEncargo[] {
    return recientes(owner).map(({ inicio, corte }) => ({
      inicio,
      pasos: presentarCorte(corte),
      parcial: corte.parcial,
    }));
  }

  function consulta(texto: string, owner: number | null, signal?: AbortSignal): string | null {
    if (!CONSULTA.test(texto.trim())) return null;
    const ultimo = signal && !signal.aborted ? recientes(owner)[0] : null;
    if (!ultimo) return 'No tengo un estado reciente que pueda mostrarte.';
    const hora = new Date(ultimo.inicio).toLocaleTimeString('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return (
      'En el último registro de las ' +
      hora +
      ', ' +
      resumenCorte(ultimo.corte) +
      '. Comprueba los pasos dudosos antes de repetirlos.'
    );
  }

  return { iniciar, ver, consulta };
}
export type Encargos = ReturnType<typeof crearEncargos>;
