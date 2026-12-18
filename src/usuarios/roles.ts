/**
 * Multiusuario con roles y scopes, tras PA_MULTIUSUARIO=1 exacto.
 *
 * Hasta aquí Asistenta era de una sola persona: el registro de
 * dispositivos (dispositivos/registro.ts) empareja aparatos del dueño y
 * los nodos (nodos/pairing.ts) reciben scopes, pero no existía la noción
 * de «otra persona con su rol, su memoria y sus dispositivos». Este
 * módulo es esa noción, y nada más: no abre sockets ni autentica
 * superficies por sí solo. Quien transporte (panel, Telegram, voz)
 * autentica contra este registro y pregunta `puede()` /
 * `autorizarDispositivo()` antes de actuar.
 *
 * Reglas de seguridad, en orden:
 * 1. **Apagado salvo PA_MULTIUSUARIO=1.** `openRegistroUsuarios()`
 *    devuelve `null` con el interruptor apagado: sin opt-in no hay
 *    usuarios ni invitaciones, y el comportamiento de un solo dueño no
 *    cambia en nada.
 * 2. **Mínimo privilegio por rol.** Cada rol nace con sus scopes
 *    (SCOPES_POR_ROL); una invitación puede recortarlos, nunca ampliarlos
 *    más allá del rol. `control` y `admin:*` no los tiene ni un miembro.
 * 3. **Ni la invitación ni el token se guardan en claro.** En disco solo
 *    van hashes SHA-256 con sal; el token del usuario se enseña una vez
 *    al canjear la invitación y no se puede recuperar después.
 * 4. **La invitación caduca y se quema.** 72 h, un solo uso, cinco
 *    intentos: pasado eso hay que generar otra.
 * 5. **Nadie se asciende a sí mismo ni deja la casa sin dueño.** Solo un
 *    dueño cambia roles; un admin invita miembros/invitados, no admins
 *    ni dueños, y no revoca a un dueño ni a otro admin. El último dueño
 *    activo no se puede revocar ni degradar.
 * 6. **Memoria aislada por usuario.** Cada usuario tiene su scope
 *    `usuario:<id>`; leer el de otro solo puede el dueño (ni un admin:
 *    administrar la casa no es leer la memoria de quien vive en ella).
 * 7. **Dispositivo = usuario + capacidad + scope.** Un aparato vinculado
 *    a un usuario solo actúa si ese usuario sigue activo, el aparato
 *    está vinculado a él y su rol cubre el scope de la capacidad. La
 *    capacidad concreta del aparato la sigue exigiendo
 *    DeviceRegistry.authorize(); aquí se exige la otra mitad.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DeviceCapability } from '../dispositivos/registro.js';

export type Rol = 'dueno' | 'admin' | 'miembro' | 'invitado';

export const ROLES: readonly Rol[] = ['dueno', 'admin', 'miembro', 'invitado'];

export type ScopeUsuario =
  | 'chat'
  | 'avisos'
  | 'memoria:leer'
  | 'memoria:escribir'
  | 'dispositivos'
  | 'control'
  | 'admin:config'
  | 'admin:usuarios';

export const SCOPES_USUARIO: readonly ScopeUsuario[] = [
  'chat',
  'avisos',
  'memoria:leer',
  'memoria:escribir',
  'dispositivos',
  'control',
  'admin:config',
  'admin:usuarios',
];

/** Scopes de cada rol. Añadir un scope es añadirlo aquí y en SCOPES_USUARIO. */
export const SCOPES_POR_ROL: Readonly<Record<Rol, readonly ScopeUsuario[]>> = {
  dueno: SCOPES_USUARIO,
  admin: [
    'chat',
    'avisos',
    'memoria:leer',
    'memoria:escribir',
    'dispositivos',
    'control',
    'admin:config',
  ],
  miembro: ['chat', 'avisos', 'memoria:leer', 'memoria:escribir', 'dispositivos'],
  invitado: ['chat', 'avisos'],
};

/** Scope de usuario que exige cada capacidad de dispositivo. */
export const SCOPE_POR_CAPACIDAD: Readonly<Record<DeviceCapability, ScopeUsuario>> = {
  avisos: 'avisos',
  voz: 'chat',
  ubicacion: 'memoria:escribir',
  calendario: 'memoria:leer',
  contactos: 'memoria:leer',
  archivos: 'memoria:escribir',
  control: 'control',
};

export function esRol(value: unknown): value is Rol {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function esScopeUsuario(value: unknown): value is ScopeUsuario {
  return typeof value === 'string' && (SCOPES_USUARIO as readonly string[]).includes(value);
}

/** ¿El rol cubre el scope? Sin rol válido, no cubre nada (fail-closed). */
export function rolPuede(rol: Rol | null | undefined, scope: ScopeUsuario): boolean {
  if (!rol || !esRol(rol)) return false;
  return SCOPES_POR_ROL[rol].includes(scope);
}

/** Vista pública de un usuario: nunca lleva hashes ni tokens. */
export interface Usuario {
  id: string;
  nombre: string;
  rol: Rol;
  scopes: ScopeUsuario[];
  creadoEn: number;
  revocadoEn: number | null;
  dispositivos: string[];
}

interface UsuarioGuardado extends Usuario {
  tokenHash: string;
  sal: string;
}

interface InvitacionPendiente {
  codigoHash: string;
  sal: string;
  rol: Rol;
  scopes: ScopeUsuario[];
  caducaEn: number;
  intentos: number;
  invitadaPor: string;
}

interface RegistroFile {
  version: 1;
  usuarios: UsuarioGuardado[];
  invitaciones: InvitacionPendiente[];
}

/** Vida de una invitación. */
export const INVITACION_TTL_MS = 72 * 60 * 60_000;
/** Intentos de canje antes de quemar la invitación. */
export const INVITACION_MAX_INTENTOS = 5;

const hash = (sal: string, valor: string): string =>
  createHash('sha256').update(`${sal}:${valor}`, 'utf8').digest('hex');

function hashIgual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generarCodigo(): string {
  let crudo = '';
  for (let i = 0; i < 12; i++) crudo += ALFABETO[randomInt(ALFABETO.length)];
  return `${crudo.slice(0, 4)}-${crudo.slice(4, 8)}-${crudo.slice(8)}`;
}

const normalizarCodigo = (codigo: string): string => codigo.toUpperCase().replace(/[^A-Z0-9]/g, '');

function scopesValidos(rol: Rol, pedidos: readonly string[] | undefined): ScopeUsuario[] {
  const delRol = SCOPES_POR_ROL[rol];
  if (!pedidos || pedidos.length === 0) return [...delRol];
  // Recortar sí, ampliar no: lo pedido fuera del rol se descarta.
  return delRol.filter((s) => pedidos.includes(s));
}

function esUsuarioGuardado(value: unknown): value is UsuarioGuardado {
  if (typeof value !== 'object' || value === null) return false;
  const u = value as Record<string, unknown>;
  return (
    typeof u.id === 'string' &&
    typeof u.nombre === 'string' &&
    esRol(u.rol) &&
    typeof u.tokenHash === 'string' &&
    typeof u.sal === 'string'
  );
}

export type ResultadoCanje =
  | { ok: true; usuario: Usuario; token: string }
  | {
      ok: false;
      reason: 'sin-invitacion' | 'caducada' | 'codigo-incorrecto' | 'demasiados-intentos';
    };

export interface RegistroUsuariosOptions {
  now?: () => number;
}

export class RegistroUsuarios {
  readonly #file: string;
  readonly #now: () => number;
  #state: RegistroFile;
  /** True si el fichero estaba corrupto y se apartó para empezar de cero. */
  readonly recoveredFromCorruption: boolean;

  constructor(file: string, options: RegistroUsuariosOptions = {}) {
    this.#file = file;
    this.#now = options.now ?? Date.now;
    const loaded = this.#load();
    this.#state = loaded.state;
    this.recoveredFromCorruption = loaded.corrupt;
  }

  #load(): { state: RegistroFile; corrupt: boolean } {
    const empty: RegistroFile = { version: 1, usuarios: [], invitaciones: [] };
    if (!existsSync(this.#file)) return { state: empty, corrupt: false };
    try {
      const parsed = JSON.parse(readFileSync(this.#file, 'utf8')) as Partial<RegistroFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.usuarios)) throw new Error('formato');
      return {
        state: {
          version: 1,
          usuarios: parsed.usuarios.filter(esUsuarioGuardado),
          invitaciones: Array.isArray(parsed.invitaciones)
            ? parsed.invitaciones.filter(
                (i): i is InvitacionPendiente =>
                  Boolean(i) && typeof i.codigoHash === 'string' && esRol(i.rol),
              )
            : [],
        },
        corrupt: false,
      };
    } catch {
      // Corrupto: se aparta y se empieza vacío. Nadie autentica con un
      // registro ilegible; el dueño vuelve a crear su usuario.
      try {
        renameSync(this.#file, `${this.#file}.corrupto-${this.#now()}`);
      } catch {
        // Si ni apartarlo se puede, el siguiente guardado lo sobrescribe.
      }
      return { state: empty, corrupt: true };
    }
  }

  /** Relee antes de operar: daemon y CLI son procesos distintos (ver dispositivos). */
  #reload(): void {
    if (!existsSync(this.#file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.#file, 'utf8')) as Partial<RegistroFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.usuarios)) return;
      this.#state = {
        version: 1,
        usuarios: parsed.usuarios.filter(esUsuarioGuardado),
        invitaciones: Array.isArray(parsed.invitaciones)
          ? parsed.invitaciones.filter(
              (i): i is InvitacionPendiente =>
                Boolean(i) && typeof i.codigoHash === 'string' && esRol(i.rol),
            )
          : [],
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

  #buscar(id: string): UsuarioGuardado | undefined {
    return this.#state.usuarios.find((u) => u.id === id);
  }

  #activo(id: string): UsuarioGuardado | undefined {
    const u = this.#buscar(id);
    return u && u.revocadoEn === null ? u : undefined;
  }

  #duenosActivos(): number {
    return this.#state.usuarios.filter((u) => u.rol === 'dueno' && u.revocadoEn === null).length;
  }

  #crear(nombre: string, rol: Rol, scopes: ScopeUsuario[]): { usuario: Usuario; token: string } {
    const token = randomBytes(32).toString('hex');
    const sal = randomBytes(16).toString('hex');
    const guardado: UsuarioGuardado = {
      id: randomBytes(8).toString('hex'),
      nombre: nombre.trim().slice(0, 80) || 'Usuario',
      rol,
      scopes,
      creadoEn: this.#now(),
      revocadoEn: null,
      dispositivos: [],
      tokenHash: hash(sal, token),
      sal,
    };
    this.#state.usuarios.push(guardado);
    this.#save();
    return { usuario: vistaPublica(guardado), token };
  }

  /**
   * Crea el primer dueño. Solo con el registro vacío: si ya hay usuarios,
   * entrar exige invitación de quien ya está dentro.
   */
  crearDueno(nombre: string): { usuario: Usuario; token: string } | null {
    this.#reload();
    if (this.#state.usuarios.length > 0) return null;
    return this.#crear(nombre, 'dueno', [...SCOPES_POR_ROL.dueno]);
  }

  /**
   * Invitación de un solo uso. El actor debe estar activo y poder
   * administrar usuarios (dueño) o ser admin invitando miembro/invitado.
   * Devuelve null si el actor no puede invitar ese rol.
   */
  invitar(
    actorId: string,
    rol: Rol,
    scopes?: readonly string[],
  ): { codigo: string; caducaEn: number; rol: Rol; scopes: ScopeUsuario[] } | null {
    this.#reload();
    const actor = this.#activo(actorId);
    if (!actor || !esRol(rol)) return null;
    if (actor.rol === 'admin' && rol !== 'miembro' && rol !== 'invitado') return null;
    if (actor.rol !== 'dueno' && actor.rol !== 'admin') return null;
    const codigo = generarCodigo();
    const sal = randomBytes(16).toString('hex');
    const caducaEn = this.#now() + INVITACION_TTL_MS;
    const scopesFinales = scopesValidos(rol, scopes);
    this.#state.invitaciones = this.#state.invitaciones.filter((i) => i.caducaEn > this.#now());
    this.#state.invitaciones.push({
      codigoHash: hash(sal, normalizarCodigo(codigo)),
      sal,
      rol,
      scopes: scopesFinales,
      caducaEn,
      intentos: 0,
      invitadaPor: actorId,
    });
    this.#save();
    return { codigo, caducaEn, rol, scopes: scopesFinales };
  }

  /** Canjea la invitación y crea el usuario. El token se enseña una vez. */
  canjear(codigo: string, nombre: string): ResultadoCanje {
    this.#reload();
    const buscado = normalizarCodigo(codigo);
    const invitacion = this.#state.invitaciones.find((i) =>
      hashIgual(hash(i.sal, buscado), i.codigoHash),
    );
    if (!invitacion) {
      // Un código que no casa con ninguna invitación quema un intento de
      // todas las vivas: probar códigos a ciegas no sale gratis.
      let quemada = false;
      for (const i of this.#state.invitaciones) {
        i.intentos += 1;
        if (i.intentos >= INVITACION_MAX_INTENTOS) quemada = true;
      }
      this.#state.invitaciones = this.#state.invitaciones.filter(
        (i) => i.intentos < INVITACION_MAX_INTENTOS,
      );
      if (this.#state.invitaciones.length || quemada) this.#save();
      return { ok: false, reason: quemada ? 'demasiados-intentos' : 'codigo-incorrecto' };
    }
    if (this.#now() > invitacion.caducaEn) {
      this.#state.invitaciones = this.#state.invitaciones.filter((i) => i !== invitacion);
      this.#save();
      return { ok: false, reason: 'caducada' };
    }
    this.#state.invitaciones = this.#state.invitaciones.filter((i) => i !== invitacion);
    const { usuario, token } = this.#crear(nombre, invitacion.rol, invitacion.scopes);
    return { ok: true, usuario, token };
  }

  /** Autentica por id + token. Revocado o token incorrecto → null, sin pistas. */
  autenticar(id: string, token: string): Usuario | null {
    this.#reload();
    const u = this.#activo(id);
    if (!u || !hashIgual(hash(u.sal, token), u.tokenHash)) return null;
    return vistaPublica(u);
  }

  /** ¿Este usuario activo cubre el scope (rol ∩ scopes concedidos)? */
  puede(usuarioId: string, scope: ScopeUsuario): boolean {
    this.#reload();
    const u = this.#activo(usuarioId);
    return Boolean(u && rolPuede(u.rol, scope) && u.scopes.includes(scope));
  }

  /**
   * Cambia el rol de un usuario. Solo un dueño, y nunca dejando la casa
   * sin dueño activo. Los scopes se recortan a los del rol nuevo.
   */
  cambiarRol(actorId: string, usuarioId: string, rol: Rol): boolean {
    this.#reload();
    const actor = this.#activo(actorId);
    const objetivo = this.#activo(usuarioId);
    if (!actor || !objetivo || actor.rol !== 'dueno' || !esRol(rol)) return false;
    if (objetivo.rol === 'dueno' && rol !== 'dueno' && this.#duenosActivos() <= 1) return false;
    objetivo.rol = rol;
    objetivo.scopes = scopesValidos(rol, objetivo.scopes);
    this.#save();
    return true;
  }

  /**
   * Revoca un usuario: deja de autenticar y sus dispositivos dejan de
   * autorizar en el acto. Un admin no revoca dueños ni admins; el último
   * dueño activo no se revoca.
   */
  revocar(actorId: string, usuarioId: string): boolean {
    this.#reload();
    const actor = this.#activo(actorId);
    const objetivo = this.#activo(usuarioId);
    if (!actor || !objetivo) return false;
    if (actor.rol !== 'dueno' && actor.rol !== 'admin') return false;
    if (actor.rol === 'admin' && (objetivo.rol === 'dueno' || objetivo.rol === 'admin')) {
      return false;
    }
    if (objetivo.rol === 'dueno' && this.#duenosActivos() <= 1) return false;
    objetivo.revocadoEn = this.#now();
    this.#save();
    return true;
  }

  /** Vincula un dispositivo emparejado a un usuario (actor: dueño/admin o él mismo). */
  vincularDispositivo(actorId: string, usuarioId: string, dispositivoId: string): boolean {
    this.#reload();
    const actor = this.#activo(actorId);
    const objetivo = this.#activo(usuarioId);
    if (!actor || !objetivo || !dispositivoId.trim()) return false;
    if (actorId !== usuarioId && actor.rol !== 'dueno' && actor.rol !== 'admin') return false;
    if (!objetivo.dispositivos.includes(dispositivoId)) {
      objetivo.dispositivos.push(dispositivoId);
      this.#save();
    }
    return true;
  }

  desvincularDispositivo(actorId: string, usuarioId: string, dispositivoId: string): boolean {
    this.#reload();
    const actor = this.#activo(actorId);
    const objetivo = this.#buscar(usuarioId);
    if (!actor || !objetivo) return false;
    if (actorId !== usuarioId && actor.rol !== 'dueno' && actor.rol !== 'admin') return false;
    const antes = objetivo.dispositivos.length;
    objetivo.dispositivos = objetivo.dispositivos.filter((d) => d !== dispositivoId);
    if (objetivo.dispositivos.length !== antes) this.#save();
    return true;
  }

  /**
   * La mitad de usuario de autorizar un dispositivo: usuario activo,
   * aparato vinculado a él y scope de la capacidad cubierto. La otra
   * mitad (secreto + capacidad del aparato) es DeviceRegistry.authorize().
   */
  autorizarDispositivo(
    usuarioId: string,
    dispositivoId: string,
    capacidad: DeviceCapability,
  ): Usuario | null {
    this.#reload();
    const u = this.#activo(usuarioId);
    if (!u || !u.dispositivos.includes(dispositivoId)) return null;
    const scope = SCOPE_POR_CAPACIDAD[capacidad];
    if (!scope || !rolPuede(u.rol, scope) || !u.scopes.includes(scope)) return null;
    return vistaPublica(u);
  }

  /** Scope de memoria propio de un usuario: su memoria no se mezcla con la de otro. */
  scopeMemoria(usuarioId: string): string {
    return `usuario:${usuarioId}`;
  }

  /**
   * ¿Puede el actor leer el scope de memoria indicado? El suyo sí; el de
   * otro solo el dueño. Un admin administra, no lee memorias ajenas.
   */
  puedeLeerScope(actorId: string, scope: string): boolean {
    this.#reload();
    const actor = this.#activo(actorId);
    if (!actor) return false;
    if (scope === this.scopeMemoria(actorId)) return actor.scopes.includes('memoria:leer');
    return actor.rol === 'dueno' && actor.scopes.includes('memoria:leer');
  }

  list(): Usuario[] {
    this.#reload();
    return this.#state.usuarios.map(vistaPublica);
  }
}

function vistaPublica(u: UsuarioGuardado): Usuario {
  const { tokenHash: _tokenHash, sal: _sal, ...view } = u;
  return { ...view, scopes: [...view.scopes], dispositivos: [...view.dispositivos] };
}

/** PA_MULTIUSUARIO viene apagado: sin opt-in explícito no hay multiusuario. */
export function multiusuarioEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // Interruptor de seguridad: solo «1» exacto, como PA_DISPOSITIVOS.
  return env.PA_MULTIUSUARIO === '1';
}

/**
 * Abre el registro solo si el interruptor está encendido; si no, `null` y
 * el llamante sigue con un solo dueño, como hasta ahora.
 */
export function openRegistroUsuarios(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
  options: RegistroUsuariosOptions = {},
): RegistroUsuarios | null {
  if (!multiusuarioEnabled(env)) return null;
  return new RegistroUsuarios(file, options);
}
