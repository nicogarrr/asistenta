import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { SUBPROTOCOLO_VOZ_LIVE } from '../src/webui/voz-live-protocolo.js';
import { attachVozLive, RUTA_VOZ_LIVE, SesionesVozLive } from '../src/webui/voz-live-server.js';

it('reiniciar la llamada descarta la declaración de audio de la captura anterior', async () => {
  const ahora = Date.now();
  const sesiones = new SesionesVozLive(() => ahora);
  const servidor = createServer();
  const transcribe = vi.fn(async (_wav: Buffer) => 'petición de prueba');
  const chat = vi.fn(async () => ({ text: 'respuesta de prueba' }));
  const vivo = attachVozLive(servidor, {
    sesiones,
    chat,
    transcribe,
    ahora: () => ahora,
  });
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const { port } = servidor.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}${RUTA_VOZ_LIVE}`, SUBPROTOCOLO_VOZ_LIVE);
  const mensajes: { tipo: string; codigo?: string }[] = [];
  ws.on('message', (raw) => mensajes.push(JSON.parse(raw.toString())));
  const enviar = (tipo: string, datos: Record<string, unknown> = {}) =>
    ws.send(JSON.stringify({ v: 1, tipo, ts: ahora, ...datos }));
  const llamadaId = 'l1';
  const audio = {
    llamadaId,
    seq: 1,
    sampleRate: 16000,
    codec: 'pcm16',
    canales: 1,
    duracionMs: 100,
    binario: true,
  };
  try {
    await once(ws, 'open');
    enviar('hola', {
      tokenSesion: sesiones.emitir().tokenSesion,
      cliente: { plataforma: 'pwa' },
    });
    enviar('iniciar-llamada', { llamadaId });
    enviar('audio', audio);
    enviar('iniciar-llamada', { llamadaId });
    ws.send(Buffer.alloc(3200, 1));
    enviar('ping', { nonce: 'barrera' });
    await vi.waitFor(() => expect(mensajes.some((m) => m.tipo === 'pong')).toBe(true));
    expect(mensajes.find((m) => m.tipo === 'error')?.codigo).toBe('mensaje-invalido');
    enviar('audio', audio);
    ws.send(Buffer.alloc(3200, 2));
    enviar('fin-de-habla', { llamadaId, ultimaSeq: 1 });
    await vi.waitFor(() => expect(chat).toHaveBeenCalledOnce());
    expect(transcribe).toHaveBeenCalledOnce();
    expect(transcribe.mock.calls[0]?.[0].subarray(44)).toEqual(Buffer.alloc(3200, 2));
  } finally {
    ws.terminate();
    vivo.close();
    servidor.close();
  }
});
