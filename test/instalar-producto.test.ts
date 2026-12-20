import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import * as instalarMod from '../scripts/instalar.mjs';

const { conValor, instalar, perfilElegido, quiereArranqueAutomatico, zonaHorariaSistema } =
  instalarMod as {
    conValor: (text: string, key: string, value: string) => string;
    instalar: (d: Record<string, unknown>) => Promise<number>;
    perfilElegido: (respuesta: string) => string;
    quiereArranqueAutomatico: (respuesta: string) => boolean;
    zonaHorariaSistema: () => string;
  };

const TOKEN = `123456789:${'A'.repeat(35)}`;
const KEY = 'sk-clave-secreta-modelo-123';

function deps(over: Record<string, unknown> = {}) {
  const out: string[] = [];
  const envFile = new Map<string, string>([
    ['PA_PROVIDER_PRESET', 'opencode'],
    ['PA_DESKTOP', 'off'],
  ]);
  const read = () => [...envFile].map(([k, v]) => `${k}=${v}`).join('\n');
  const answers = [...((over.answers as string[]) ?? [''])];
  const cli = vi.fn(async () => 0);
  const d = {
    nodeVersion: 'v24.3.0',
    platform: 'win32',
    cwd: 'C:\\Asistenta',
    env: {},
    execPath: 'C:\\node\\node.exe',
    write: (s: string) => out.push(s),
    run: vi.fn(async () => 0),
    exists: (p: string) => p === '.env' || p === '.env.example',
    copy: vi.fn(),
    readEnv: read,
    setEnv: (key: string, value: string) => {
      envFile.set(key, value);
    },
    cli,
    vaultList: async () => ['telegram:botToken', 'provider:apiKey', 'telegram:allowedUserIds'],
    vaultSet: vi.fn(async () => 0),
    ask: vi.fn(async () => answers.shift() ?? ''),
    fetch: vi.fn(),
    ...over,
  };
  return { d, envFile, out, text: () => out.join(''), cli };
}

describe('asistente único de primera configuración', () => {
  it('en Windows elige perfil avanzado, zona horaria, escritorio y arranque automático', async () => {
    const { d, envFile, text, cli } = deps({ answers: ['', '', '', '2', 's'] });
    expect(await instalar(d)).toBe(0);
    expect(envFile.get('PA_PRODUCT_PROFILE')).toBe('avanzado');
    expect(envFile.get('PA_DESKTOP')).toBe('on');
    expect(envFile.get('PA_TIMEZONE')).toBeTruthy();
    expect(cli).toHaveBeenCalledWith(['autostart', 'install', '--start']);
    expect(text()).toContain('Asistente de primera configuración');
    expect(text()).toContain('Perfil avanzado');
    expect(text()).toContain('Control del escritorio activado');
    expect(text()).toContain('Arranque automático instalado');
    expect(text()).not.toContain(TOKEN);
    expect(text()).not.toContain(KEY);
  });

  it('Enter elige perfil esencial y permite no activar el arranque automático', async () => {
    const { d, envFile, text, cli } = deps({ answers: ['', '', '', '', 'n'] });
    expect(await instalar(d)).toBe(0);
    expect(envFile.get('PA_PRODUCT_PROFILE')).toBe('esencial');
    expect(cli).not.toHaveBeenCalledWith(['autostart', 'install', '--start']);
    expect(text()).toContain('Perfil esencial');
    expect(text()).toContain('Puedes activarlo luego');
  });

  it('en Linux guarda perfil y zona pero no fuerza escritorio ni arranque de Windows', async () => {
    const { d, envFile, text, cli } = deps({ platform: 'linux', answers: ['', '', '', ''] });
    expect(await instalar(d)).toBe(0);
    expect(envFile.get('PA_PRODUCT_PROFILE')).toBe('esencial');
    expect(envFile.get('PA_DESKTOP')).toBe('off');
    expect(envFile.get('PA_TIMEZONE')).toBeTruthy();
    expect(cli).not.toHaveBeenCalledWith(['autostart', 'install', '--start']);
    expect(text()).not.toContain('Control del escritorio activado');
  });

  it('ayudantes del perfil, zona horaria y arranque', () => {
    expect(perfilElegido('')).toBe('esencial');
    expect(perfilElegido('1')).toBe('esencial');
    expect(perfilElegido('2')).toBe('avanzado');
    expect(perfilElegido('Avanzado')).toBe('avanzado');
    expect(quiereArranqueAutomatico('')).toBe(true);
    expect(quiereArranqueAutomatico('s')).toBe(true);
    expect(quiereArranqueAutomatico('n')).toBe(false);
    expect(zonaHorariaSistema()).toMatch(/\S/);
    expect(conValor('PA_DESKTOP=off\n', 'PA_DESKTOP', 'on')).toContain('PA_DESKTOP=on');
  });
});
