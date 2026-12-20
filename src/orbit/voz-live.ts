/**
 * Orbit habla a `/api/voz/live` del panel, sin que ningún token llegue al
 * navegador: la página abre un WebSocket same-origin contra Orbit
 * (`/api/voz/live?t=…`) y este puente, en el proceso de Orbit, pide al panel
 * una sesión de voz de un solo uso con el token del panel (solo servidor a
 * servidor, loopback) y reenvía el protocolo v1 validado en ambos sentidos.
 * El `hola` de la página se sustituye por el real; el resto pasa tal cual.
 */
import { request } from '../node-http.js';
import {
  analizarMensajeCliente,
  analizarMensajeServidor,
  SUBPROTOCOLO_VOZ_LIVE,
  VERSION_PROTOCOLO_VOZ_LIVE,
} from '../webui/voz-live-protocolo.js';

export const FLAG_ORBIT_VOZ_LIVE = 'PA_ORBIT_VOZ_LIVE';

export function orbitVozLiveActivo(env: Record<string, string | undefined> = process.env): boolean {
  return env[FLAG_ORBIT_VOZ_LIVE] === '1';
}

export interface PanelVozLive {
  port: number;
  token: string;
}

/** Pide una sesión de voz al panel. Null = apagado, sin panel o token revocado. */
export async function obtenerSesionVozLive(
  panel: PanelVozLive,
): Promise<{ tokenSesion: string; caducaEn: number } | null> {
  try {
    const respuesta = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: panel.port,
          method: 'POST',
          path: '/api/voz/live/sesion',
          agent: false,
          signal: AbortSignal.timeout(3_000),
          headers: {
            authorization: `Bearer ${panel.token}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
        },
        resolve,
      );
      req.once('error', reject);
      req.end('{}');
    });
    if (respuesta.statusCode !== 200) {
      respuesta.destroy();
      return null;
    }
    const trozos: Buffer[] = [];
    let bytes = 0;
    for await (const trozo of respuesta) {
      bytes += trozo.length;
      if (bytes > 4096) return null;
      trozos.push(trozo);
    }
    const datos = JSON.parse(Buffer.concat(trozos).toString('utf8')) as {
      tokenSesion?: unknown;
      caducaEn?: unknown;
    };
    if (typeof datos.tokenSesion !== 'string' || typeof datos.caducaEn !== 'number') return null;
    return { tokenSesion: datos.tokenSesion, caducaEn: datos.caducaEn };
  } catch {
    return null;
  }
}

/** Socket mínimo del puente (el de la página y el del panel). */
export interface SocketVozLive {
  send(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', cb: (data: Buffer, esBinario: boolean) => void): void;
  on(event: 'close' | 'error', cb: () => void): void;
  readyState: number;
}

export interface PuenteVozLiveDeps {
  panel: PanelVozLive;
  obtenerSesion?: typeof obtenerSesionVozLive;
  /** Abre el WS contra el panel; inyectable para tests. */
  conectarPanel?: (panel: PanelVozLive) => Promise<SocketVozLive>;
}

async function conectarPanelReal(panel: PanelVozLive): Promise<SocketVozLive> {
  const { WebSocket } = await import('ws');
  const ws = new WebSocket(`ws://127.0.0.1:${panel.port}/api/voz/live`, SUBPROTOCOLO_VOZ_LIVE);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return ws as unknown as SocketVozLive;
}

const errorPagina = (mensaje: string): string =>
  JSON.stringify({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'error',
    ts: Date.now(),
    codigo: 'interno',
    mensaje,
    fatal: true,
  });

/**
 * Puente página ↔ panel para una llamada. Si el panel no da sesión (voz-live
 * apagado con PA_VOZ_LIVE, panel parado o token revocado) la página recibe
 * el motivo y se cierra: no se finge una llamada.
 */
export async function puenteVozLive(pagina: SocketVozLive, deps: PuenteVozLiveDeps): Promise<void> {
  // La página saluda en cuanto abre: se encola desde el primer instante,
  // antes de pedir la sesión, para no perder el hola ni los primeros chunks.
  const cola: Array<{ data: Buffer; esBinario: boolean }> = [];
  let procesar: ((data: Buffer, esBinario: boolean) => void) | null = null;
  pagina.on('message', (data, esBinario) => {
    if (procesar) procesar(data, esBinario);
    else cola.push({ data, esBinario });
  });
  const sesion = await (deps.obtenerSesion ?? obtenerSesionVozLive)(deps.panel);
  if (!sesion) {
    pagina.send(
      errorPagina(
        'La voz en vivo no está disponible: arranca Asistenta con PA_VOZ_LIVE=1 y Orbit con --voz-live.',
      ),
    );
    pagina.close(4503, 'voz-live no disponible');
    return;
  }
  let panel: SocketVozLive;
  try {
    panel = await (deps.conectarPanel ?? conectarPanelReal)(deps.panel);
  } catch {
    pagina.send(errorPagina('No llego al panel de Asistenta para la llamada de voz.'));
    pagina.close(4503, 'panel no disponible');
    return;
  }
  let saludado = false;
  let cerrado = false;
  const cerrarAmbos = () => {
    if (cerrado) return;
    cerrado = true;
    try {
      pagina.close();
    } catch {}
    try {
      panel.close();
    } catch {}
  };
  procesar = (data, esBinario) => {
    if (esBinario) {
      panel.send(data);
      return;
    }
    const analizado = analizarMensajeCliente(data.toString(), { ahoraMs: Date.now() });
    if (!analizado.ok) {
      pagina.send(errorPagina(analizado.error.mensaje));
      return;
    }
    if (analizado.valor.tipo === 'hola') {
      if (saludado) return;
      saludado = true;
      // El token de sesión real solo existe entre Orbit y el panel.
      panel.send(
        JSON.stringify({
          v: VERSION_PROTOCOLO_VOZ_LIVE,
          tipo: 'hola',
          tokenSesion: sesion.tokenSesion,
          cliente: { plataforma: 'pc', nombre: 'orbit' },
          ts: Date.now(),
        }),
      );
      return;
    }
    panel.send(data.toString());
  };
  for (const encolado of cola.splice(0)) procesar(encolado.data, encolado.esBinario);
  panel.on('message', (data, esBinario) => {
    if (esBinario) {
      pagina.send(data);
      return;
    }
    const analizado = analizarMensajeServidor(data.toString(), { ahoraMs: Date.now() });
    if (!analizado.ok) return; // fail-closed: lo que no encaja no llega a la página
    pagina.send(data.toString());
  });
  pagina.on('close', cerrarAmbos);
  pagina.on('error', cerrarAmbos);
  panel.on('close', cerrarAmbos);
  panel.on('error', cerrarAmbos);
}
