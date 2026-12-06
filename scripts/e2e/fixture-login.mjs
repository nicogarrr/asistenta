/**
 * Web de login falsa para la batería E2E (flujo gestor-web): un servidor HTTP
 * solo loopback con un formulario (usuario/contraseña) y un POST /login que
 * ANOTA lo recibido. La batería afirma contra ese registro: la contraseña del
 * vault viajó por el navegador hasta el sitio, enmascarada de punta a punta.
 */
import { createServer } from 'node:http';

const FORM = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Login de pruebas E2E</title></head>
<body>
  <h1>Zona privada de pruebas</h1>
  <form method="post" action="/login">
    <label for="user">Usuario</label>
    <input id="user" name="user" type="text" autocomplete="username">
    <label for="pass">Contraseña</label>
    <input id="pass" name="pass" type="password" autocomplete="current-password">
    <button id="entrar" type="submit">Entrar</button>
  </form>
</body></html>`;

const DENTRO = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Dentro</title></head>
<body><h1>Sesión iniciada, hola e2e.</h1></body></html>`;

/**
 * @returns {Promise<{ url: string, recibidos: Array<{ user: string, pass: string }>, close: () => Promise<void> }>}
 */
export async function startFixtureLogin() {
  /** @type {Array<{ user: string, pass: string }>} */
  const recibidos = [];
  const server = createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/' || req.url === '')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(FORM);
      return;
    }
    if (req.method === 'POST' && req.url === '/login') {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const params = new URLSearchParams(body);
        recibidos.push({ user: params.get('user') ?? '', pass: params.get('pass') ?? '' });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(DENTRO);
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('no hay nada aquí');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    recibidos,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
