/**
 * Tele LG falsa (webOS SSAP) para la batería E2E: un servidor WebSocket en el
 * puerto 3000 que habla el protocolo mínimo real: registro con client-key
 * (register_0 -> registered) y peticiones request -> response. Anota cada
 * createToast recibido: la batería afirma contra ESE registro, no contra la
 * respuesta guionizada del modelo.
 *
 * Reglas duras, como las de una tele de verdad:
 * - escucha SOLO en la IP de prueba que le pasa el caso (nunca en 0.0.0.0: no
 *   debe ser alcanzable desde la LAN);
 * - una conexión sin register_0 válido (con la client-key de la batería) no
 *   puede pedir nada: sus request reciben error y NO se anotan; si el cliente
 *   real se saltara el registro, el test no podría pasar en falso.
 *
 * El cliente real (src/tv/lgtv.ts) prueba primero wss://host:3001 y cae a
 * ws://host:3000 con allowPlaintext (tv:secure=0): la falsa solo sirve ws.
 */
import { WebSocketServer } from 'ws';

/**
 * @param {{ key: string, host?: string, onToast?: (message: string) => void, onRequest?: (uri: string, payload: unknown) => void }} opts
 * @returns {Promise<{ close: () => Promise<void>, peticiones: Array<{ uri: string, payload: unknown }> }>}
 */
export async function startFakeLg(opts) {
  const host = opts.host ?? '127.0.0.1';
  const peticiones = [];
  const wss = new WebSocketServer({ host, port: 3000 });
  wss.on('connection', (ws) => {
    // Estado POR conexión: el registro de una no habilita a otra.
    let registrado = false;
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      // Registro: solo se acepta el handshake con la client-key que la batería
      // generó; la respuesta imita a la tele real (mismo id, tipo registered).
      if (msg?.type === 'register' && msg?.id === 'register_0') {
        if (msg?.payload?.['client-key'] !== opts.key) {
          ws.send(
            JSON.stringify({
              id: 'register_0',
              type: 'error',
              error: '403 client-key desconocida',
            }),
          );
          return;
        }
        registrado = true;
        ws.send(
          JSON.stringify({
            id: 'register_0',
            type: 'registered',
            payload: { 'client-key': opts.key },
          }),
        );
        return;
      }
      if (msg?.type === 'request' && typeof msg?.uri === 'string') {
        // Sin handshake válido en ESTA conexión: error y, sobre todo, nada se
        // anota. Un createToast no registrado aquí es la prueba de que el
        // cliente se saltó el registro.
        if (!registrado) {
          ws.send(
            JSON.stringify({ id: msg.id ?? null, type: 'error', error: '401 registro requerido' }),
          );
          return;
        }
        const uri = msg.uri;
        peticiones.push({ uri, payload: msg.payload });
        opts.onRequest?.(uri, msg.payload);
        if (uri === 'ssap://system.notifications/createToast') {
          opts.onToast?.(String(msg?.payload?.message ?? ''));
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: 'response',
              payload: { returnValue: true, toastId: 'toast-falso-1' },
            }),
          );
          return;
        }
        // Contrato SSAP: exito = returnValue true explicito; cualquier otra uri
        // se responde igual para no romper sondas ajenas al caso.
        ws.send(JSON.stringify({ id: msg.id, type: 'response', payload: { returnValue: true } }));
      }
    });
  });
  await new Promise((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  return {
    peticiones,
    close: () =>
      new Promise((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => resolve());
      }),
  };
}
