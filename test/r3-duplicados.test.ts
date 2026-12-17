/**
 * Ronda 3: unificación de duplicados entre frentes. Cada bloque prueba que
 * queda UN dueño por concepto y que el otro delega o desapareció, sin
 * debilitar guardas (flags exactos «1», revocación, solo metadatos).
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { channelIds } from '../src/channels/capabilities.js';
import { CONECTORES } from '../src/conexiones/ficha.js';
import { resumirMensajes } from '../src/conexiones/mensajeria.js';
import { CATALOGO_OAUTH } from '../src/conexiones/oauth-marco.js';
import { DISPOSITIVOS_FILE, huerfanosCommand } from '../src/daemon/huerfanos-wiring.js';
import { DeviceRegistry } from '../src/dispositivos/registro.js';
import { fiabilidadCommand } from '../src/fiabilidad/comando.js';
import {
  ambitosCompartidosDueno,
  esSuperficieDueno,
  isOwnerSurfaceScope,
  OWNER_UNIFIED_SCOPE,
  ownerReadScopes,
} from '../src/memory/superficies.js';
import {
  avatarClienteDesdeServidor,
  avatarConfig,
  avatarServidorDesdeCliente,
  avatarSvg,
  avatarSvgCliente,
  glifoAvatar,
  renderAvatarScript,
} from '../src/webui/avatar.js';

const AHORA = Date.UTC(2026, 11, 12, 9, 0, 0);

describe('un solo dueño por concepto (los duplicados ya no existen)', () => {
  it('no quedan los módulos duplicados', () => {
    for (const ruta of [
      'src/memory/owner-scopes.ts',
      'src/fiabilidad/dispositivos.ts',
      'src/fiabilidad/feed.ts',
      'src/conectores/marco.ts',
      'src/conectores/gmail-oauth.ts',
    ]) {
      expect(existsSync(join(process.cwd(), ruta)), ruta).toBe(false);
    }
  });
});

describe('superficies: una sola regla', () => {
  it('esSuperficieDueno e isOwnerSurfaceScope coinciden, incluido el ámbito unificado', () => {
    for (const scope of [
      'local',
      OWNER_UNIFIED_SCOPE,
      'telegram:main:42#main',
      'telegram:dm:42#hilo',
      'telegram:group:-100#main',
      'telegram:main:7#main',
    ]) {
      expect(isOwnerSurfaceScope(scope, 42)).toBe(esSuperficieDueno(scope, 42));
    }
    expect(esSuperficieDueno(OWNER_UNIFIED_SCOPE, 42)).toBe(true);
    expect(esSuperficieDueno('telegram:group:-100#main', 42)).toBe(false);
  });

  it('ambitosCompartidosDueno es ownerReadScopes (con formas sintéticas), sin filtrar a grupos', () => {
    const todos = ['telegram:main:42#main', 'telegram:group:-100#main', 'local'];
    expect(ambitosCompartidosDueno('telegram:main:42#main', todos, 42)).toEqual(
      ownerReadScopes('telegram:main:42#main', todos, 42),
    );
    expect(ambitosCompartidosDueno('telegram:main:42#main', todos, 42)).toContain(
      'telegram:dm:42#main',
    );
    expect(ambitosCompartidosDueno('telegram:group:-100#main', todos, 42)).toEqual([
      'telegram:group:-100#main',
    ]);
  });
});

describe('dispositivos: registro único con migración del legado', () => {
  const deps = (env: NodeJS.ProcessEnv = {}) => {
    const stateDir = mkdtempSync(join(tmpdir(), 'pa-r3-'));
    const lineas: string[] = [];
    return {
      stateDir,
      lineas,
      deps: { stateDir, env, print: (l: string) => lineas.push(l), ahora: () => AHORA },
    };
  };

  it('el estado legado de fiabilidad.json entra revocado y se limpia, idempotente', async () => {
    const { deps: d, stateDir } = deps();
    writeFileSync(
      join(stateDir, 'fiabilidad.json'),
      JSON.stringify({
        onboarding: { hechos: ['modelo'], saltados: [] },
        dispositivos: {
          dispositivos: [{ id: 'viejo1', nombre: 'móvil viejo', creadoMs: AHORA - 1000 }],
          pendientes: [{ id: 'p1', nombre: 'x', hash: 'abc', caducaMs: AHORA + 1000, intentos: 0 }],
        },
        ultimaEntregaFeedMs: AHORA,
        vistosFeed: ['n1'],
      }),
    );
    expect(await fiabilidadCommand(['estado'], d)).toBe(0);
    const registro = new DeviceRegistry(join(stateDir, 'dispositivos.json'));
    expect(registro.active()).toEqual([]);
    expect(registro.list()).toHaveLength(1);
    expect(registro.list()[0]).toMatchObject({ id: 'viejo1', name: 'móvil viejo' });
    expect(registro.list()[0]?.revokedAt).not.toBeNull();
    // Sin secreto legado no hay autenticación posible.
    expect(registro.authenticate('viejo1', 'lo-que-sea')).toBeNull();
    const limpio = JSON.parse(readFileSync(join(stateDir, 'fiabilidad.json'), 'utf8'));
    expect(limpio.dispositivos).toBeUndefined();
    expect(limpio.vistosFeed).toBeUndefined();
    expect(limpio.onboarding.hechos).toEqual(['modelo']);
    // Segunda pasada: no duplica.
    expect(await fiabilidadCommand(['estado'], d)).toBe(0);
    expect(new DeviceRegistry(join(stateDir, 'dispositivos.json')).list()).toHaveLength(1);
  });

  it('codigo con capacidades delega en el registro: secreto una vez, authorize acotado', async () => {
    const { deps: d, lineas, stateDir } = deps({ PA_DISPOSITIVOS: '1' });
    expect(await fiabilidadCommand(['dispositivos', 'codigo', 'reloj', 'avisos,voz'], d)).toBe(0);
    const codigo = /: (\d{3}-\d{3}) /.exec(lineas.join('\n'))?.[1] as string;
    lineas.length = 0;
    expect(await fiabilidadCommand(['dispositivos', 'canjear', codigo], d)).toBe(0);
    const texto = lineas.join('\n');
    expect(texto).toContain('«reloj» emparejado');
    const secreto = /Secreto \(solo se enseña ahora[^:]*\): (\S+)/.exec(texto)?.[1] as string;
    const id = /\(([0-9a-f]+)\) con/.exec(texto)?.[1] as string;
    const registro = new DeviceRegistry(join(stateDir, 'dispositivos.json'));
    expect(registro.authorize(id, secreto, 'avisos')).not.toBeNull();
    expect(registro.authorize(id, secreto, 'control')).toBeNull();
    expect(readFileSync(join(stateDir, 'dispositivos.json'), 'utf8')).not.toContain(secreto);
    // Capacidad inventada: se rechaza sin generar código.
    lineas.length = 0;
    expect(await fiabilidadCommand(['dispositivos', 'codigo', 'x', 'todo'], d)).toBe(2);
  });

  it('pa dispositivos y pa fiabilidad dispositivos comparten un solo registro', async () => {
    expect(DISPOSITIVOS_FILE).toBe('dispositivos.json');
    const { deps: d, lineas, stateDir } = deps({ PA_DISPOSITIVOS: '1' });
    const print = (l: string) => lineas.push(l);
    const env = { PA_DISPOSITIVOS: '1' };
    expect(
      await huerfanosCommand('dispositivos', ['codigo', 'avisos'], stateDir, { env, print }),
    ).toBe(0);
    const codigo = /(\d{3}-\d{3})/.exec(lineas.join('\n'))?.[1] as string;
    lineas.length = 0;
    expect(
      await huerfanosCommand('dispositivos', ['canjear', codigo, 'móvil', 'movil'], stateDir, {
        env,
        print,
      }),
    ).toBe(0);
    expect(existsSync(join(stateDir, 'dispositivos-registro.json'))).toBe(false);
    lineas.length = 0;
    expect(await fiabilidadCommand(['dispositivos'], d)).toBe(0);
    expect(lineas.join('\n')).toContain('móvil');
  });
});

describe('avatar: una identidad, semilla completa servidor→cliente', () => {
  it('nombre, inicial y color viajan en los dos sentidos', () => {
    const servidor = avatarConfig({
      PA_AVATAR_NOMBRE: 'Luna',
      PA_AVATAR_COLOR: '#34d399',
    } as NodeJS.ProcessEnv);
    const cliente = avatarClienteDesdeServidor(servidor);
    expect(cliente).toMatchObject({ nombre: 'Luna', estilo: 'inicial', color: 'verde' });
    expect(glifoAvatar(cliente)).toBe('L');
    expect(glifoAvatar({ ...cliente, estilo: 'orbe' })).toBe('L');
    expect(avatarServidorDesdeCliente(cliente)).toMatchObject({
      nombre: 'Luna',
      inicial: 'L',
      color: '#34d399',
    });
    expect(avatarSvgCliente(cliente)).toBe(avatarSvg(avatarServidorDesdeCliente(cliente)));
    const script = renderAvatarScript(servidor);
    expect(script).toContain('"nombre":"Luna"');
    expect(script).toContain('"color":"verde"');
  });
});

describe('conectores y mensajería: ids y canales de una sola tabla', () => {
  it('los ids OAuth son un subconjunto de los de ficha.ts', () => {
    for (const c of CATALOGO_OAUTH) expect(CONECTORES).toContain(c.id);
    expect(CATALOGO_OAUTH.map((c) => c.id)).not.toContain('github');
  });

  it('la ficha de mensajería acepta los canales del gateway y ningún otro', () => {
    const mensajes = channelIds().map((canal) => ({ canal, chat: 'x', fecha: null }));
    expect(resumirMensajes(mensajes)).toHaveLength(channelIds().length);
    expect(resumirMensajes([{ canal: 'inventado', chat: 'x', fecha: null }])).toEqual([]);
  });
});
