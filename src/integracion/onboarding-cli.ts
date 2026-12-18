/**
 * Onboarding + doctor + auditoría de seguridad en las rutas reales de la
 * CLI: `pa onboard`, `pa doctor` (sección final) y `pa security audit`.
 *
 * La foto de configuración sale del entorno y de la caja fuerte sin que
 * ningún secreto entre en el estado: de la clave del modelo solo si vive
 * en la caja fuerte, de la allowlist solo cuántos hay, del token del panel
 * solo su veredicto. El wizard recoge decisiones, nunca secretos; para
 * guardar claves sigue mandando `pa setup` / `pa vault set-stdin`.
 */
import { createInterface } from 'node:readline/promises';
import {
  aplicarRespuesta,
  descripcionPaso,
  type EstadoWizard,
  estadoInicial,
  pasoActual,
  renderDoctor,
  renderSecurityAudit,
  resumenAuditoria,
  resumenWizard,
  runDoctor,
  snapshotDesdeWizard,
  snapshotFromEnv,
} from '../onboarding/index.js';
import type { Canal, ConfigSnapshot } from '../onboarding/types.js';

export interface SnapshotDeps {
  env?: NodeJS.ProcessEnv;
  /** Claves que viven en la caja fuerte (solo nombres, nunca valores). */
  vaultKeys?: () => Promise<string[]>;
  /** Cuántas personas en la allowlist de Telegram (solo el número). */
  allowlistCount?: () => Promise<number>;
  /** ¿Hay dueño identificado para aprobar? */
  duenoIdentificado?: () => Promise<boolean>;
  /** Token del panel guardado en el estado, si existe (se juzga y se olvida). */
  panelToken?: () => string;
  /** ¿El daemon está corriendo ahora? */
  daemonCorriendo?: () => boolean;
}

/** Foto real para doctor/auditoría: env + caja fuerte resumida, sin secretos. */
export async function snapshotReal(deps: SnapshotDeps = {}): Promise<ConfigSnapshot> {
  const env = deps.env ?? process.env;
  const keys = deps.vaultKeys ? await deps.vaultKeys().catch(() => [] as string[]) : [];
  const allowlist = deps.allowlistCount ? await deps.allowlistCount().catch(() => 0) : 0;
  const dueno = deps.duenoIdentificado
    ? await deps.duenoIdentificado().catch(() => false)
    : allowlist > 0;
  const base = snapshotFromEnv(env);
  const activos: Canal[] = [
    ...(keys.includes('telegram:botToken') ? (['telegram'] as const) : []),
    ...base.canales.activos,
    'panel',
  ];
  const tokenEnv = env.PA_WEB_TOKEN ?? env.PA_WEBHOOK_TOKEN;
  const tokenGuardado = tokenEnv ? undefined : deps.panelToken?.();
  return snapshotFromEnv(env, {
    modelo: {
      ...base.modelo,
      claveEnVault: keys.some((k) => /apiKey|provider/i.test(k)),
    },
    ...(tokenGuardado
      ? {
          gateway: {
            ...base.gateway,
            token: (await import('../onboarding/security-audit.js')).assessToken(tokenGuardado),
          },
        }
      : {}),
    canales: { activos: [...new Set(activos)], allowlist, duenoIdentificado: dueno },
    daemon: {
      corriendo: deps.daemonCorriendo?.() ?? false,
      arranqueAutomatico: base.daemon.arranqueAutomatico,
    },
  });
}

export interface OnboardDeps extends SnapshotDeps {
  question?: (prompt: string) => Promise<string>;
  write?: (text: string) => void;
  interactive?: boolean;
}

const si = (respuesta: string, defecto: boolean): boolean => {
  const r = respuesta.trim().toLowerCase();
  if (r === '') return defecto;
  return ['si', 'sí', 's', 'yes', 'y', '1', 'true'].includes(r);
};

type Pregunta = (prompt: string) => Promise<string>;

/** Respuesta de un paso del wizard, con la foto real como defecto. */
async function preguntarPaso(
  paso: NonNullable<ReturnType<typeof pasoActual>>,
  snapshot: ConfigSnapshot,
  question: Pregunta,
): Promise<Record<string, unknown>> {
  if (paso === 'modelo') {
    const proveedor =
      (await question(`Proveedor [${snapshot.modelo.proveedor ?? 'opencode'}]: `)).trim() ||
      snapshot.modelo.proveedor ||
      'opencode';
    const nombre = (await question('Modelo (vacío = el del preset): ')).trim();
    const clave = si(
      await question(
        `¿La clave ya está en la caja fuerte? [${snapshot.modelo.claveEnVault ? 'sí' : 'no'}]: `,
      ),
      snapshot.modelo.claveEnVault,
    );
    return { proveedor, nombre, claveEnVault: clave };
  } else if (paso === 'gateway') {
    const host =
      (await question(`Host [${snapshot.gateway.host}]: `)).trim() || snapshot.gateway.host;
    const puertoTexto = (await question(`Puerto [${snapshot.gateway.puerto}]: `)).trim();
    const tokenGuardado = si(
      await question('¿Token fuerte del panel ya guardado? [sí]: '),
      snapshot.gateway.token.presente && !snapshot.gateway.token.debil,
    );
    return {
      host,
      puerto: puertoTexto ? Number(puertoTexto) : snapshot.gateway.puerto,
      tokenGuardado,
    };
  } else if (paso === 'canales') {
    const activosTexto = (
      await question(
        `Canales separados por comas [${snapshot.canales.activos.join(',') || 'telegram,panel'}]: `,
      )
    ).trim();
    const allowlistTexto = (
      await question(`Personas en la allowlist [${Math.max(snapshot.canales.allowlist, 1)}]: `)
    ).trim();
    return {
      activos: activosTexto
        ? activosTexto
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean)
        : [...snapshot.canales.activos],
      allowlist: allowlistTexto ? Number(allowlistTexto) : Math.max(snapshot.canales.allowlist, 1),
    };
  } else if (paso === 'daemon') {
    return {
      arranqueAutomatico: si(await question('¿Arranca solo al encender el PC? [sí]: '), true),
      sandboxDocker: si(
        await question(
          `¿Shell aislada en Docker? [${snapshot.ejecucion.sandbox === 'docker' ? 'sí' : 'no'}]: `,
        ),
        snapshot.ejecucion.sandbox === 'docker',
      ),
    };
  } else {
    return {
      comprobarAlTerminar: si(await question('¿Doctor + auditoría al terminar? [sí]: '), true),
    };
  }
}

/**
 * `pa onboard [--check]`: wizard de 5 pasos sobre el estado real.
 * Sin terminal interactiva (o con --check) no pregunta: pinta el doctor y
 * la auditoría sobre la foto real y dice qué falta. Nunca pide secretos.
 */
export async function onboardCommand(args: string[], deps: OnboardDeps = {}): Promise<number> {
  const write = deps.write ?? ((t: string) => process.stdout.write(t));
  const interactive = deps.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const snapshot = await snapshotReal(deps);
  if (!interactive || args.includes('--check')) {
    write('Onboarding (sin terminal interactiva: foto real de tu configuración)\n\n');
    write(`${renderDoctor(snapshot)}\n`);
    write(renderSecurityAudit(snapshot));
    write(
      '\nPara elegir paso a paso, ejecuta `pa onboard` en una terminal; ' +
        'para guardar claves, `pa setup`.\n',
    );
    return runDoctor(snapshot).codigoSalida;
  }

  const rl = deps.question
    ? null
    : createInterface({ input: process.stdin, output: process.stdout });
  const question =
    deps.question ?? ((prompt: string) => (rl as NonNullable<typeof rl>).question(prompt));
  try {
    let estado: EstadoWizard = estadoInicial();
    while (pasoActual(estado)) {
      const paso = pasoActual(estado) as NonNullable<ReturnType<typeof pasoActual>>;
      const descripcion = descripcionPaso(paso);
      write(`\n${descripcion.titulo}\n${descripcion.ayuda}\n`);
      if (descripcion.comandoVault)
        write(`  Secreto (fuera de aquí): ${descripcion.comandoVault}\n`);
      const respuesta = await preguntarPaso(paso, snapshot, question);
      const siguiente = aplicarRespuesta(estado, respuesta);
      if (siguiente.errores.length > 0) {
        for (const error of siguiente.errores) write(`  ✗ ${error}\n`);
        write('  Corrige este paso; no se ha guardado nada.\n');
        continue;
      }
      estado = siguiente;
    }
    write(`\n${resumenWizard(estado)}`);
    if (estado.respuestas.health?.comprobarAlTerminar !== false) {
      const foto = snapshotDesdeWizard(estado);
      write(`\n${renderDoctor(foto)}\n`);
      write(renderSecurityAudit(foto));
      return runDoctor(foto).codigoSalida;
    }
    return 0;
  } finally {
    rl?.close();
  }
}

/** `pa security audit`: hallazgos sobre la foto real; 1 si hay crítico/alto. */
export async function securityAuditCommand(
  args: string[],
  deps: OnboardDeps = {},
): Promise<number> {
  const write = deps.write ?? ((t: string) => process.stdout.write(t));
  if (args.length > 0 && !(args.length === 1 && args[0] === 'audit')) {
    write('Uso: pa security audit\n');
    return 2;
  }
  const snapshot = await snapshotReal(deps);
  write(renderSecurityAudit(snapshot));
  return resumenAuditoria(snapshot).codigoSalida;
}

/** Sección final de `pa doctor`: doctor + auditoría sobre la foto real. */
export async function doctorSeccionIntegracion(deps: SnapshotDeps = {}): Promise<string> {
  const snapshot = await snapshotReal(deps);
  return `\n${renderDoctor(snapshot)}\n${renderSecurityAudit(snapshot)}`;
}
