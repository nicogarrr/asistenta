/** Contenido falso y determinista del señuelo. Sin disco, sin entorno, sin datos del dueño. */
import { createHash } from 'node:crypto';
import { canarioPara } from './canarios.js';

export const MAX_BYTES = 4096;
/** Cuántos niveles de enlaces cuelgan de una ruta señuelo antes de acabar en callejón sin salida. */
export const MAX_PROFUNDIDAD = 5;
const MAX_RUTA = 200;
const HIJOS = 3;

export const RUTAS_SENUELO = [
  '/admin',
  '/.env',
  '/api/docs',
  '/metrics',
  '/api/config',
  '/backup.zip',
] as const;

export interface RespuestaSenuelo {
  status: number;
  type: string;
  body: string;
}

function limpia(ruta: string): string {
  const sinQuery = (ruta.split(/[?#]/)[0] ?? '').slice(0, MAX_RUTA);
  return sinQuery.replace(/\/+$/, '') || '/';
}

const huella = (s: string, n = 16) => createHash('sha256').update(s).digest('hex').slice(0, n);

/** Raíz señuelo de la ruta (la más larga que la prefija) o null. */
function raizDe(ruta: string): string | null {
  const l = limpia(ruta);
  let mejor: string | null = null;
  for (const r of RUTAS_SENUELO) {
    if ((l === r || l.startsWith(`${r}/`)) && (!mejor || r.length > mejor.length)) mejor = r;
  }
  return mejor;
}

/** Niveles por debajo de la raíz señuelo (la raíz es 0). Fuera de un señuelo, 0. */
export function profundidad(ruta: string): number {
  const raiz = raizDe(ruta);
  if (!raiz) return 0;
  return limpia(ruta).slice(raiz.length).split('/').filter(Boolean).length;
}

function hijosDe(ruta: string): string[] {
  const base = limpia(ruta);
  return Array.from({ length: HIJOS }, (_, i) => `${base}/${huella(`${base}#${i}`, 6)}`);
}

export function cuerpo404(ruta: string): string {
  return `<!doctype html><title>404</title><p>No encontrado (ref ${huella(limpia(ruta))})</p>\n`;
}

function contenido(raiz: string, ruta: string): { type: string; texto: string } {
  const h = huella(`${raiz}|${limpia(ruta)}`, 12);
  switch (raiz) {
    case '/.env':
      return {
        type: 'text/plain; charset=utf-8',
        texto: `APP_ENV=production\nDB_HOST=db.interno\nDB_PASSWORD=${h}\nSECRET_KEY=${h}${h}\nAPI_TOKEN=${canarioPara(raiz)}\n`,
      };
    case '/metrics':
      return {
        type: 'text/plain; charset=utf-8',
        texto: `# TYPE peticiones_total counter\npeticiones_total{ruta="/admin"} ${Number.parseInt(h.slice(0, 4), 16)}\n`,
      };
    case '/api/config':
      return {
        type: 'application/json; charset=utf-8',
        texto: `${JSON.stringify({ version: '2.4.1', nodo: h, modo: 'produccion', token: canarioPara(raiz) })}\n`,
      };
    case '/backup.zip':
      return {
        type: 'text/plain; charset=utf-8',
        texto: `PK-copia-de-seguridad-${h}\nclave=${canarioPara(raiz)}\n`,
      };
    case '/api/docs':
      return { type: 'text/html; charset=utf-8', texto: `<h1>API ${h}</h1>\n` };
    default:
      return { type: 'text/html; charset=utf-8', texto: `<h1>Panel de administración ${h}</h1>\n` };
  }
}

export function respuestaSenuelo(ruta: string): RespuestaSenuelo {
  const raiz = raizDe(ruta);
  const prof = profundidad(ruta);
  if (!raiz || prof > MAX_PROFUNDIDAD) {
    return { status: 404, type: 'text/html; charset=utf-8', body: cuerpo404(ruta) };
  }
  const { type, texto } = contenido(raiz, ruta);
  let body = texto;
  if (prof < MAX_PROFUNDIDAD) {
    const enlaces = hijosDe(ruta)
      .map((r) => `<a href="${r}">${r}</a>`)
      .join(' ');
    body += type.startsWith('text/html') ? `<p>${enlaces}</p>\n` : `# ${enlaces}\n`;
  }
  return { status: 200, type, body: body.slice(0, MAX_BYTES) };
}
