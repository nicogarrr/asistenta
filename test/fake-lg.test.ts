/**
 * La tele LG falsa de la batería e2e (scripts/e2e/fake-lg.mjs): sin un
 * register_0 válido en la MISMA conexión, una petición SSAP recibe error y no
 * se anota. Si la falsa aceptara peticiones sin handshake, el caso tv/aviso
 * podría pasar aunque el cliente real se saltara el registro.
 */
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { startFakeLg } from '../scripts/e2e/fake-lg.mjs';

const KEY = '0123456789abcdef0123456789abcdef';

/** Un mensaje ida y vuelta por un socket ya abierto. */
function pide(ws: WebSocket, msg: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('la falsa no contestó')), 3000);
    ws.once('message', (raw) => {
      clearTimeout(t);
      resolve(JSON.parse(String(raw)) as Record<string, unknown>);
    });
    ws.send(JSON.stringify(msg));
  });
}

function conecta(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:3000');
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

describe('fake-lg: disciplina de registro SSAP', () => {
  it('rechaza y NO anota un createToast sin handshake previo', async () => {
    const falsa = await startFakeLg({ key: KEY });
    try {
      const ws = await conecta();
      const res = await pide(ws, {
        id: 'cmd_1',
        type: 'request',
        uri: 'ssap://system.notifications/createToast',
        payload: { message: 'colado sin registro' },
      });
      expect(res.type).toBe('error');
      expect(falsa.peticiones).toHaveLength(0);
      ws.close();
    } finally {
      await falsa.close();
    }
  });

  it('una client-key equivocada no habilita peticiones', async () => {
    const falsa = await startFakeLg({ key: KEY });
    try {
      const ws = await conecta();
      const reg = await pide(ws, {
        type: 'register',
        id: 'register_0',
        payload: { 'client-key': 'malamalamalamalamalamalamalama', forcePairing: false },
      });
      expect(reg.type).toBe('error');
      const res = await pide(ws, {
        id: 'cmd_2',
        type: 'request',
        uri: 'ssap://system.notifications/createToast',
        payload: { message: 'tras clave mala' },
      });
      expect(res.type).toBe('error');
      expect(falsa.peticiones).toHaveLength(0);
      ws.close();
    } finally {
      await falsa.close();
    }
  });

  it('con register_0 y la clave de la batería, el createToast se anota y responde', async () => {
    const toasts: string[] = [];
    const falsa = await startFakeLg({ key: KEY, onToast: (m: string) => toasts.push(m) });
    try {
      const ws = await conecta();
      const reg = await pide(ws, {
        type: 'register',
        id: 'register_0',
        payload: { 'client-key': KEY, forcePairing: false },
      });
      expect(reg.type).toBe('registered');
      const res = await pide(ws, {
        id: 'cmd_3',
        type: 'request',
        uri: 'ssap://system.notifications/createToast',
        payload: { message: 'hola registrado' },
      });
      expect(res.type).toBe('response');
      expect((res.payload as { returnValue?: boolean }).returnValue).toBe(true);
      expect(toasts).toEqual(['hola registrado']);
      expect(falsa.peticiones).toHaveLength(1);
      ws.close();
    } finally {
      await falsa.close();
    }
  });

  it('el registro de una conexión no habilita a otra', async () => {
    const falsa = await startFakeLg({ key: KEY });
    try {
      const ws1 = await conecta();
      await pide(ws1, {
        type: 'register',
        id: 'register_0',
        payload: { 'client-key': KEY, forcePairing: false },
      });
      const ws2 = await conecta();
      const res = await pide(ws2, {
        id: 'cmd_4',
        type: 'request',
        uri: 'ssap://system.notifications/createToast',
        payload: { message: 'otra conexión' },
      });
      expect(res.type).toBe('error');
      expect(falsa.peticiones).toHaveLength(0);
      ws1.close();
      ws2.close();
    } finally {
      await falsa.close();
    }
  });
});
