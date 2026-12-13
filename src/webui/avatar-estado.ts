/**
 * Avatar persistido en el servidor: la elección del cliente (nombre, estilo,
 * emoji, color) guardada en `<estado>/avatar.json`, para que manifest, iconos
 * PNG, título y /voz sigan al cliente y no solo a PA_AVATAR_* (duplicados R3:
 * quedaba esta persistencia para una sola fuente de verdad).
 *
 * Precedencia: lo guardado por el dueño en el panel gana a PA_AVATAR_*; sin
 * fichero (o roto) manda el entorno, como antes. Escritura atómica 0600
 * (tmp + rename); todo pasa por normalizarAvatar, listas cerradas.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AvatarClienteConfig,
  type AvatarConfig,
  avatarConfig,
  avatarServidorDesdeCliente,
  normalizarAvatar,
} from './avatar.js';

export const AVATAR_FILE = 'avatar.json';

export interface AvatarEstado {
  /** Elección guardada, o null si el dueño aún no eligió en el panel. */
  leer(): AvatarClienteConfig | null;
  /** Guarda la elección normalizada y devuelve lo guardado. */
  guardar(raw: unknown): AvatarClienteConfig;
  /** Config de servidor vigente: guardado > PA_AVATAR_* > defecto. */
  servidor(env?: NodeJS.ProcessEnv): AvatarConfig;
}

export function avatarEstado(stateDir: string): AvatarEstado {
  const file = join(stateDir, AVATAR_FILE);
  const leer = (): AvatarClienteConfig | null => {
    try {
      if (!existsSync(file)) return null;
      return normalizarAvatar(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      return null; // roto = como si no hubiera elección; nunca rompe el panel
    }
  };
  return {
    leer,
    guardar(raw) {
      const cfg = normalizarAvatar(raw);
      mkdirSync(stateDir, { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(cfg)}\n`, { mode: 0o600 });
      renameSync(tmp, file);
      return cfg;
    },
    servidor(env = process.env) {
      const guardado = leer();
      const base = avatarConfig(env);
      return guardado ? avatarServidorDesdeCliente(guardado, base.fondo) : base;
    },
  };
}
