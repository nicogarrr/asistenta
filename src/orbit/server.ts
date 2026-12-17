import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { orbitToolsPorDefecto, type OrbitTool, runOrbit } from './core.js';
import { orbitPage } from './page.js';

export interface OrbitServer {
  port: number;
  token: string;
  close: () => Promise<void>;
}

function tokenOk(dado: string | null, esperado: string): boolean {
  if (!dado) return false;
  const a = Buffer.from(dado);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Servidor Orbit solo en loopback y con token: la webcam y los paneles
 * viven en este PC; nada se expone a la red ni a Internet.
 */
export async function startOrbitServer(
  opts: { port?: number; tools?: OrbitTool[]; token?: string } = {},
): Promise<OrbitServer> {
  const token = opts.token ?? randomBytes(24).toString('hex');
  const tools = opts.tools ?? orbitToolsPorDefecto();
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (!tokenOk(url.searchParams.get('t'), token)) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Token no válido.');
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(orbitPage());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/orden') {
      let cuerpo = '';
      req.on('data', (chunk: Buffer) => {
        cuerpo += chunk.toString('utf8');
        if (cuerpo.length > 8192) req.destroy();
      });
      req.on('end', () => {
        void (async () => {
          try {
            const orden = String((JSON.parse(cuerpo || '{}') as { orden?: unknown }).orden ?? '');
            const resultado = await runOrbit(orden, tools);
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(resultado));
          } catch {
            res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'orden no válida' }));
          }
        })();
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('No encontrado.');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 8791, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : (opts.port ?? 8791);
  return {
    port,
    token,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
