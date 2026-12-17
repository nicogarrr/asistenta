import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { shaFor } from '../src/actualizar-instalado.js';

// El instalador .exe se construye en GitHub al publicar una versión y se adjunta a ella.
const yml = readFileSync('.github/workflows/instalador-windows.yml', 'utf8');
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  version: string;
  scripts: Record<string, string>;
};

/** Bloque de primer nivel `key:` hasta la siguiente clave de primer nivel. */
function top(key: string): string {
  const m = yml.match(new RegExp(`^${key}:\\n((?:[ \\t]+.*\\n|\\n)+)`, 'm'));
  if (!m) throw new Error(`falta ${key}`);
  return m[1] ?? '';
}

/** Pasos del job: cada «- name/uses/run» con sus líneas. */
function steps(): string[] {
  const body = yml.slice(yml.indexOf('    steps:\n') + '    steps:\n'.length);
  return body.split(/\n(?= {6}- )/).map((s) => s.trim());
}

describe('workflow del instalador de Windows', () => {
  it('YAML sin tabuladores y con las claves de primer nivel', () => {
    expect(yml).not.toMatch(/\t/);
    for (const k of ['name', 'on', 'permissions', 'concurrency', 'jobs'])
      expect(yml).toMatch(new RegExp(`^${k}:`, 'm'));
  });

  it('solo al publicar una versión o a mano; nunca en push ni con etiquetas', () => {
    const on = top('on');
    expect(on).toMatch(/^ {2}release:\n {4}types: \[published\]$/m);
    expect(on).toMatch(/^ {2}workflow_dispatch:/m);
    expect(on).toMatch(/^ {6}etiqueta:\n(?: {8}.*\n)*? {8}required: false$/m);
    expect(on).not.toMatch(/push|pull_request|tags/);
    expect(yml).not.toMatch(/git (tag|push)|gh release create|create-release/);
  });

  it('permiso de escritura solo en el job; el resto, lectura', () => {
    expect(top('permissions')).toMatch(/^ {2}contents: read$/m);
    expect(yml).toMatch(/^ {4}permissions:\n {6}contents: write$/m);
    expect(top('concurrency')).toMatch(/cancel-in-progress: false/);
  });

  it('construye en Linux con NSIS y los scripts del repo', () => {
    expect(yml).toMatch(/runs-on: ubuntu-latest/);
    expect(yml).toMatch(/timeout-minutes: \d+/);
    const s = steps();
    const i = (re: RegExp) => s.findIndex((x) => re.test(x));
    expect(i(/node-version: 24/)).toBeGreaterThanOrEqual(0);
    expect(i(/apt-get install -y nsis/)).toBeGreaterThan(0);
    expect(i(/run: npm ci$/)).toBeGreaterThan(i(/apt-get install -y nsis/));
    expect(i(/run: npm run build$/)).toBeGreaterThan(i(/run: npm ci$/));
    expect(i(/run: npm run build:instalador$/)).toBeGreaterThan(i(/run: npm run build$/));
    expect(pkg.scripts['build:instalador']).toBe('node scripts/windows-app/build-installer.mjs');
  });

  it('adjunta el .exe y su SHA-256 a la versión publicada, con el token de GitHub', () => {
    const s = steps();
    const sha = s.find((x) => x.includes('name: SHA-256 del instalador'));
    expect(sha).toContain('run: node ../scripts/windows-app/release-pair.mjs checksum');
    const up = s.find((x) => x.includes('gh release upload')) ?? '';
    expect(up).toContain("if: env.TAG != '' && steps.ya.outputs.trae != '1'");
    expect(yml).toMatch(/^ {6}GH_TOKEN: \$\{\{ github\.token \}\}$/m);
    expect(up).toContain(
      'gh release upload "$TAG" var/Asistenta-Instalador-*.exe var/Asistenta-Instalador.sha256 --clobber',
    );
    expect(s.indexOf(up)).toBeGreaterThan(s.indexOf(sha ?? ''));
    expect(yml).not.toMatch(/secrets\./);
  });

  it('la etiqueta tiene que coincidir con package.json (si no, para)', () => {
    const chk = steps().find((x) => x.includes('coincide con package.json')) ?? '';
    expect(chk).toContain("if: env.TAG != ''");
    expect(chk).toMatch(/"\$\{TAG#v\}" != "\$VERSION"/);
    expect(chk).toContain('exit 1');
  });

  it('a mano sin etiqueta solo deja un artefacto', () => {
    const art = steps().find((x) => x.includes('upload-artifact')) ?? '';
    expect(art).toContain("if: env.TAG == ''");
  });

  it('a mano con la etiqueta de un borrador, se lo adjunta a ese borrador', () => {
    expect(yml).toMatch(
      /^ {6}TAG: \$\{\{ github\.event\.release\.tag_name \|\| inputs\.etiqueta \}\}$/m,
    );
    expect(yml).toMatch(/^ {6}GH_REPO: \$\{\{ github\.repository \}\}$/m);
  });

  it('al publicar una versión que ya trae el instalador, no lo rehace (su SHA-256 sigue valiendo)', () => {
    const s = steps();
    const ya = s.find((x) => x.includes('id: ya')) ?? '';
    expect(ya).toContain("if: env.TAG != ''");
    expect(ya).toContain('gh release view "$TAG" --json assets');
    expect(ya).toContain('node scripts/windows-app/release-pair.mjs existing');
    expect(ya).toContain('echo "trae=1" >> "$GITHUB_OUTPUT"');
    const idx = s.indexOf(ya);
    for (const re of [
      /apt-get install -y nsis/,
      /run: npm ci$/,
      /run: npm run build:instalador$/,
      /release-pair\.mjs checksum/,
    ]) {
      const st = s.find((x) => re.test(x)) ?? '';
      expect(st).toContain("if: steps.ya.outputs.trae != '1'");
      expect(s.indexOf(st)).toBeGreaterThan(idx);
    }
  });
});

const exe = `Asistenta-Instalador-${pkg.version}.exe`;
const stale = 'Asistenta-Instalador-0.0.0.exe';
const hash = 'Asistenta-Instalador.sha256';
const dirs: string[] = [];
const data = 'bytes sintéticos: nunca se ejecutan como un instalador';
const attach = (name: string, size = 1, state = 'uploaded') => ({ name, size, state });
function temp() {
  const d = mkdtempSync(join(tmpdir(), 'pa-release-pair-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function script(matching: (step: string) => boolean): string {
  const step = steps().find(matching) ?? '';
  const m = /(?:^|\n)\s*run: (.*)(?:\n([\s\S]*))?/.exec(step);
  if (!m?.[1]) throw new Error('No se encuentra el paso de validación');
  return m[1] === '|' ? (m[2] ?? '') : m[1];
}

function remote(assets: Array<ReturnType<typeof attach>>, lectura = true) {
  const output = join(temp(), 'output');
  const program = script((s) => s.includes('id: ya'));
  // Se ejecuta exclusivamente el predicate con un gh falso. Nunca se llama a GitHub.
  const fake = [
    'gh() {',
    '  if [ "$1 $2" != "release view" ]; then return 99; fi',
    '  if [ "$LECTURA" != 1 ]; then return 23; fi',
    '  if [ "$6" = --jq ]; then printf "%s\\n" "$NOMBRES";',
    '  else printf "%s\\n" "$JSON_ASSETS"; fi',
    '}',
  ].join('\n');
  const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', `${fake}\n${program}`], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      TAG: `v${pkg.version}`,
      GITHUB_OUTPUT: output,
      NOMBRES: assets.map((a) => a.name).join('\n'),
      JSON_ASSETS: JSON.stringify({ assets }),
      LECTURA: lectura ? '1' : '0',
    },
  });
  const marked = existsSync(output) && readFileSync(output, 'utf8').includes('trae=1');
  return { code: result.status, stderr: result.stderr, marked };
}

function stage(files: Record<string, string>) {
  const root = temp();
  const here = join(root, 'var');
  mkdirSync(here);
  symlinkSync(resolve('scripts'), join(root, 'scripts'), 'dir');
  for (const [file, contents] of Object.entries(files)) writeFileSync(join(here, file), contents);
  const program = script((s) => s.includes('name: SHA-256 del instalador'));
  const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', program], {
    cwd: here,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
  const sha = join(here, hash);
  return {
    code: result.status,
    stderr: result.stderr,
    sha: existsSync(sha) ? readFileSync(sha, 'utf8') : null,
  };
}

describe.skipIf(process.platform === 'win32')(
  'contrato de release en el bash local de Linux',
  () => {
    it('release sin instalador: no marca el par existente; deja construir', () => {
      expect(remote([])).toMatchObject({ code: 0, marked: false });
      expect(remote([attach('manual.pdf')])).toMatchObject({ code: 0, marked: false });
    });

    it('release con ambas piezas correctas: evita rehacerlas', () => {
      expect(remote([attach(hash), attach(exe)])).toMatchObject({ code: 0, marked: true });
    });

    it.each([
      { motivo: 'solo .sha256', assets: [attach(hash)] },
      { motivo: 'solo .exe', assets: [attach(exe)] },
      { motivo: 'binario de otra versión', assets: [attach(hash), attach(stale)] },
      { motivo: 'archivo vacío', assets: [attach(hash), attach(exe, 0)] },
      { motivo: 'carga no terminada', assets: [attach(hash), attach(exe, 1, 'starter')] },
      { motivo: 'doble manifiesto', assets: [attach(hash), attach(hash), attach(exe)] },
      {
        motivo: 'resto de otra versión junto al par',
        assets: [attach(hash), attach(exe), attach(stale)],
      },
    ])(
      'release incompleta o ambigua ($motivo): rechaza antes de que se sobrescriba',
      ({ assets }) => {
        const r = remote(assets);
        expect(r.code).toBe(1);
        expect(r.marked).toBe(false);
      },
    );

    it('si falla la lectura de GitHub no trata el resultado como una release vacía', () => {
      const r = remote([], false);
      expect(r.code).not.toBe(0);
      expect(r.marked).toBe(false);
    });

    it('staging: huella de un único archivo, con nombre y bytes exactos', () => {
      const r = stage({ [exe]: data, 'diagnostico.log': 'archivo sin publicar' });
      const digest = createHash('sha256').update(data).digest('hex');
      expect(r).toMatchObject({
        code: 0,
        sha: `${digest}  ${exe}\n`,
      });
      // El consumidor usa esa misma huella solo para el nombre de la versión.
      expect(shaFor(r.sha ?? '', exe)).toBe(digest);
      expect(shaFor(r.sha ?? '', stale)).toBeNull();
    });

    it.each([
      { motivo: 'sin binario', files: {} },
      { motivo: 'binario vacío', files: { [exe]: '' } },
      { motivo: 'binario obsoleto', files: { [stale]: data } },
      { motivo: 'binario adicional', files: { [exe]: data, [stale]: data } },
    ])('staging con $motivo: no genera un manifiesto', ({ files }) => {
      expect(stage(files)).toMatchObject({ code: 1, sha: null });
    });

    it('staging no sobreescribe una huella preexistente', () => {
      expect(stage({ [exe]: data, [hash]: 'huella anterior\n' })).toMatchObject({
        code: 1,
        sha: 'huella anterior\n',
      });
    });
  },
);
