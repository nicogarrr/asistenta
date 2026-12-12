/**
 * `pa fiabilidad`: onboarding, dispositivos y salud en un sitio.
 *
 * Dueños únicos tras la unificación de la ronda 3:
 * - Dispositivos: `src/dispositivos/registro.ts` (secreto, capacidades,
 *   revocación) en `<state>/dispositivos.json`. Aquí solo se delega; el
 *   estado legado que vivía en fiabilidad.json se migra una vez (entran
 *   revocados: no tenían secreto, hay que re-emparejarlos).
 * - Feed: `src/proactividad.ts` (`/feed` y `/briefings feed …` en
 *   Telegram, con árbitro de avisos). El feed de fiabilidad (flag propio +
 *   feed.json que nadie escribía) ya no existe; `pa fiabilidad feed`
 *   solo dice dónde vive ahora.
 *
 * Estado propio en <state>/fiabilidad.json: solo onboarding, escrito
 * atómicamente. Nada de esto manda mensajes ni toca la red.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEVICE_CAPABILITIES,
  type DeviceCapability,
  DeviceRegistry,
  dispositivosEnabled,
  type PairedDevice,
} from '../dispositivos/registro.js';
import {
  type EstadoOnboarding,
  marcarPaso,
  parseOnboarding,
  renderOnboarding,
  saltarPaso,
} from './onboarding.js';
import { type ChequeoSalud, ejecutarSalud, renderSalud } from './salud.js';

export const FIABILIDAD_USAGE = [
  'Uso:',
  '  pa fiabilidad                          estado general (onboarding, dispositivos, salud)',
  '  pa fiabilidad onboarding               primeros pasos guiados',
  '  pa fiabilidad onboarding hecho <paso>  marcar un paso como hecho',
  '  pa fiabilidad onboarding saltar <paso> saltar un paso opcional',
  '  pa fiabilidad feed                     dónde vive el feed ahora (/feed en Telegram)',
  '  pa fiabilidad dispositivos             dispositivos emparejados (PA_DISPOSITIVOS=1)',
  '  pa fiabilidad dispositivos codigo <nombre> [capacidades]  código de un solo uso (avisos,voz,ubicacion,calendario,contactos,archivos,control; por defecto avisos)',
  '  pa fiabilidad dispositivos canjear <codigo>  canjear un código (devuelve el secreto, una vez)',
  '  pa fiabilidad dispositivos revocar <id>      revocar un dispositivo',
  '  pa fiabilidad salud                    healthchecks locales',
].join('\n');

interface EstadoFiabilidad {
  onboarding: EstadoOnboarding;
}

export interface FiabilidadDeps {
  stateDir: string;
  env?: NodeJS.ProcessEnv;
  print?: (line: string) => void;
  ahora?: () => number;
}

function leerEstado(stateDir: string): { estado: EstadoFiabilidad; legado: unknown } {
  const ruta = join(stateDir, 'fiabilidad.json');
  let raw: Record<string, unknown> = {};
  try {
    if (existsSync(ruta)) raw = JSON.parse(readFileSync(ruta, 'utf8')) as Record<string, unknown>;
  } catch {
    raw = {}; // estado corrupto: se empieza de cero, no se bloquea el comando
  }
  // Legado pre-ronda-3: dispositivos/feed dentro de fiabilidad.json. Se
  // devuelve para migrarlo/limpiarlo; el estado nuevo ya no los guarda.
  const legado =
    raw.dispositivos !== undefined ||
    raw.ultimaEntregaFeedMs !== undefined ||
    raw.vistosFeed !== undefined
      ? raw.dispositivos
      : undefined;
  return { estado: { onboarding: parseOnboarding(raw.onboarding) }, legado };
}

function guardarEstado(stateDir: string, estado: EstadoFiabilidad): void {
  mkdirSync(stateDir, { recursive: true });
  const ruta = join(stateDir, 'fiabilidad.json');
  const tmp = `${ruta}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(estado, null, 2)}\n`, 'utf8');
  renameSync(tmp, ruta);
}

function textoDispositivos(registro: DeviceRegistry): string {
  const activos: PairedDevice[] = registro.active();
  const revocados = registro.list().length - activos.length;
  const lineas =
    activos.length === 0
      ? ['No hay dispositivos emparejados.']
      : [
          'Dispositivos emparejados:',
          ...activos.map(
            (d) =>
              `• ${d.name} (${d.id})${d.capabilities.length ? ` — ${d.capabilities.join(', ')}` : ''}`,
          ),
        ];
  if (revocados > 0)
    lineas.push(`(${revocados} revocado(s): no autentican; re-empareja para volver.)`);
  return lineas.join('\n');
}

function chequeosLocales(stateDir: string, env: NodeJS.ProcessEnv): ChequeoSalud[] {
  return [
    {
      nombre: 'carpeta de estado',
      critico: true,
      run: () => existsSync(stateDir) || 'no existe la carpeta de estado',
    },
    {
      nombre: 'estado de fiabilidad legible',
      critico: false,
      run: () => {
        const ruta = join(stateDir, 'fiabilidad.json');
        if (!existsSync(ruta)) return true;
        try {
          JSON.parse(readFileSync(ruta, 'utf8'));
          return true;
        } catch {
          return 'fiabilidad.json está corrupto (se regenera al usar el comando)';
        }
      },
    },
    {
      nombre: 'emparejamiento de dispositivos',
      critico: false,
      run: () => dispositivosEnabled(env) || 'apagado (PA_DISPOSITIVOS=1 para encenderlo)',
    },
  ];
}

export async function fiabilidadCommand(
  rest: readonly string[],
  deps: FiabilidadDeps,
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line));
  const env = deps.env ?? process.env;
  const ahora = deps.ahora?.() ?? Date.now();
  const { estado, legado } = leerEstado(deps.stateDir);
  const registro = new DeviceRegistry(join(deps.stateDir, 'dispositivos.json'), {
    now: () => ahora,
  });
  if (legado !== undefined) {
    // Migración única: el legado entra revocado en el registro único y
    // fiabilidad.json se reescribe sin dispositivos ni restos del feed.
    registro.importLegacy(legado);
    guardarEstado(deps.stateDir, estado);
  }
  const [sub, arg1, arg2, ...resto] = rest;

  try {
    switch (sub) {
      case undefined:
      case 'estado': {
        print(renderOnboarding(estado.onboarding));
        print('');
        print(textoDispositivos(registro));
        print('');
        print(renderSalud(await ejecutarSalud(chequeosLocales(deps.stateDir, env))));
        return 0;
      }
      case 'onboarding': {
        if (arg1 === 'hecho' && arg2) {
          estado.onboarding = marcarPaso(estado.onboarding, arg2);
          guardarEstado(deps.stateDir, estado);
        } else if (arg1 === 'saltar' && arg2) {
          estado.onboarding = saltarPaso(estado.onboarding, arg2);
          guardarEstado(deps.stateDir, estado);
        } else if (arg1 !== undefined) {
          print(FIABILIDAD_USAGE);
          return 2;
        }
        print(renderOnboarding(estado.onboarding));
        return 0;
      }
      case 'feed': {
        print(
          'El feed personal vive en Telegram: «/feed» lo enseña, «/feed prompt …» cambia qué busca ' +
            'y «/briefings feed 18:00 on» lo programa (nace apagado, respeta silencio y ritmo de avisos). ' +
            'El flag antiguo del feed ya no existe: había dos feeds y quedó uno.',
        );
        return 0;
      }
      case 'dispositivos': {
        if (!dispositivosEnabled(env)) {
          print(
            'El emparejamiento de dispositivos está apagado. Enciéndelo con PA_DISPOSITIVOS=1 en el .env.',
          );
          return 0;
        }
        if (arg1 === 'codigo' && arg2) {
          const pedidas = resto
            .join(',')
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean);
          const invalidas = pedidas.filter(
            (c) => !(DEVICE_CAPABILITIES as readonly string[]).includes(c),
          );
          if (invalidas.length > 0) {
            print(
              `Capacidades desconocidas: ${invalidas.join(', ')}. Válidas: ${DEVICE_CAPABILITIES.join(', ')}.`,
            );
            return 2;
          }
          const capacidades = (pedidas.length > 0 ? pedidas : ['avisos']) as DeviceCapability[];
          const { code } = registro.beginPairing(capacidades, { name: arg2 });
          print(
            `Código para «${arg2}» (${capacidades.join(', ')}): ${code} (vale 10 minutos, un solo uso). ` +
              'Canjéalo con: pa fiabilidad dispositivos canjear <codigo>',
          );
          return 0;
        }
        if (arg1 === 'canjear' && arg2) {
          const resultado = registro.confirmPairing(arg2);
          if (!resultado.ok) {
            print(
              resultado.reason === 'caducado'
                ? 'Ese código caducó: genera uno nuevo en el PC.'
                : resultado.reason === 'demasiados-intentos'
                  ? 'Demasiados intentos: el código se quemó, genera uno nuevo.'
                  : 'Ese código no vale: genera uno nuevo en el PC.',
            );
            return 1;
          }
          print(
            `Dispositivo «${resultado.device.name}» emparejado (${resultado.device.id}) ` +
              `con ${resultado.device.capabilities.join(', ') || 'sin capacidades'}. ` +
              `Secreto (solo se enseña ahora, guárdalo en el dispositivo): ${resultado.secret}`,
          );
          return 0;
        }
        if (arg1 === 'revocar' && arg2) {
          if (!registro.revoke(arg2)) {
            print(`No hay ningún dispositivo activo con id ${arg2}.`);
            return 1;
          }
          print(textoDispositivos(registro));
          return 0;
        }
        if (arg1 !== undefined && arg1 !== 'lista') {
          print(FIABILIDAD_USAGE);
          return 2;
        }
        print(textoDispositivos(registro));
        return 0;
      }
      case 'salud': {
        const informe = await ejecutarSalud(chequeosLocales(deps.stateDir, env));
        print(renderSalud(informe));
        return informe.estado === 'caido' ? 1 : 0;
      }
      default:
        print(FIABILIDAD_USAGE);
        return 2;
    }
  } catch (err) {
    print(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
