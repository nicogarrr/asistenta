import { createHmac, randomUUID } from 'node:crypto';
import {
  type Corte,
  equiposMencionados,
  PasosEncargo,
  presentarCorte,
  resumenCorte,
} from '../core/pasos-encargo.js';
import type { Store } from '../db.js';
import type { RecibosFinalesMovil } from '../movil/recibos.js';
import { TTL_CLAVE_FINAL_MS } from '../movil/run-guard.js';
import type { ChatsPrincipales } from '../tasks/board.js';

export type PanelEncargos = { kind: 'start'; token: string } | { kind: 'off' | 'problem' };
type Cuenta = ChatsPrincipales['cuenta'];
type Registro = Pick<RecibosFinalesMovil, 'vincularPasoIphone' | 'consultarPasoIphone'>;
type Vinculo = { indice: number; contexto: string; huella: string };
type Guardia = { id: string; inicio: number; corte: Corte; vinculo?: Vinculo };
type Opcion = { paso: number; ref: string };
export type EstadoLocal = { estado: 'pendiente' | 'verificado' };
export type SolicitudLocal = { tipo: 'recibo-iphone-local'; ref: string; confirmado: true };
const esReferencia = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);

export function esSolicitudLocal(v: unknown): v is SolicitudLocal {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    Object.keys(r).length === 3 &&
    Object.hasOwn(r, 'tipo') &&
    Object.hasOwn(r, 'ref') &&
    Object.hasOwn(r, 'confirmado') &&
    r.tipo === 'recibo-iphone-local' &&
    r.confirmado === true &&
    esReferencia(r.ref)
  );
}
const DIA = 24 * 60 * 60_000;
const clave = (cuenta: Cuenta) => `encargo:v1:${cuenta}`;
const CONSULTA =
  /^(?:\/encargo|¿?(?:cu[aá]l es el )?estado del [uú]ltimo encargo(?: entre dispositivos)?[.?!]?)$/iu;

export type VistaEncargo = {
  inicio: number;
  referencia: string;
  pasos: string[];
  parcial: boolean;
  local?: Opcion;
};

// Una foto del último turno por cada chat principal, no una cola de trabajos.
// El id evita que un cierre tardío pise el turno nuevo. Ni claves de gestos
// ni instrucciones ni resultados crudos pasan a kv. Rotar token o titular
// invalida la lectura. No activa el diario ni el ejecutor de PA_RECUPERACION.
export function crearEncargos(
  store: Pick<Store, 'kvGet' | 'kvSet'> & Partial<Pick<Store, 'kvReemplazarSi'>>,
  panel: PanelEncargos,
  titular: number | null,
  ahora: () => number = Date.now,
  registro?: () => Registro | undefined,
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
  const empaquetar = (cuenta: Cuenta, r: Guardia) => {
    const cuerpo = JSON.stringify(r);
    return JSON.stringify({ cuerpo, sello: firma(cuenta, cuerpo) });
  };
  const contexto = (id: string, indice: number, pestana: string) =>
    firma('dm', JSON.stringify(['recibo-iphone-local', id, indice, pestana]));
  let permiso: { id: string; huella: string; ref: string; emitido: number } | undefined;
  let revocado: string | undefined;
  const actual = new Map<Cuenta, string>();
  const sinGuardar = new Set<Cuenta>();

  const leer = (cuenta: Cuenta, enFallo?: () => void): Guardia | null => {
    try {
      if (sinGuardar.has(cuenta)) {
        enFallo?.();
        return null;
      }
      const dato = store.kvGet(clave(cuenta));
      if (!dato || dato.length > 8192) return null;
      const { cuerpo, sello } = JSON.parse(dato);
      if (typeof cuerpo !== 'string' || sello !== firma(cuenta, cuerpo)) return null;
      const r: Guardia = JSON.parse(cuerpo);
      if (cuenta !== 'dm') delete r.vinculo;
      if (actual.has(cuenta) && actual.get(cuenta) !== r.id) return null;
      const edad = ahora() - r.inicio;
      return edad >= 0 && edad < DIA ? r : null;
    } catch {
      enFallo?.();
      return null;
    }
  };

  function iniciar(
    ambito: ChatsPrincipales | undefined,
    texto: string,
    vigente: () => boolean,
    pestana?: string,
  ): PasosEncargo | undefined {
    if (!llave || !ambito || ambito.owner !== titular || !vigente()) return;
    // Otro encargo o una rectificación del dueño desplaza la opción anterior.
    revocar();
    const equipos = equiposMencionados(texto);
    if (equipos.length < 2) return;
    const cuenta = ambito.cuenta;
    const id = randomUUID();
    const inicio = ahora();
    actual.set(cuenta, id);
    let vinculo: Vinculo | undefined;
    let candidatos = 0;
    let guardado: string | undefined;
    if (cuenta === 'dm') permiso = undefined;
    return new PasosEncargo(equipos, (corte, comprobante) => {
      if (!vigente()) return;
      if (actual.get(cuenta) !== id) return;
      try {
        if (comprobante && cuenta === 'dm' && esReferencia(pestana)) {
          vinculo = undefined;
          if (++candidatos === 1 && comprobante.id) {
            const indice = comprobante.indice;
            const marca = contexto(id, indice, pestana);
            const huella = registro?.()?.vincularPasoIphone(comprobante.id, marca);
            if (huella) vinculo = { indice, contexto: marca, huella };
          }
        }
        if (
          revocado === id ||
          corte.parcial ||
          (vinculo && corte.pasos[vinculo.indice]?.estado !== 'incierto')
        )
          vinculo = undefined;
        const dato = empaquetar(cuenta, { id, inicio, corte, vinculo });
        // Un cierre tardío no puede volver a publicar una opción ya consumida,
        // ni pisar un turno que ha sustituido al nuestro desde otro proceso.
        if (guardado && store.kvReemplazarSi) {
          if (!store.kvReemplazarSi(clave(cuenta), guardado, dato)) return;
        } else store.kvSet(clave(cuenta), dato);
        if (cuenta === 'dm' && esReferencia(pestana)) guardado = dato;
        sinGuardar.delete(cuenta);
      } catch {
        // No mostrar como actual una foto anterior si no se ha podido guardar.
        sinGuardar.add(cuenta);
      }
    });
  }

  function recientes(owner: number | null, enFallo?: () => void): Guardia[] {
    if (!llave || owner !== titular) return [];
    return [leer('dm', enFallo), leer('main', enFallo)]
      .filter((r): r is Guardia => !!r)
      .sort((a, b) => b.inicio - a.inicio);
  }
  // Solo para enlazar a la fila exacta del registro ya visible de ese dueño.
  // No es una capacidad; ningún endpoint recibe o resuelve este fragmento.
  const referencia = (r: Guardia) =>
    firma('dm', JSON.stringify(['ancla-encargo', r.id])).slice(0, 24);

  function paraSeguimiento(owner: number | null) {
    let incompleto = false;
    const registros = recientes(owner, () => {
      incompleto = true;
    }).map((r) => ({
      inicio: r.inicio,
      referencia: referencia(r),
      parcial: r.corte.parcial,
      estados: r.corte.pasos.map((paso) => paso.estado),
    }));
    return { registros, incompleto };
  }

  // Solo después de arrancar de nuevo, y solo para la pestaña que inició
  // el chat del panel. GET no abre el registro de recibos ni usa el puente.
  function admisible(r: Guardia, pestana?: string): r is Guardia & { vinculo: Vinculo } {
    const v = r.vinculo;
    if (
      !v ||
      !registro ||
      !store.kvReemplazarSi ||
      !esReferencia(pestana) ||
      actual.has('dm') ||
      revocado === r.id ||
      r.corte.parcial ||
      ahora() - r.inicio >= TTL_CLAVE_FINAL_MS ||
      v.contexto !== contexto(r.id, v.indice, pestana)
    )
      return false;
    const paso = r.corte.pasos[v.indice];
    return paso?.equipo === 'iphone' && paso.operacion === 'gesto' && paso.estado === 'incierto';
  }

  function caducado(emitido: number): boolean {
    const edad = ahora() - emitido;
    return edad < 0 || edad >= 120_000;
  }

  function ver(owner: number | null, pestana?: string): VistaEncargo[] {
    return recientes(owner).map((r) => {
      const vista: VistaEncargo = {
        inicio: r.inicio,
        referencia: referencia(r),
        pasos: presentarCorte(r.corte),
        parcial: r.corte.parcial,
      };
      if (admisible(r, pestana)) {
        const { huella, indice } = r.vinculo;
        if (
          !permiso ||
          permiso.id !== r.id ||
          permiso.huella !== huella ||
          caducado(permiso.emitido)
        )
          permiso = { id: r.id, huella, ref: randomUUID().replaceAll('-', ''), emitido: ahora() };
        vista.local = { paso: indice + 1, ref: permiso.ref };
      }
      return vista;
    });
  }

  // Quita la opción antes de leer. El CAS también excluye otro proceso o un
  // turno que haya sustituido el registro. Si falla, no se consulta nada.
  function retirar(r: Guardia): boolean {
    permiso = undefined;
    revocado = r.id;
    try {
      return !!store.kvReemplazarSi?.(
        clave('dm'),
        empaquetar('dm', r),
        empaquetar('dm', { ...r, vinculo: undefined }),
      );
    } catch {
      return false;
    }
  }

  function revocar(): void {
    permiso = undefined;
    const r = leer('dm');
    if (r?.vinculo) retirar(r);
  }

  function comprobar(
    owner: number | null,
    pestana: string | undefined,
    pedido: unknown,
    signal: AbortSignal,
  ): EstadoLocal | null {
    if (
      !llave ||
      owner !== titular ||
      !signal ||
      signal.aborted ||
      !esSolicitudLocal(pedido) ||
      !permiso ||
      permiso.ref !== pedido.ref ||
      caducado(permiso.emitido)
    )
      return null;
    const r = leer('dm');
    if (!r || r.id !== permiso.id || !admisible(r, pestana) || permiso.huella !== r.vinculo.huella)
      return null;
    const emitido = permiso.emitido;
    if (
      !retirar(r) ||
      signal.aborted ||
      caducado(emitido) ||
      ahora() - r.inicio >= TTL_CLAVE_FINAL_MS
    )
      return null;
    try {
      const estado = registro?.()?.consultarPasoIphone(r.vinculo.huella, r.vinculo.contexto);
      if (signal.aborted || caducado(emitido) || ahora() - r.inicio >= TTL_CLAVE_FINAL_MS)
        return null;
      return estado === 'pendiente' || estado === 'verificado' ? { estado } : null;
    } catch {
      return null;
    }
  }

  function textoEstado(owner: number | null, exigirLectura = false): string | null {
    let inaccesible = false;
    const ultimo = recientes(owner, () => {
      inaccesible = true;
    })[0];
    if (inaccesible && exigirLectura) return null;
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

  function consulta(texto: string, owner: number | null, signal?: AbortSignal): string | null {
    if (!CONSULTA.test(texto.trim())) return null;
    return textoEstado(signal && !signal.aborted ? owner : null);
  }

  return { iniciar, ver, paraSeguimiento, textoEstado, consulta, comprobar, revocar };
}
export type Encargos = ReturnType<typeof crearEncargos>;
