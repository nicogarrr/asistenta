import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AutoupdateDeps,
  autoupdateAsks,
  readAutoupdateState,
  runAutoupdate,
} from '../src/autoupdate.js';
import {
  createUpdateButton,
  offerButtons,
  UPDATE_CALLBACK,
  UPDATE_CONFIRM_PREFIX,
  UPDATE_LATER_CALLBACK,
  UPDATE_LATER_NOTICE,
} from '../src/autoupdate-boton.js';
import { autoupdateCommand } from '../src/autoupdate-cli.js';

// PA_AUTOUPDATE_MODO=preguntar: el vigilante nunca instala sin un toque del dueño. Cuando
// main se mueve, una vez al día como mucho, pregunta por Telegram con «Actualizar» / «Luego».

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-autoupd1d-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fake(remote = NEW) {
  const calls: string[] = [];
  const offers: string[] = [];
  const offeredCommits: string[] = [];
  const notices: string[] = [];
  let t = Date.parse('2026-11-07T13:00:00Z');
  const deps: AutoupdateDeps = {
    git: async (args) => {
      const cmd = args.join(' ');
      calls.push(`git ${cmd}`);
      if (cmd === 'rev-parse --abbrev-ref HEAD') return { code: 0, out: 'main\n' };
      if (cmd === 'rev-parse HEAD') return { code: 0, out: `${OLD}\n` };
      if (cmd === 'rev-parse origin/main') return { code: 0, out: `${remote}\n` };
      if (args[0] === 'log') return { code: 0, out: 'fix: uno (#1)\nfeat: dos (#2)\n' };
      return { code: 0, out: '' };
    },
    npm: async (args) => {
      calls.push(`npm ${args.join(' ')}`);
      return { code: 0, out: '' };
    },
    daemonState: () => 'running',
    busy: () => 'libre',
    stopDaemon: async () => {
      calls.push('stop');
    },
    startDaemon: async () => true,
    backupDist: () => {},
    restoreDist: () => {},
    dropBackup: () => {},
    notify: async (text) => {
      notices.push(text);
    },
    offer: async (text, target) => {
      offers.push(text);
      offeredCommits.push(target);
    },
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
  };
  return {
    deps,
    calls,
    offers,
    offeredCommits,
    notices,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const ASK = { PA_AUTOUPDATE_MODO: 'preguntar' };

describe('modo preguntar', () => {
  it('se activa solo con PA_AUTOUPDATE_MODO=preguntar', () => {
    expect(autoupdateAsks({})).toBe(false);
    expect(autoupdateAsks(ASK)).toBe(true);
  });

  it('el vigilante ofrece con botones y no para ni instala nada', async () => {
    const f = fake();
    const out = await runAutoupdate(dir, f.deps, { env: ASK });
    expect(out.kind).toBe('omitida');
    expect(f.offers).toHaveLength(1);
    expect(f.offers[0]).toContain('bbbbbbb, 2 cambios');
    expect(f.offeredCommits).toEqual([NEW]);
    expect(f.calls).not.toContain('stop');
    expect(f.calls.some((c) => /merge --ff|reset|npm/.test(c))).toBe(false);
    expect(readAutoupdateState(dir).offeredAt).toBeTruthy();
  });

  it('como mucho una oferta al día', async () => {
    const f = fake();
    await runAutoupdate(dir, f.deps, { env: ASK });
    f.advance(60 * 60_000);
    await runAutoupdate(dir, f.deps, { env: ASK });
    expect(f.offers).toHaveLength(1);
    f.advance(24 * 60 * 60_000);
    await runAutoupdate(dir, f.deps, { env: ASK });
    expect(f.offers).toHaveLength(2);
  });

  it('la confirmación de la versión exacta sí instala', async () => {
    const f = fake();
    const out = await runAutoupdate(dir, f.deps, { env: ASK, force: true, expectedCommit: NEW });
    expect(out.kind).toBe('actualizada');
    expect(f.offers).toHaveLength(0);
  });

  it('rechaza el cambio de versión tras aceptar, antes de parar o instalar', async () => {
    const f = fake('c'.repeat(40));
    await autoupdateCommand(['boton', NEW], { stateDir: dir, repo: dir, deps: f.deps, env: ASK });
    expect(readAutoupdateState(dir).last?.text).toContain('versión ofrecida ha cambiado');
    expect(f.calls).not.toContain('stop');
    expect(f.calls.some((c) => /merge --ff|reset|npm/.test(c))).toBe(false);
  });

  it('en modo preguntar el botón genérico solo ofrece, no instala', async () => {
    const f = fake();
    await autoupdateCommand(['boton'], { stateDir: dir, repo: dir, deps: f.deps, env: ASK });
    expect(f.offeredCommits).toEqual([NEW]);
    expect(f.calls).not.toContain('stop');
  });

  it('tras cambiar el SHA solo la búsqueda explícita repone la oferta en el mismo día', async () => {
    const original = fake();
    await autoupdateCommand(['aplicar'], {
      stateDir: dir,
      repo: dir,
      deps: original.deps,
      env: ASK,
    });
    const stale = original.offeredCommits[0];
    expect(stale).toBe(NEW);
    const next = 'c'.repeat(40);
    const current = fake(next);
    const opts = { stateDir: dir, repo: dir, deps: current.deps, env: ASK };
    const requests: Array<Promise<number>> = [];
    const press = createUpdateButton({
      stateDir: dir,
      platform: 'win32',
      env: ASK,
      now: current.deps.now,
      launch: (onExit, target) => {
        requests.push(
          autoupdateCommand(target ? ['boton', target] : ['boton'], opts).finally(onExit),
        );
      },
    });
    press({ data: offerButtons(stale ?? '')[0]?.action ?? '', isOwner: true });
    await Promise.all(requests);
    expect(readAutoupdateState(dir).last?.text).toContain('versión ofrecida ha cambiado');
    expect(current.notices.at(-1)).toContain('Pulsa «Buscar actualización ahora»');
    expect(current.offeredCommits).toEqual([]);

    await autoupdateCommand(['aplicar'], opts);
    expect(current.offeredCommits).toEqual([]);
    press({ data: UPDATE_CALLBACK, isOwner: false });
    expect(requests).toHaveLength(1);
    press({ data: UPDATE_CALLBACK, isOwner: true });
    await Promise.all(requests);
    expect(current.offeredCommits).toEqual([next]);
    await autoupdateCommand(['aplicar'], opts);
    expect(current.offeredCommits).toEqual([next]);
    expect(current.calls.some((c) => /^(stop|npm|git (merge --ff|reset))/.test(c))).toBe(false);

    press({ data: offerButtons(next)[0]?.action ?? '', isOwner: true });
    await Promise.all(requests);
    expect(current.calls).toContain('stop');
    expect(current.calls).toContain(`git merge --ff-only --quiet ${next}`);
  });

  it('los botones: «Actualizar» lanza el actualizador, «Luego» no lanza nada', () => {
    const accepted = offerButtons(NEW)[0]?.action ?? '';
    expect(accepted).toBe(`${UPDATE_CONFIRM_PREFIX}${NEW}`);
    expect(Buffer.byteLength(accepted)).toBeLessThanOrEqual(64);
    const launched: Array<string | undefined> = [];
    const press = createUpdateButton({
      stateDir: dir,
      platform: 'win32',
      env: {},
      now: () => 0,
      launch: (onExit, target) => {
        launched.push(target);
        onExit();
      },
    });
    expect(press({ data: UPDATE_LATER_CALLBACK, isOwner: true }).notice).toBe(UPDATE_LATER_NOTICE);
    expect(launched).toEqual([]);
    press({ data: UPDATE_CALLBACK, isOwner: true });
    press({ data: accepted, isOwner: false });
    press({ data: `${UPDATE_CONFIRM_PREFIX}invalid`, isOwner: true });
    press({ data: accepted, isOwner: true });
    expect(launched).toEqual([undefined, NEW]);
  });
});
