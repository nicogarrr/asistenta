/**
 * Cómo correr las fuentes .ts del repo cuando no hay dist/: con tsx, que es
 * devDependency fijada del proyecto. El type-stripping nativo de Node NO vale
 * aquí: ni 24.4 ni 24.23 remapean los especificadores `./x.js` a `./x.ts`
 * (convención NodeNext del repo; comprobado con un repro mínimo), así que sin
 * tsx las fuentes no arrancan. Sin dist/ y sin tsx, error honesto al momento
 * con las dos salidas, no un MODULE_NOT_FOUND críptico a mitad de batería.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** true si tsx se puede resolver desde el repo (npm i lo instala: devDependency). */
export function tsxDisponible(repo) {
  try {
    createRequire(join(repo, 'package.json')).resolve('tsx');
    return true;
  } catch {
    return false;
  }
}

/**
 * Argumentos de node para ejecutar una entrada .ts del repo SIN dist/.
 * @param {string} repo raíz del clon
 * @returns {string[]} flags previos a la ruta de entrada
 */
export function argsFuentesTs(repo) {
  if (tsxDisponible(repo)) return ['--import', 'tsx'];
  throw new Error(
    'sin dist/ ni tsx: corre npm install (tsx es devDependency fijada) o npm run build',
  );
}
