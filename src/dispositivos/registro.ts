/**
 * Marco de dispositivos emparejados (móvil, reloj, altavoz…), tras el
 * interruptor PA_DISPOSITIVOS (apagado por defecto).
 *
 * Hasta ahora cada dispositivo era un apaño suelto (el iPhone por WDA, la tele
 * por cast, el altavoz por LAN) sin una noción común de «este aparato es mío,
 * puede hacer esto y puedo revocarlo». Este módulo es esa noción común, y
 * nada más: no abre sockets ni habla con ningún aparato. Quien transporte
 * (HTTP local, Tailscale, BLE…) autentica contra este registro y pregunta
 * `authorize()` antes de actuar.
 *
 * Reglas de seguridad, en orden:
 * 1. **Apagado salvo PA_DISPOSITIVOS=1.** `openDeviceRegistry()` devuelve
 *    `null` con el interruptor apagado: sin opt-in no hay registro ni
 *    emparejamientos posibles.
 * 2. **Ni el código ni el secreto se guardan en claro.** En disco solo van
 *    hashes SHA-256; el secreto del dispositivo se enseña una vez, al
 *    confirmar el emparejamiento, y no se puede recuperar después.
 * 3. **El código de emparejamiento caduca y se quema.** Diez minutos, un solo
 *    uso, cinco intentos: pasado eso hay que generar otro desde el dueño.
 * 4. **Revocar es inmediato y definitivo.** Un dispositivo revocado no
 *    autentica aunque presente el secreto correcto; volver exige emparejar
 *    de nuevo con un código nuevo.
 * 5. **Capacidades explícitas.** Emparejar no da «todo»: cada dispositivo
 *    nace con la lista de capacidades que el dueño aprobó al generar el
 *    código, y `authorize()` exige la capacidad concreta.
 *
 * Es el ÚNICO dueño del concepto «dispositivo emparejado» (ronda 3): el
 * antiguo `fiabilidad/dispositivos.ts` era un segundo registro más débil
 * (sin secreto ni capacidades) con su propio estado en fiabilidad.json.
 * Ya no existe: `pa fiabilidad dispositivos` delega aquí y el estado
 * legado se migra con `importLegacy()` (ver abajo).
 */

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type DeviceKind = 'movil' | 'ordenador' | 'reloj' | 'altavoz' | 'tv' | 'otro';

/** Lo que un dispositivo puede pedir. Añadir una capacidad es añadirla aquí. */
export type DeviceCapability =
  | 'avisos' // recibir avisos proactivos
  | 'voz' // mandar audio y recibir respuesta hablada
  | 'ubicacion' // aportar su ubicación
  | 'calendario' // aportar/leer eventos
  | 'contactos' // aportar contactos
  | 'archivos' // subir/bajar archivos
  | 'control'; // pedir acciones sobre el PC (la más sensible)

export const DEVICE_CAPABILITIES: readonly DeviceCapability[] = [
  'avisos',
  'voz',
  'ubicacion',
  'calendario',
  'contactos',
  'archivos',
  'control',
];

/** Vista pública de un dispositivo: nunca lleva hashes ni secretos. */
export interface PairedDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  capabilities: DeviceCapability[];
  /** Usuario al que pertenece (usuarios/roles.ts); null = solo del dueño, como antes. */
  usuarioId?: string | null;
  pairedAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

interface StoredDevice extends PairedDevice {
  secretHash: string;
}

interface PendingPairing {
  codeHash: string;
  capabilities: DeviceCapability[];
  expiresAt: number;
  attempts: number;
  /** Nombre/tipo que el dueño dio al generar el código (superficie CLI). */
  name?: string;
  kind?: DeviceKind;
  usuarioId?: string | null;
}

interface RegistryFile {
  version: 1;
  devices: StoredDevice[];
  pending: PendingPairing | null;
}

/**
 * Fichero del registro dentro del directorio de estado. Una sola constante
 * para todas las superficies (CLI `pa dispositivos`, transporte de nodos):
 * dos literales sueltos acabarían en dos registros que no se ven.
 */
export const DISPOSITIVOS_FILE = 'dispositivos.json';

/** Vida del código de emparejamiento. */
export const PAIRING_TTL_MS = 10 * 60_000;
/** Intentos de código antes de quemar el emparejamiento pendiente. */
export const PAIRING_MAX_ATTEMPTS = 5;

const hash = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

function hashEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

const plainCode = (code: string): string => code.replace(/\D/g, '');

function cleanCapabilities(values: readonly string[]): DeviceCapability[] {
  const wanted = new Set(values);
  return DEVICE_CAPABILITIES.filter((c) => wanted.has(c));
}

function isStoredDevice(value: unknown): value is StoredDevice {
  if (typeof value !== 'object' || value === null) return false;
  const d = value as Record<string, unknown>;
  return (
    typeof d.id === 'string' &&
    typeof d.name === 'string' &&
    typeof d.secretHash === 'string' &&
    Array.isArray(d.capabilities)
  );
}

export type ConfirmPairingResult =
  | { ok: true; device: PairedDevice; secret: string }
  | {
      ok: false;
      reason: 'sin-emparejamiento' | 'caducado' | 'codigo-incorrecto' | 'demasiados-intentos';
    };

export interface DeviceRegistryOptions {
  now?: () => number;
}

export class DeviceRegistry {
  readonly #file: string;
  readonly #now: () => number;
  #state: RegistryFile;
  /** True si el fichero estaba corrupto y se apartó para empezar de cero. */
  readonly recoveredFromCorruption: boolean;

  constructor(file: string, options: DeviceRegistryOptions = {}) {
    this.#file = file;
    this.#now = options.now ?? Date.now;
    const loaded = this.#load();
    this.#state = loaded.state;
    this.recoveredFromCorruption = loaded.corrupt;
  }

  #load(): { state: RegistryFile; corrupt: boolean } {
    const empty: RegistryFile = { version: 1, devices: [], pending: null };
    if (!existsSync(this.#file)) return { state: empty, corrupt: false };
    try {
      const parsed = JSON.parse(readFileSync(this.#file, 'utf8')) as Partial<RegistryFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.devices)) throw new Error('formato');
      return {
        state: {
          version: 1,
          devices: parsed.devices.filter(isStoredDevice),
          pending:
            parsed.pending && typeof parsed.pending.codeHash === 'string' ? parsed.pending : null,
        },
        corrupt: false,
      };
    } catch {
      // Un registro corrupto no debe autenticar a nadie ni perderse en
      // silencio: se aparta con marca de tiempo y se empieza vacío (todos
      // los dispositivos tendrán que emparejarse de nuevo, que es lo seguro).
      try {
        renameSync(this.#file, `${this.#file}.corrupto-${this.#now()}`);
      } catch {
        // Si ni apartarlo se puede, el siguiente guardado lo sobrescribe.
      }
      return { state: empty, corrupt: true };
    }
  }

  /**
   * Relee el fichero antes de operar: el daemon y `pa dispositivos` son
   * procesos distintos sobre el mismo registro. Sin esto, revocar desde la
   * CLI no cortaba nada en el daemon (seguía autenticando con su copia en
   * memoria) y su siguiente guardado resucitaba al revocado y pisaba
   * emparejamientos hechos fuera. Si el fichero desapareció o se corrompió
   * entre medias, se conserva el estado en memoria (no se inventa un vacío
   * que autentique a nadie nuevo ni borre revocaciones conocidas).
   */
  #reload(): void {
    if (!existsSync(this.#file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.#file, 'utf8')) as Partial<RegistryFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.devices)) return;
      this.#state = {
        version: 1,
        devices: parsed.devices.filter(isStoredDevice),
        pending:
          parsed.pending && typeof parsed.pending.codeHash === 'string' ? parsed.pending : null,
      };
    } catch {
      // Corrupto a mitad de camino: manda lo último bueno conocido.
    }
  }

  #save(): void {
    mkdirSync(dirname(this.#file), { recursive: true });
    const tmp = `${this.#file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(this.#state, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.#file);
  }

  /**
   * Genera el código que el dueño teclea en el dispositivo. Sustituye a
   * cualquier emparejamiento pendiente: solo puede haber uno vivo.
   */
  beginPairing(
    capabilities: readonly DeviceCapability[],
    info: { name?: string; kind?: DeviceKind; usuarioId?: string | null } = {},
  ): { code: string; expiresAt: number } {
    this.#reload();
    const digits = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = this.#now() + PAIRING_TTL_MS;
    this.#state.pending = {
      codeHash: hash(digits),
      capabilities: cleanCapabilities(capabilities),
      expiresAt,
      attempts: 0,
      ...(info.name?.trim() ? { name: info.name.trim().slice(0, 80) } : {}),
      ...(info.kind ? { kind: info.kind } : {}),
      ...(info.usuarioId ? { usuarioId: info.usuarioId } : {}),
    };
    this.#save();
    return { code: `${digits.slice(0, 3)}-${digits.slice(3)}`, expiresAt };
  }

  /** Cancela el emparejamiento pendiente, si lo hay. */
  cancelPairing(): void {
    this.#reload();
    if (this.#state.pending === null) return;
    this.#state.pending = null;
    this.#save();
  }

  /**
   * El dispositivo presenta el código y queda emparejado. Devuelve su secreto
   * una única vez: quien lo recibe debe guardarlo en el dispositivo, porque
   * aquí solo queda su hash.
   */
  confirmPairing(code: string, info?: { name: string; kind: DeviceKind }): ConfirmPairingResult {
    this.#reload();
    const pending = this.#state.pending;
    if (!pending) return { ok: false, reason: 'sin-emparejamiento' };
    if (this.#now() > pending.expiresAt) {
      this.#state.pending = null;
      this.#save();
      return { ok: false, reason: 'caducado' };
    }
    if (!hashEquals(hash(plainCode(code)), pending.codeHash)) {
      pending.attempts += 1;
      const burned = pending.attempts >= PAIRING_MAX_ATTEMPTS;
      if (burned) this.#state.pending = null;
      this.#save();
      return { ok: false, reason: burned ? 'demasiados-intentos' : 'codigo-incorrecto' };
    }
    const secret = randomBytes(32).toString('hex');
    const device: StoredDevice = {
      id: randomBytes(8).toString('hex'),
      name: (info?.name ?? pending.name ?? '').trim().slice(0, 80) || 'Dispositivo',
      kind: info?.kind ?? pending.kind ?? 'otro',
      capabilities: pending.capabilities,
      usuarioId: pending.usuarioId ?? null,
      pairedAt: this.#now(),
      lastSeenAt: this.#now(),
      revokedAt: null,
      secretHash: hash(secret),
    };
    this.#state.devices.push(device);
    this.#state.pending = null;
    this.#save();
    return { ok: true, device: publicView(device), secret };
  }

  /**
   * Autentica un dispositivo por id + secreto. Actualiza `lastSeenAt`.
   * Revocado o secreto incorrecto → `null`, sin distinguir el motivo hacia
   * fuera (no dar pistas a quien prueba secretos).
   */
  authenticate(id: string, secret: string): PairedDevice | null {
    this.#reload();
    const device = this.#state.devices.find((d) => d.id === id);
    if (!device || device.revokedAt !== null) return null;
    if (!hashEquals(hash(secret), device.secretHash)) return null;
    // lastSeenAt no merece un guardado (ni una carrera con la CLI) por
    // llamada: se refresca como mucho una vez por minuto.
    if (device.lastSeenAt === null || this.#now() - device.lastSeenAt >= 60_000) {
      device.lastSeenAt = this.#now();
      this.#save();
    }
    return publicView(device);
  }

  /** Autenticación + capacidad concreta: la pregunta que hace el transporte. */
  authorize(id: string, secret: string, capability: DeviceCapability): PairedDevice | null {
    const device = this.authenticate(id, secret);
    if (!device || !device.capabilities.includes(capability)) return null;
    return device;
  }

  /** Revoca un dispositivo. Devuelve false si no existía o ya estaba revocado. */
  revoke(id: string): boolean {
    this.#reload();
    const device = this.#state.devices.find((d) => d.id === id);
    if (!device || device.revokedAt !== null) return false;
    device.revokedAt = this.#now();
    this.#save();
    return true;
  }

  /**
   * Migración del registro legado de fiabilidad.json (ronda 3). Esos
   * dispositivos no tienen secreto ni capacidades: importarlos como vivos
   * sería inventar una credencial, así que entran REVOCADOS (conservan id,
   * nombre y fechas; no autentican con nada y hay que re-emparejarlos).
   * Los códigos pendientes legados se descartan: su hash no es canjeable
   * aquí y no traen capacidades aprobadas. Idempotente por id.
   */
  importLegacy(legacy: unknown): { importados: number; pendientesDescartados: number } {
    this.#reload();
    if (!legacy || typeof legacy !== 'object') return { importados: 0, pendientesDescartados: 0 };
    const r = legacy as Record<string, unknown>;
    const pendientesDescartados = Array.isArray(r.pendientes) ? r.pendientes.length : 0;
    let importados = 0;
    if (Array.isArray(r.dispositivos)) {
      for (const raw of r.dispositivos) {
        if (!raw || typeof raw !== 'object') continue;
        const d = raw as Record<string, unknown>;
        if (typeof d.id !== 'string' || !d.id || typeof d.nombre !== 'string') continue;
        if (this.#state.devices.some((x) => x.id === d.id)) continue;
        const creado = typeof d.creadoMs === 'number' ? d.creadoMs : this.#now();
        this.#state.devices.push({
          id: d.id,
          name: d.nombre.trim().slice(0, 80) || 'Dispositivo',
          kind: 'otro',
          capabilities: [],
          usuarioId: null,
          pairedAt: creado,
          lastSeenAt: typeof d.ultimoUsoMs === 'number' ? d.ultimoUsoMs : null,
          revokedAt: typeof d.revocadoMs === 'number' ? d.revocadoMs : this.#now(),
          // Secreto aleatorio desconocido: nadie puede autenticar con él.
          secretHash: hash(randomBytes(32).toString('hex')),
        });
        importados += 1;
      }
    }
    if (importados > 0) this.#save();
    return { importados, pendientesDescartados };
  }

  /** Todos los dispositivos (incluidos revocados), sin hashes. */
  list(): PairedDevice[] {
    this.#reload();
    return this.#state.devices.map(publicView);
  }

  /** Solo los que pueden autenticarse ahora mismo. */
  active(): PairedDevice[] {
    return this.list().filter((d) => d.revokedAt === null);
  }
}

function publicView(device: StoredDevice): PairedDevice {
  const { secretHash: _secretHash, ...view } = device;
  return { ...view, capabilities: [...view.capabilities], usuarioId: view.usuarioId ?? null };
}

/** PA_DISPOSITIVOS viene apagado: sin opt-in explícito no hay dispositivos. */
export function dispositivosEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // Interruptor de seguridad: solo «1» exacto.
  return env.PA_DISPOSITIVOS === '1';
}

/**
 * Abre el registro solo si el interruptor está encendido; si no, `null` y el
 * llamante sigue sin dispositivos, como hasta ahora.
 */
export function openDeviceRegistry(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
  options: DeviceRegistryOptions = {},
): DeviceRegistry | null {
  if (!dispositivosEnabled(env)) return null;
  return new DeviceRegistry(file, options);
}
