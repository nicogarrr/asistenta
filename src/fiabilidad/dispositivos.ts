/**
 * Emparejamiento de dispositivos, tras flag y apagado por defecto.
 *
 * Un dispositivo nuevo (móvil, portátil, tele) se empareja con un código
 * corto de un solo uso que genera el dueño en su PC. Reglas duras:
 * - Solo con PA_DISPOSITIVOS=1 exacto (interruptor de seguridad: no pasa
 *   por envSwitch, igual que PA_CORREO_CANAL).
 * - En disco solo vive el SHA-256 del código, nunca el código.
 * - El código caduca a los 10 minutos y muere tras 5 intentos fallidos.
 * - Canjearlo lo consume: un código, un dispositivo.
 * - Revocar un dispositivo es inmediato y queda registrado.
 *
 * Estado puro y serializable: quien lo guarda en disco es el comando.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const CODIGO_CADUCA_MS = 10 * 60 * 1000;
export const MAX_INTENTOS_CODIGO = 5;

export interface Dispositivo {
  id: string;
  nombre: string;
  creadoMs: number;
  ultimoUsoMs?: number;
  revocadoMs?: number;
}

export interface CodigoPendiente {
  id: string;
  nombre: string;
  /** SHA-256 hex del código normalizado. El código en claro no se guarda. */
  hash: string;
  caducaMs: number;
  intentos: number;
}

export interface EstadoDispositivos {
  dispositivos: Dispositivo[];
  pendientes: CodigoPendiente[];
}

export const ESTADO_DISPOSITIVOS_VACIO: EstadoDispositivos = {
  dispositivos: [],
  pendientes: [],
};

/** Interruptor de seguridad: solo el valor exacto «1» enciende el emparejamiento. */
export function dispositivosActivos(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_DISPOSITIVOS === '1';
}

const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sin 0/O/1/I/L: se dicta sin dudar

function normalizarCodigo(codigo: string): string {
  return codigo.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashCodigo(codigo: string): string {
  return createHash('sha256').update(normalizarCodigo(codigo)).digest('hex');
}

function codigoDesdeBytes(bytes: Uint8Array): string {
  const chars = [...bytes.slice(0, 8)].map((b) => ALFABETO[b % ALFABETO.length]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

export interface CodigoCreado {
  estado: EstadoDispositivos;
  /** Solo se enseña una vez, al crearlo. */
  codigo: string;
  caducaMs: number;
}

/**
 * Crea un código para un dispositivo con nombre. Los pendientes caducados
 * se limpian de paso. `aleatorio` es inyectable para tests deterministas.
 */
export function crearCodigoDispositivo(
  estado: EstadoDispositivos,
  nombre: string,
  ahora: number,
  aleatorio: (n: number) => Uint8Array = (n) => randomBytes(n),
): CodigoCreado {
  const limpio = nombre.trim().slice(0, 60);
  if (!limpio) throw new Error('ponle un nombre al dispositivo, por ejemplo «móvil»');
  const bytes = aleatorio(16);
  const codigo = codigoDesdeBytes(bytes);
  const id = Buffer.from(bytes.slice(8, 14)).toString('hex');
  const caducaMs = ahora + CODIGO_CADUCA_MS;
  return {
    codigo,
    caducaMs,
    estado: {
      dispositivos: estado.dispositivos,
      pendientes: [
        ...estado.pendientes.filter((p) => p.caducaMs > ahora),
        { id, nombre: limpio, hash: hashCodigo(codigo), caducaMs, intentos: 0 },
      ],
    },
  };
}

export type ResultadoCanje =
  | { ok: true; estado: EstadoDispositivos; dispositivo: Dispositivo }
  | { ok: false; estado: EstadoDispositivos; motivo: string };

/** Canjea un código: si acierta, nace el dispositivo y el código muere. */
export function canjearCodigoDispositivo(
  estado: EstadoDispositivos,
  codigo: string,
  ahora: number,
): ResultadoCanje {
  const hash = Buffer.from(hashCodigo(codigo), 'hex');
  let acertado: CodigoPendiente | undefined;
  const pendientes: CodigoPendiente[] = [];
  for (const p of estado.pendientes) {
    if (p.caducaMs <= ahora) continue; // caducado: fuera, sin contar intento
    const guardado = Buffer.from(p.hash, 'hex');
    const coincide = guardado.length === hash.length && timingSafeEqual(guardado, hash);
    if (coincide && !acertado) {
      acertado = p;
      continue; // consumido: no vuelve a la lista
    }
    // Cada fallo suma a todos los pendientes vivos: adivinar a ciegas quema
    // los códigos legítimos, que es justo lo que queremos (se genera otro).
    const intentos = p.intentos + (coincide ? 0 : 1);
    if (intentos < MAX_INTENTOS_CODIGO) pendientes.push({ ...p, intentos });
  }
  if (!acertado) {
    return {
      ok: false,
      estado: { dispositivos: estado.dispositivos, pendientes },
      motivo: 'ese código no vale (o ya caducó): genera uno nuevo en el PC',
    };
  }
  const dispositivo: Dispositivo = {
    id: acertado.id,
    nombre: acertado.nombre,
    creadoMs: ahora,
    ultimoUsoMs: ahora,
  };
  return {
    ok: true,
    dispositivo,
    estado: {
      dispositivos: [...estado.dispositivos, dispositivo],
      pendientes,
    },
  };
}

/** Revoca por id; devuelve el estado nuevo o el mismo si no existía/ya estaba. */
export function revocarDispositivo(
  estado: EstadoDispositivos,
  id: string,
  ahora: number,
): EstadoDispositivos {
  return {
    pendientes: estado.pendientes,
    dispositivos: estado.dispositivos.map((d) =>
      d.id === id && d.revocadoMs === undefined ? { ...d, revocadoMs: ahora } : d,
    ),
  };
}

/** Lista para enseñar: sin hashes, con estado en llano. */
export function listarDispositivos(estado: EstadoDispositivos): string {
  const vivos = estado.dispositivos.filter((d) => d.revocadoMs === undefined);
  if (vivos.length === 0) return 'No hay dispositivos emparejados.';
  const lineas = vivos.map((d) => `• ${d.nombre} (${d.id})`);
  return ['Dispositivos emparejados:', ...lineas].join('\n');
}

/** Valida lo leído de disco: cualquier forma rara vuelve al estado vacío. */
export function parseEstadoDispositivos(raw: unknown): EstadoDispositivos {
  if (!raw || typeof raw !== 'object') return ESTADO_DISPOSITIVOS_VACIO;
  const r = raw as Record<string, unknown>;
  const dispositivos = Array.isArray(r.dispositivos)
    ? r.dispositivos.filter(
        (d): d is Dispositivo =>
          !!d &&
          typeof d === 'object' &&
          typeof (d as Dispositivo).id === 'string' &&
          typeof (d as Dispositivo).nombre === 'string' &&
          typeof (d as Dispositivo).creadoMs === 'number',
      )
    : [];
  const pendientes = Array.isArray(r.pendientes)
    ? r.pendientes.filter(
        (p): p is CodigoPendiente =>
          !!p &&
          typeof p === 'object' &&
          typeof (p as CodigoPendiente).hash === 'string' &&
          typeof (p as CodigoPendiente).caducaMs === 'number',
      )
    : [];
  return { dispositivos, pendientes };
}
