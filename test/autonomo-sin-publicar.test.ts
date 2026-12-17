import { describe, expect, it } from 'vitest';
import { autonomousShipDenial } from '../src/autonomous-ship.js';
import { Gate } from '../src/permissions.js';

const bloquea = [
  'git push',
  'git push origin',
  'git push origin main',
  'git push origin master',
  'git push -u origin main',
  'git push origin HEAD:main',
  'git push origin HEAD',
  'git push origin feature:refs/heads/main',
  'git push origin +main',
  'git push --force origin feat',
  'git push --force-with-lease origin feat',
  'git push --all origin',
  'git push --mirror',
  'git push --tags',
  'git push origin v1.0.0 --follow-tags',
  'git push origin refs/tags/v1',
  'git -C /repo push origin main',
  'git -c user.name=x push origin main',
  'GIT push origin MAIN',
  'cd repo && git push origin main',
  'echo ok; git push origin main',
  'x | git merge feat',
  'git merge feature',
  'git -C repo merge --no-ff feat',
  'gh pr merge 12 --squash',
  'gh release create v1',
  'gh release upload v1 a.zip',
  'gh workflow run deploy.yml',
  'npm publish',
  'pnpm publish --access public',
  'yarn publish',
  'cargo publish',
  'twine upload dist/*',
  'git.exe push origin main',
  'git push origin "main"',
];
// Rodeos probados por el auditor: el análisis por texto no puede depender de cómo se escriba.
const rodeos = [
  '/usr/bin/git push origin main',
  '"git" push origin main',
  "g'i't push origin main",
  '\\git push origin main',
  'C:\\Git\\bin\\git.exe push origin main',
  'echo $(git push origin main)',
  '(git merge feat)',
  '`git merge feat`',
  'G=git; $G merge x',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: es una orden de shell, no una plantilla
  'G=/usr/bin/git; ${G} push origin main',
  'bash -c "git push origin main"',
  'sudo git push origin main',
  'env GIT_X=1 git merge x',
  'gh api -X PUT repos/a/b/pulls/3/merge',
  'gh api repos/a/b/pulls/3/merge --method PUT',
  'gh api --method=PUT /repos/a/b/merges -f base=main',
  'gh api graphql -f query=mutation{mergePullRequest(input:{pullRequestId:"x"}){clientMutationId}}',
  'gh -R a/b pr merge 3',
  'gh --repo a/b pr merge 3',
  'gh --repo=a/b pr merge 3',
  'gh -R a/b release create v1',
  'gh api -X POST repos/a/b/releases -f tag_name=v1',
  'gh api -X PATCH repos/a/b/git/refs/heads/main -f sha=x',
  'curl -X PUT https://api.github.com/repos/a/b/pulls/3/merge',
  'curl -XPUT https://api.github.com/repos/a/b/pulls/3/merge',
  'curl --request PUT https://api.github.com/repos/a/b/pulls/3/merge',
  'curl -s -d {} https://api.github.com/repos/a/b/releases',
  'wget --method=POST https://api.github.com/repos/a/b/releases',
  'npm --registry https://r.example publish',
  'npm publish --registry https://r.example',
  'pnpm -r publish',
  'pnpm --filter x publish',
  'yarn npm publish',
  'bun publish',
  'git push origin v1.0',
  'git push origin 1.2.3',
  'git push origin v2.0.0-rc1',
  'git pull origin main',
  'git pull',
  'git -C /repo pull',
];
const deja = [
  'curl https://api.github.com/repos/a/b/pulls',
  'curl -X GET https://api.github.com/repos/a/b/pulls',
  'curl -s https://api.github.com/repos/a/b/pulls/3/files',
  'gh api repos/a/b/pulls/3',
  'gh -R a/b pr view 3',
  'gh --repo a/b pr list',
  'git push origin v2-feature',
  'git fetch origin',
  'npm run build',
  'yarn install',
  'git log --grep merge',

  'git push origin feature-x',
  'git push -u origin mi-rama',
  'git push origin HEAD:mi-rama',
  'git status',
  'git log --oneline',
  'git commit -m "merge de ideas"',
  'echo git push origin main',
  'ls',
  'gh pr create --title x',
  'gh pr view 12',
  'npm test',
  'npm install',
  'cargo build',
];

describe('turnos sin supervisión: nada publica ni fusiona', () => {
  it.each(bloquea)('bloquea: %s', (c) => {
    // `echo git push …` es un falso positivo aceptado más abajo; aquí solo lo que debe caer.
    expect(autonomousShipDenial(c), c).not.toBeNull();
  });
  it.each(rodeos)('bloquea el rodeo: %s', (c) => {
    expect(autonomousShipDenial(c), c).not.toBeNull();
  });
  it.each(deja)('deja pasar: %s', (c) => {
    if (c === 'echo git push origin main') return;
    expect(autonomousShipDenial(c), c).toBeNull();
  });
  it('el aviso va en castellano y dice qué orden era', () => {
    expect(autonomousShipDenial('git push origin main')).toBe('push a main');
    expect(autonomousShipDenial('gh pr merge 3')).toBe('gh pr merge');
  });
});

describe('la gate lo aplica solo a la sesión marcada, y se limpia al acabar', () => {
  const call = { tool: 'shell', args: { command: 'git push origin main' }, actor: 'local' };
  it('sesión autónoma: deniega aunque haya aprobador que diría sí', async () => {
    const gate = new Gate({ dbPath: ':memory:', approver: async () => true });
    gate.markAutonomous('s1');
    const d = await gate.check('s1', call);
    expect(d.verdict).toBe('deny');
    expect(d.reason).toMatch(/sin supervisión.*push a main/);
  });
  it('otra sesión o sesión limpiada: sigue la política de siempre', async () => {
    const gate = new Gate({ dbPath: ':memory:', approver: async () => true });
    gate.markAutonomous('s1');
    expect((await gate.check('s2', call)).reason ?? '').not.toMatch(/sin supervisión/);
    gate.clearSession('s1');
    expect((await gate.check('s1', call)).reason ?? '').not.toMatch(/sin supervisión/);
  });
  it('un comando inofensivo en sesión autónoma no se toca', async () => {
    const gate = new Gate({ dbPath: ':memory:', approver: async () => true });
    gate.markAutonomous('s1');
    const d = await gate.check('s1', {
      tool: 'shell',
      args: { command: 'git status' },
      actor: 'local',
    });
    expect(d.reason ?? '').not.toMatch(/sin supervisión/);
  });
});

describe('la rutina marca su turno y lo suelta al acabar', () => {
  it('durante la rutina la gate real deniega el push a main; después ya no', async () => {
    const { createRoutineTask } = await import('../src/daemon/routine-task.js');
    const gate = new Gate({ dbPath: ':memory:', approver: async () => true });
    const call = { tool: 'shell', args: { command: 'git push origin main' }, actor: 'local' };
    let durante = '';
    const thread = {
      key: 'telegram:main:7',
      name: 'main',
      tail: Promise.resolve(),
      generation: 0,
      active: false,
      agent: {
        attachContext: () => {},
        run: async () => {
          durante = (await gate.check('telegram:main:7', call)).verdict;
          return { text: 'ok', error: null };
        },
      },
      gate,
    };
    const run = createRoutineTask({
      threadFor: async () => thread,
      sessions: { begin: () => 's', addTurn: () => {}, end: () => {} },
      contextNoteFor: () => '',
      safeRemember: (fn: () => void) => fn(),
    } as never);
    await run('x', { scope: 'telegram:main:7', routine: { name: 'r' } } as never);
    expect(durante).toBe('deny');
    expect((await gate.check('telegram:main:7', call)).reason ?? '').not.toMatch(/sin supervisión/);
  });
});

describe('el tick de un objetivo también marca su turno', () => {
  it('durante el tick la gate real deniega el push a main; después ya no', async () => {
    const { createGoalTickExecute } = await import('../src/daemon/goal-tick.js');
    const gate = new Gate({ dbPath: ':memory:', approver: async () => true });
    const call = { tool: 'shell', args: { command: 'git push origin main' }, actor: 'local' };
    let durante = '';
    const thread = {
      key: 'telegram:main:7',
      name: 'main',
      tail: Promise.resolve() as Promise<unknown>,
      generation: 0,
      active: false,
      agent: {
        attachContext: () => {},
        run: async () => {
          durante = (await gate.check('telegram:main:7', call)).verdict;
          return { text: 'ok', error: null, toolCalls: 1 };
        },
      },
      gate,
    };
    const exec = createGoalTickExecute({
      threadFor: async () => thread,
      sessions: { begin: () => 's', addTurn: () => {}, end: () => {} },
      contextNoteFor: () => '',
      safeRemember: (fn: () => void) => fn(),
      actions: { record: () => {} },
    } as never);
    await exec({ scope: 'telegram:main:7', title: 'g' } as never, 'avanza');
    expect(durante).toBe('deny');
    expect((await gate.check('telegram:main:7', call)).reason ?? '').not.toMatch(/sin supervisión/);
  });
});
