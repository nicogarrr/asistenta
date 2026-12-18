/**
 * Cableado de los huérfanos de la ronda 2 (hueco 2): las piezas que existían
 * testeadas pero sin superficie ni arranque.
 *
 * - `pa dispositivos …`: superficie CLI del registro de dispositivos
 *   (dispositivos/registro.ts), tras PA_DISPOSITIVOS=1 exacto y sin activar
 *   nada: con el interruptor apagado solo dice cómo encenderlo.
 * - `pa tareas-navegador …`: superficie CLI del diario de tareas de
 *   navegador (la herramienta del agente es tools/tarea-navegador.ts).
 * - `arranqueRecuperacion()`: al arrancar el daemon, si PA_RECUPERACION está
 *   encendido, reanuda lo que el diario de recuperación dejó abierto. Nunca
 *   re-ejecuta acciones sensibles sin aprobación: lo único que sabe retomar
 *   es una tarea de navegador (recupera su plan; un paso no idempotente en
 *   vuelo queda pendiente de confirmación del dueño) y cualquier otro
 *   trabajo se apunta como «sin ejecutor seguro» y se cierra sin tocarlo.
 *   Fail-safe: cualquier fallo se apunta en el log y el arranque sigue.
 * - `pa fiabilidad …` sigue delegando en fiabilidad/comando.ts, como antes.
 */
import { join } from 'node:path';
import { BrowserTaskJournal } from '../core/browser-task.js';
import {
  DEVICE_CAPABILITIES,
  type DeviceCapability,
  type DeviceKind,
  DISPOSITIVOS_FILE,
  openDeviceRegistry,
} from '../dispositivos/registro.js';
import { fiabilidadCommand } from '../fiabilidad/comando.js';
import { log } from '../log.js';
import { personalCommand } from '../personal/comando.js';
import { diarioDelEstado, openRecoveryJournal } from '../recuperacion/journal.js';

export { diarioDelEstado };

import { type ResumeSummary, resumeOnBoot } from '../recuperacion/reanudar.js';
import {
  FileBrowserTaskStore,
  RECOVERY_JOURNAL_FILE,
  renderBrowserTask,
  renderResumePlan,
} from '../tools/tarea-navegador.js';

export { createBrowserTaskTool } from '../tools/tarea-navegador.js';
import { esRol, openRegistroUsuarios, ROLES } from '../usuarios/roles.js';

// Un solo registro en disco: el mismo fichero que delega `pa fiabilidad
// dispositivos` (duplicados ronda 3). Dos superficies, un dueño. La
// constante vive en dispositivos/registro.ts y aquí solo se reexporta.
export { DISPOSITIVOS_FILE };

export const HUERFANOS_USAGE = [
  'Uso:',
  '  pa dispositivos lista                       dispositivos emparejados (PA_DISPOSITIVOS=1)',
  '  pa dispositivos codigo [capacidad…]         código de emparejamiento (10 min, un uso)',
  '  pa dispositivos canjear <codigo> <nombre> [tipo]  emparejar; enseña el secreto una vez',
  '  pa dispositivos revocar <id>                revocar un dispositivo para siempre',
  '  pa dispositivos cancelar                    cancelar el emparejamiento pendiente',
  `  capacidades: ${DEVICE_CAPABILITIES.join(', ')} (por defecto: avisos)`,
  '  pa tareas-navegador lista                   tareas de navegador guardadas',
  '  pa tareas-navegador ver <id>                pasos, estado y recibos de una tarea',
  '  pa tareas-navegador reanudar <id>           plan de reanudación (no repite pasos hechos)',
  '  pa tareas-navegador confirmar <id> ejecutado|no-ejecutado',
  '                                              tu respuesta sobre el paso en vuelo',
  '  pa personal entrevista|feedback|evals  onboarding personal, feedback y evals (local)',
  '  pa usuarios lista                      usuarios y roles (PA_MULTIUSUARIO=1)',
  '  pa usuarios dueno <nombre>             crear el primer dueño (solo registro vacío)',
  '  pa usuarios invitar <actorId> <rol>    invitación de un solo uso (72 h)',
  '  pa usuarios canjear <codigo> <nombre>  aceptar invitación; enseña el token una vez',
  '  pa usuarios rol <actorId> <id> <rol>   cambiar rol (solo un dueño)',
  '  pa usuarios revocar <actorId> <id>     revocar un usuario y sus dispositivos',
  `  roles: ${ROLES.join(', ')}`,
].join('\n');

export interface HuerfanosDeps {
  env?: NodeJS.ProcessEnv;
  print?: (line: string) => void;
}

const DEVICE_KINDS: readonly DeviceKind[] = [
  'movil',
  'ordenador',
  'reloj',
  'altavoz',
  'tv',
  'otro',
];

function dispositivosCommand(
  rest: readonly string[],
  stateDir: string,
  deps: HuerfanosDeps,
): number {
  const print = deps.print ?? ((line: string) => console.log(line));
  const registry = openDeviceRegistry(join(stateDir, DISPOSITIVOS_FILE), deps.env ?? process.env);
  if (!registry) {
    print(
      'El registro de dispositivos está apagado. Enciéndelo con PA_DISPOSITIVOS=1 exacto en el .env.',
    );
    return 0;
  }
  const [sub, arg1, arg2, arg3] = rest;
  switch (sub) {
    case undefined:
    case 'lista': {
      const devices = registry.list();
      if (!devices.length) print('Sin dispositivos emparejados.');
      for (const d of devices) {
        print(
          `- ${d.id} · ${d.name} (${d.kind}) · ${d.capabilities.join(', ') || 'sin capacidades'}` +
            (d.usuarioId ? ` · usuario ${d.usuarioId}` : '') +
            (d.revokedAt ? ' · REVOCADO' : ''),
        );
      }
      return 0;
    }
    case 'codigo': {
      const asked = rest.slice(1);
      const invalid = asked.filter((c) => !DEVICE_CAPABILITIES.includes(c as DeviceCapability));
      if (invalid.length) {
        print(
          `Capacidades desconocidas: ${invalid.join(', ')}. Válidas: ${DEVICE_CAPABILITIES.join(', ')}`,
        );
        return 2;
      }
      const capabilities = (asked.length ? asked : ['avisos']) as DeviceCapability[];
      const { code, expiresAt } = registry.beginPairing(capabilities);
      print(
        `Código de emparejamiento: ${code} (vale hasta ${new Date(expiresAt).toLocaleTimeString('es-ES')}, ` +
          `un solo uso, capacidades: ${capabilities.join(', ')}). ` +
          'Canjéalo con: pa dispositivos canjear <codigo> <nombre>',
      );
      return 0;
    }
    case 'canjear': {
      if (!arg1 || !arg2) {
        print(HUERFANOS_USAGE);
        return 2;
      }
      const kind = (
        arg3 && DEVICE_KINDS.includes(arg3 as DeviceKind) ? arg3 : 'otro'
      ) as DeviceKind;
      const result = registry.confirmPairing(arg1, { name: arg2, kind });
      if (!result.ok) {
        print(`No se pudo emparejar: ${result.reason}.`);
        return 1;
      }
      print(
        `Dispositivo «${result.device.name}» emparejado (${result.device.id}, ` +
          `${result.device.capabilities.join(', ')}).`,
      );
      print(
        `Secreto del dispositivo (se enseña UNA vez, guárdalo en el aparato): ${result.secret}`,
      );
      return 0;
    }
    case 'revocar': {
      if (!arg1) {
        print(HUERFANOS_USAGE);
        return 2;
      }
      const ok = registry.revoke(arg1);
      print(
        ok
          ? `Dispositivo ${arg1} revocado: ya no autentica.`
          : `No hay dispositivo activo ${arg1}.`,
      );
      return ok ? 0 : 1;
    }
    case 'cancelar':
      registry.cancelPairing();
      print('Emparejamiento pendiente cancelado.');
      return 0;
    default:
      print(HUERFANOS_USAGE);
      return 2;
  }
}

export const USUARIOS_FILE = 'usuarios.json';

/**
 * Superficie CLI del multiusuario (usuarios/roles.ts), tras
 * PA_MULTIUSUARIO=1 exacto. Quien teclea esto en su PC es el dueño: por
 * eso `dueno` solo funciona con el registro vacío y el resto exige el
 * id de un actor con permiso, que el registro comprueba siempre.
 */
function usuariosCommand(
  rest: readonly string[],
  stateDir: string,
  deps: HuerfanosDeps,
): number {
  const print = deps.print ?? ((line: string) => console.log(line));
  const registro = openRegistroUsuarios(join(stateDir, USUARIOS_FILE), deps.env ?? process.env);
  if (!registro) {
    print(
      'El multiusuario está apagado. Enciéndelo con PA_MULTIUSUARIO=1 exacto en el .env ' +
        '(docs/multiusuario-roles.md). Sin eso sigue habiendo un solo dueño.',
    );
    return 0;
  }
  const [sub, arg1, arg2, arg3] = rest;
  switch (sub) {
    case undefined:
    case 'lista': {
      const usuarios = registro.list();
      if (!usuarios.length) print('Sin usuarios. Crea el primero: pa usuarios dueno <nombre>');
      for (const u of usuarios) {
        print(
          `- ${u.id} · ${u.nombre} (${u.rol}) · ${u.scopes.join(', ')}` +
            (u.dispositivos.length ? ` · dispositivos: ${u.dispositivos.join(', ')}` : '') +
            (u.revocadoEn ? ' · REVOCADO' : ''),
        );
      }
      return 0;
    }
    case 'dueno': {
      if (!arg1) {
        print(HUERFANOS_USAGE);
        return 2;
      }
      const creado = registro.crearDueno(arg1);
      if (!creado) {
        print('Ya hay usuarios: entrar exige invitación (pa usuarios invitar <actorId> <rol>).');
        return 1;
      }
      print(`Dueño «${creado.usuario.nombre}» creado (${creado.usuario.id}).`);
      print(`Token del dueño (se enseña UNA vez, guárdalo): ${creado.token}`);
      return 0;
    }
    case 'invitar': {
      if (!arg1 || !esRol(arg2)) {
        print(HUERFANOS_USAGE);
        return 2;
      }
      const invitacion = registro.invitar(arg1, arg2);
      if (!invitacion) {
        print('Ese actor no puede invitar con ese rol (admin solo invita miembro/invitado).');
        return 1;
      }
      print(
        `Invitación ${invitacion.rol}: ${invitacion.codigo} ` +
          `(vale hasta ${new Date(invitacion.caducaEn).toLocaleString('es-ES')}, un solo uso).`,
      );
      return 0;
    }
    case 'canjear': {
      if (!arg1 || !arg2) {
        print(HUERFANOS_USAGE);
        return 2;
      }
      const resultado = registro.canjear(arg1, arg2);
      if (!resultado.ok) {
        print(`No se pudo canjear: ${resultado.reason}.`);
        return 1;
      }
      print(
        `Usuario «${resultado.usuario.nombre}» creado (${resultado.usuario.id}, ` +
          `${resultado.usuario.rol}).`,
      );
      print(`Token del usuario (se enseña UNA vez, guárdalo): ${resultado.token}`);
      return 0;
    }
    case 'rol': {
      if (!arg1 || !arg2 || !esRol(arg3)) {
        print(HUERFANOS_USAGE);
        return 2;
      }
      const ok = registro.cambiarRol(arg1, arg2, arg3);
      print(
        ok
          ? `Usuario ${arg2} ahora es ${arg3}.`
          : 'No se pudo: solo un dueño cambia roles y la casa no puede quedarse sin dueño.',
      );
      return ok ? 0 : 1;
    }
    case 'revocar': {
      if (!arg1 || !arg2) {
        print(HUERFANOS_USAGE);
        return 2;
      }
      const ok = registro.revocar(arg1, arg2);
      print(
        ok
          ? `Usuario ${arg2} revocado: ya no autentica ni autorizan sus dispositivos.`
          : 'No se pudo revocar (permiso, último dueño o usuario desconocido).',
      );
      return ok ? 0 : 1;
    }
    case 'vincular': {
      if (!arg1 || !arg2 || !arg3) {
        print(HUERFANOS_USAGE);
        return 2;
      }
      const ok = registro.vincularDispositivo(arg1, arg2, arg3);
      print(ok ? `Dispositivo ${arg3} vinculado a ${arg2}.` : 'No se pudo vincular.');
      return ok ? 0 : 1;
    }
    default:
      print(HUERFANOS_USAGE);
      return 2;
  }
}

async function tareasNavegadorCommand(
  rest: readonly string[],
  stateDir: string,
  deps: HuerfanosDeps,
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line));
  const store = new FileBrowserTaskStore(stateDir);
  const journal = new BrowserTaskJournal(store);
  const [sub, arg1, arg2] = rest;
  try {
    switch (sub) {
      case undefined:
      case 'lista': {
        const tasks = store.list();
        if (!tasks.length) print('No hay tareas de navegador guardadas.');
        for (const t of tasks)
          print(
            `- ${t.id.slice(0, 8)} · ${t.status} · ${t.completedStepIds.length}/${t.steps.length} pasos · ${t.goal}`,
          );
        return 0;
      }
      case 'ver': {
        const found = arg1 ? await store.load(arg1) : undefined;
        if (!found) {
          print(arg1 ? `Tarea desconocida: ${arg1}` : HUERFANOS_USAGE);
          return arg1 ? 1 : 2;
        }
        print(renderBrowserTask(found));
        return 0;
      }
      case 'reanudar': {
        if (!arg1) {
          print(HUERFANOS_USAGE);
          return 2;
        }
        const found = await store.load(arg1);
        if (!found) {
          print(`Tarea desconocida: ${arg1}`);
          return 1;
        }
        print(renderResumePlan(await journal.resume(found.id)));
        return 0;
      }
      case 'confirmar': {
        // Quien teclea esto en su PC es el dueño: su respuesta ES la aprobación.
        if (!arg1 || (arg2 !== 'ejecutado' && arg2 !== 'no-ejecutado')) {
          print(HUERFANOS_USAGE);
          return 2;
        }
        const found = await store.load(arg1);
        if (!found) {
          print(`Tarea desconocida: ${arg1}`);
          return 1;
        }
        print(renderResumePlan(await journal.confirmInFlight(found.id, arg2 === 'ejecutado')));
        return 0;
      }
      default:
        print(HUERFANOS_USAGE);
        return 2;
    }
  } catch (err) {
    print(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

/** Despacho CLI de los comandos; `fiabilidad` conserva su superficie. */
export async function huerfanosCommand(
  command: string,
  rest: readonly string[],
  stateDir: string,
  deps: HuerfanosDeps = {},
): Promise<number> {
  if (command === 'personal') return personalCommand(rest, stateDir, { print: deps.print });
  if (command === 'dispositivos') return dispositivosCommand(rest, stateDir, deps);
  if (command === 'usuarios') return usuariosCommand(rest, stateDir, deps);
  if (command === 'tareas-navegador') return tareasNavegadorCommand(rest, stateDir, deps);
  return fiabilidadCommand(rest, { stateDir, env: deps.env, print: deps.print });
}

export interface ArranqueRecuperacionResult {
  enabled: boolean;
  summary?: ResumeSummary;
  /** Tareas de navegador retomadas y su plan (needsConfirmation si aplica). */
  tareasRetomadas: string[];
  /** Trabajos sin ejecutor seguro: apuntados y cerrados sin re-ejecutar. */
  sinEjecutorSeguro: string[];
}

/**
 * Reanudación en el arranque del daemon, tras PA_RECUPERACION. Fail-safe:
 * nunca lanza; un diario roto o un plan imposible se apunta y se sigue.
 */
export async function arranqueRecuperacion(
  stateDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ArranqueRecuperacionResult> {
  const result: ArranqueRecuperacionResult = {
    enabled: false,
    tareasRetomadas: [],
    sinEjecutorSeguro: [],
  };
  try {
    const journal = openRecoveryJournal(join(stateDir, RECOVERY_JOURNAL_FILE), env);
    if (!journal) return result;
    result.enabled = true;
    const browserJournal = new BrowserTaskJournal(new FileBrowserTaskStore(stateDir));
    result.summary = await resumeOnBoot({
      journal,
      run: async (item) => {
        const kind = item.payload?.kind;
        const taskId = item.payload?.taskId;
        if (kind === 'tarea-navegador' && typeof taskId === 'string') {
          // Solo se recupera el PLAN: ningún paso se ejecuta aquí. Si un paso
          // no idempotente quedó en vuelo, queda needs-confirmation hasta que
          // el dueño responda (herramienta o `pa tareas-navegador confirmar`).
          const plan = await browserJournal.resume(taskId);
          result.tareasRetomadas.push(taskId);
          journal.record({
            id: item.id,
            kind: 'nota',
            detail: plan.needsConfirmation
              ? `tarea ${taskId.slice(0, 8)} retomada; paso «${plan.needsConfirmation.id}» en vuelo sin confirmar, no se reintenta`
              : `tarea ${taskId.slice(0, 8)} retomada; quedan ${plan.nextSteps.length} paso(s)`,
          });
          return;
        }
        // Sin ejecutor seguro conocido no se re-ejecuta nada a ciegas: pudo
        // ser una acción sensible ya hecha antes del corte.
        result.sinEjecutorSeguro.push(item.id);
        journal.record({
          id: item.id,
          kind: 'nota',
          detail: 'sin ejecutor seguro al arrancar; no se re-ejecuta sin aprobación del dueño',
        });
      },
    });
    if (
      result.summary.resume.length ||
      result.summary.expired.length ||
      result.summary.exhausted.length
    ) {
      log.info('recuperación al arrancar', {
        retomadas: result.tareasRetomadas.length,
        sinEjecutorSeguro: result.sinEjecutorSeguro.length,
        caducadas: result.summary.expired.length,
        agotadas: result.summary.exhausted.length,
        fallidas: result.summary.resumedFailed.length,
      });
    }
  } catch (err) {
    log.warn('recuperación al arrancar falló; el daemon sigue', { err: String(err) });
  }
  return result;
}
