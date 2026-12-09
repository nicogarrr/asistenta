// Inventario de código muerto exportado de src/ (sin referencias en src/, scripts/, tools/, qa/ ni test/).
// Uso: node qa/codigo-muerto.mjs [--solo-tests]. Sale 1 si hay algo MUERTO.
// Cuenta un símbolo como usado si algún fichero lo importa por nombre, o importa el módulo entero
// (`import * as`, `export *`, `import()`); dentro de su propio fichero cuenta cualquier otro
// identificador con el mismo nombre (conservador: una propiedad homónima lo salva).
// No ve: uso por cadena (`obj['nombre']`), código inalcanzable dentro de funciones vivas ni cobertura.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

process.chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));
const walk = (d) =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n).split('\\').join('/');
    return statSync(p).isDirectory()
      ? walk(p)
      : p.endsWith('.ts') && !p.endsWith('.d.ts')
        ? [p]
        : [];
  });
const src = walk('src'),
  tests = walk('test'),
  _other = [...walk('scripts').filter((_x) => true)].concat([]);
const exportsBy = new Map(); // file -> [{name,kind,start,end,lines}]
const importedFrom = new Map(); // targetFile -> Set(names|'*')
const idCount = new Map(); // file -> Map(name->count)
const all = new Set(src.map((p) => p.split('\\').join('/')));
function resolve(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = normalize(join(dirname(from), spec))
    .split('\\')
    .join('/');
  return (
    [base.replace(/\.js$/, '.ts'), `${base}.ts`, `${base}/index.ts`].find((c) => all.has(c)) || null
  );
}
function addImp(t, n, from) {
  if (!importedFrom.has(t)) importedFrom.set(t, new Map());
  const m = importedFrom.get(t);
  if (!m.has(n)) m.set(n, new Set());
  m.get(n).add(from);
}
function scan(file, isSrc, bucket) {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const counts = new Map();
  const visit = (n) => {
    if (ts.isIdentifier(n)) {
      counts.set(n.text, (counts.get(n.text) || 0) + 1);
    }
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
      const spec =
        n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : null;
      const t = spec && resolve(file, spec);
      if (t) {
        if (ts.isImportDeclaration(n)) {
          const c = n.importClause;
          if (c) {
            if (c.name) addImp(t, 'default', `${bucket}:${file}`);
            if (c.namedBindings) {
              if (ts.isNamespaceImport(c.namedBindings)) addImp(t, '*', `${bucket}:${file}`);
              else
                for (const e of c.namedBindings.elements)
                  addImp(t, (e.propertyName || e.name).text, `${bucket}:${file}`);
            }
          } else addImp(t, '*side', `${bucket}:${file}`);
        } else {
          if (!n.exportClause) addImp(t, '*', `${bucket}:${file}`);
          else if (ts.isNamedExports(n.exportClause))
            for (const e of n.exportClause.elements)
              addImp(t, (e.propertyName || e.name).text, `${bucket}:${file}`);
          else addImp(t, '*', `${bucket}:${file}`);
        }
      }
    }
    if (
      ts.isCallExpression(n) &&
      n.expression.kind === ts.SyntaxKind.ImportKeyword &&
      n.arguments[0] &&
      ts.isStringLiteral(n.arguments[0])
    ) {
      const t = resolve(file, n.arguments[0].text);
      if (t) addImp(t, '*', `${bucket}:${file}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (isSrc) {
    idCount.set(file, counts);
    const ex = [];
    for (const st of sf.statements) {
      const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
      const isExp = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!isExp) continue;
      const lines = (x) =>
        sf.getLineAndCharacterOfPosition(x.getEnd()).line -
        sf.getLineAndCharacterOfPosition(x.getStart()).line +
        1;
      if (ts.isVariableStatement(st))
        st.declarationList.declarations.forEach((d) => {
          if (ts.isIdentifier(d.name))
            ex.push({
              name: d.name.text,
              kind: 'const',
              lines: lines(st),
              start: st.getStart(),
              end: st.getEnd(),
              single: st.declarationList.declarations.length === 1,
            });
        });
      else if (ts.isFunctionDeclaration(st) && st.name)
        ex.push({
          name: st.name.text,
          kind: 'function',
          lines: lines(st),
          start: st.getStart(),
          end: st.getEnd(),
          single: true,
        });
      else if (ts.isClassDeclaration(st) && st.name)
        ex.push({ name: st.name.text, kind: 'class', lines: lines(st), single: true });
      else if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st))
        ex.push({ name: st.name.text, kind: 'type', lines: lines(st), single: true });
      else if (ts.isEnumDeclaration(st))
        ex.push({ name: st.name.text, kind: 'enum', lines: lines(st), single: true });
    }
    exportsBy.set(file, ex);
  }
}
for (const f of src) scan(f, true, 'src');
for (const f of tests) scan(f, false, 'test');
// scripts, evolve, tools etc. importing from src
for (const d of ['scripts', 'tools', 'qa', 'evolve', 'browserd']) {
  try {
    for (const f of (function w(x) {
      return readdirSync(x).flatMap((n) => {
        const p = join(x, n);
        if (n === 'node_modules') return [];
        const s = statSync(p);
        return s.isDirectory() ? w(p) : /\.(ts|mjs|js)$/.test(p) ? [p] : [];
      });
    })(d)) {
      const t = readFileSync(f, 'utf8');
      for (const m of t.matchAll(/['"]((?:\.\.\/)+src\/[^'"]+)['"]/g)) {
        const base = normalize(join(dirname(f), m[1]))
          .split('\\')
          .join('/');
        const tg = [base.replace(/\.js$/, '.ts'), `${base}.ts`].find((c) => all.has(c));
        if (tg) addImp(tg, '*', `extra:${f}`);
      }
    }
  } catch {}
}
const rows = [];
for (const [file, ex] of exportsBy) {
  const imp = importedFrom.get(file) || new Map();
  const star = imp.get('*');
  for (const e of ex) {
    const users = [...(imp.get(e.name) || [])];
    const srcUsers = users.filter((u) => u.startsWith('src:') || u.startsWith('extra:'));
    const testUsers = users.filter((u) => u.startsWith('test:'));
    const wild = star ? [...star] : [];
    const internal = (idCount.get(file).get(e.name) || 0) - 1; // minus declaration
    rows.push({
      file,
      name: e.name,
      kind: e.kind,
      lines: e.lines,
      srcUsers: srcUsers.length,
      testUsers: testUsers.length,
      wildSrc: wild.filter((u) => !u.startsWith('test:')).length,
      wildTest: wild.filter((u) => u.startsWith('test:')).length,
      internal,
    });
  }
}
const cls = (x) => {
  if (x.srcUsers || x.wildSrc) return 'usado';
  if (x.internal > 0)
    return x.testUsers || x.wildTest
      ? 'solo se llama dentro del fichero (exportado para tests)'
      : 'solo se llama dentro del fichero (exportado sin motivo)';
  if (x.testUsers || x.wildTest) return 'solo lo usan tests';
  return 'MUERTO';
};
const tot = src.reduce((a, f) => a + readFileSync(f, 'utf8').split('\n').length, 0);
const sum = new Map();
for (const x of rows) {
  const k = `${cls(x)} / ${x.kind === 'type' || x.kind === 'enum' ? 'tipo' : x.kind}`;
  const v = sum.get(k) || [0, 0];
  v[0]++;
  v[1] += x.lines;
  sum.set(k, v);
}
console.log(`src: ${src.length} ficheros, ${tot} líneas, ${rows.length} exports`);
for (const [k, v] of [...sum].sort())
  console.log(`${String(v[0]).padStart(5)} exports ${String(v[1]).padStart(6)} líneas  ${k}`);
const dead = rows.filter((x) => cls(x) === 'MUERTO');
for (const x of dead) console.log(`MUERTO ${x.kind} ${x.file} ${x.name} (${x.lines} líneas)`);
if (process.argv.includes('--solo-tests'))
  for (const x of rows.filter((x) => cls(x) === 'solo lo usan tests'))
    console.log(`SOLO-TESTS ${x.kind} ${x.file} ${x.name} (${x.lines} líneas)`);
process.exitCode = dead.length ? 1 : 0;
