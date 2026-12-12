/**
 * `pa fiabilidad`: feed, ideas, onboarding, dispositivos y salud en un sitio.
 *
 * Estado en <state>/fiabilidad.json (onboarding + dispositivos + última
 * entrega del feed), escrito atómicamente. Los elementos del feed los deja
 * el daemon en <state>/feed.json; aquí se seleccionan y se enseñan. Nada de
 * esto manda mensajes ni toca la red: es la superficie local y comprobable
 * de las piezas puras de esta carpeta.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { envSwitchOn } from '../env-flags.js';
import {
  canjearCodigoDispositivo,
  crearCodigoDispositivo,
  dispositivosActivos,
  type EstadoDispositivos,
  listarDispositivos,
  parseEstadoDispositivos,
  revocarDispositivo,
} from './dispositivos.js';
import {
  type ElementoFeed,
  feedToca,
  ideasAccionables,
  proximaEntregaFeed,
  renderFeed,
  seleccionarFeed,
} from './feed.js';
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
  '  pa fiabilidad                          estado general (onboarding, feed, dispositivos, salud)',
  '  pa fiabilidad onboarding               primeros pasos guiados',
  '  pa fiabilidad onboarding hecho <paso>  marcar un paso como hecho',
  '  pa fiabilidad onboarding saltar <paso> saltar un paso opcional',
  '  pa fiabilidad feed                     tu feed de ahora, con ideas accionables',
  '  pa fiabilidad feed toca                si toca entregar y cuándo es la próxima',
  '  pa fiabilidad dispositivos             dispositivos emparejados (PA_DISPOSITIVOS=1)',
  '  pa fiabilidad dispositivos codigo <nombre>   código de emparejamiento de un solo uso',
  '  pa fiabilidad dispositivos canjear <codigo>  canjear un código',
  '  pa fiabilidad dispositivos revocar <id>      revocar un dispositivo',
  '  pa fiabilidad salud                    healthchecks locales',
].join('\n');

interface EstadoFiabilidad {
  onboarding: EstadoOnboarding;
  dispositivos: EstadoDispositivos;
  ultimaEntregaFeedMs?: number;
  vistosFeed: string[];
}

export interface FiabilidadDeps {
  stateDir: string;
  env?: NodeJS.ProcessEnv;
  print?: (line: string) => void;
  ahora?: () => number;
}

function leerEstado(stateDir: string): EstadoFiabilidad {
  const ruta = join(stateDir, 'fiabilidad.json');
  let raw: Record<string, unknown> = {};
  try {
    if (existsSync(ruta)) raw = JSON.parse(readFileSync(ruta, 'utf8')) as Record<string, unknown>;
  } catch {
    raw = {}; // estado corrupto: se empieza de cero, no se bloquea el comando
  }
  return {
    onboarding: parseOnboarding(raw.onboarding),
    dispositivos: parseEstadoDispositivos(raw.dispositivos),
    ultimaEntregaFeedMs:
      typeof raw.ultimaEntregaFeedMs === 'number' ? raw.ultimaEntregaFeedMs : undefined,
    vistosFeed: Array.isArray(raw.vistosFeed)
      ? raw.vistosFeed.filter((v): v is string => typeof v === 'string')
      : [],
  };
}

function guardarEstado(stateDir: string, estado: EstadoFiabilidad): void {
  mkdirSync(stateDir, { recursive: true });
  const ruta = join(stateDir, 'fiabilidad.json');
  const tmp = `${ruta}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(estado, null, 2)}\n`, 'utf8');
  renameSync(tmp, ruta);
}

function leerElementosFeed(stateDir: string): ElementoFeed[] {
  const ruta = join(stateDir, 'feed.json');
  try {
    if (!existsSync(ruta)) return [];
    const raw = JSON.parse(readFileSync(ruta, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (i): i is ElementoFeed =>
        !!i &&
        typeof i === 'object' &&
        typeof (i as ElementoFeed).id === 'string' &&
        typeof (i as ElementoFeed).titulo === 'string' &&
        typeof (i as ElementoFeed).fuente === 'string' &&
        typeof (i as ElementoFeed).ts === 'number',
    );
  } catch {
    return [];
  }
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
      nombre: 'feed personal',
      critico: false,
      run: () => envSwitchOn('PA_FEED', env) || 'apagado (PA_FEED=1 para encenderlo)',
    },
    {
      nombre: 'emparejamiento de dispositivos',
      critico: false,
      run: () => dispositivosActivos(env) || 'apagado (PA_DISPOSITIVOS=1 para encenderlo)',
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
  const estado = leerEstado(deps.stateDir);
  const [sub, arg1, arg2] = rest;

  try {
    switch (sub) {
      case undefined:
      case 'estado': {
        print(renderOnboarding(estado.onboarding));
        print('');
        print(listarDispositivos(estado.dispositivos));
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
        if (!envSwitchOn('PA_FEED', env)) {
          print('El feed personal está apagado. Enciéndelo con PA_FEED=1 en el .env.');
          return 0;
        }
        if (arg1 === 'toca') {
          const fecha = new Date(ahora);
          const toca = feedToca(estado.ultimaEntregaFeedMs, fecha);
          const proxima = proximaEntregaFeed(fecha);
          print(
            toca
              ? 'Toca entregar el feed ahora.'
              : `No toca todavía. Próxima entrega: ${proxima.toLocaleString('es-ES')}.`,
          );
          return 0;
        }
        const elementos = leerElementosFeed(deps.stateDir);
        const seleccion = seleccionarFeed(elementos, {
          ahora,
          vistos: new Set(estado.vistosFeed),
        });
        const ideas = ideasAccionables(seleccion, ahora);
        print(renderFeed(seleccion, ideas));
        if (seleccion.length > 0) {
          estado.ultimaEntregaFeedMs = ahora;
          estado.vistosFeed = [...estado.vistosFeed, ...seleccion.map((i) => i.id)].slice(-500);
          guardarEstado(deps.stateDir, estado);
        }
        return 0;
      }
      case 'dispositivos': {
        if (!dispositivosActivos(env)) {
          print(
            'El emparejamiento de dispositivos está apagado. Enciéndelo con PA_DISPOSITIVOS=1 en el .env.',
          );
          return 0;
        }
        if (arg1 === 'codigo' && arg2) {
          const creado = crearCodigoDispositivo(estado.dispositivos, arg2, ahora);
          estado.dispositivos = creado.estado;
          guardarEstado(deps.stateDir, estado);
          print(
            `Código para «${arg2}»: ${creado.codigo} (vale 10 minutos, un solo uso). ` +
              'Canjéalo con: pa fiabilidad dispositivos canjear <codigo>',
          );
          return 0;
        }
        if (arg1 === 'canjear' && arg2) {
          const resultado = canjearCodigoDispositivo(estado.dispositivos, arg2, ahora);
          estado.dispositivos = resultado.estado;
          guardarEstado(deps.stateDir, estado);
          print(
            resultado.ok
              ? `Dispositivo «${resultado.dispositivo.nombre}» emparejado (${resultado.dispositivo.id}).`
              : resultado.motivo,
          );
          return resultado.ok ? 0 : 1;
        }
        if (arg1 === 'revocar' && arg2) {
          estado.dispositivos = revocarDispositivo(estado.dispositivos, arg2, ahora);
          guardarEstado(deps.stateDir, estado);
          print(listarDispositivos(estado.dispositivos));
          return 0;
        }
        if (arg1 !== undefined && arg1 !== 'lista') {
          print(FIABILIDAD_USAGE);
          return 2;
        }
        print(listarDispositivos(estado.dispositivos));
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
