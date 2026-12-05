import { isAbsolute } from 'node:path';

/**
 * Si una ruta relativa a una raíz (resultado de `path.relative`) sale de ella: «..»,
 * «../x», «..\x» u otra unidad (ruta absoluta). Un nombre que solo empieza por puntos
 * («..notas.txt», «...») queda dentro; `startsWith('..')` lo rechazaba como escape.
 */
export function escapesRoot(rel: string): boolean {
  return rel === '..' || /^\.\.[\\/]/.test(rel) || isAbsolute(rel);
}
