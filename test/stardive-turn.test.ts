import { describe, expect, it, vi } from 'vitest';
import type { Inbound } from '../src/channels/types.js';
import {
  estadoStardive,
  stardiveParaTurno,
  tipoTurnoStardive,
} from '../src/daemon/stardive-turn.js';
import { PuenteMovil } from '../src/movil/puente.js';
import { RecibosFinalesMovil } from '../src/movil/recibos.js';

const owner: Inbound = {
  channel: 'telegram',
  account: 'fixture',
  chatId: '7',
  userId: '7',
  text: '',
  authorised: true,
  receivedAt: '2026-12-18T15:40:00Z',
  messageId: '1',
};
const env = { PA_MOVIL_PUENTE: '1', PA_MOVIL_PUENTE_TOKEN: 'fixture' };
const estado = { plataforma: 'iphone', action: 'estado' } as const;

describe('Stardive en un turno de Telegram', () => {
  it('un hilo sin remitente real no obtiene herramienta; el mismo hilo en su primer DM sí', async () => {
    const fetch = vi.fn(async (endpoint: string) => ({
      ok: true,
      status: 200,
      text: async () => endpoint.endsWith('/health')
        ? '{"ok":true,"backends":["iphone"]}'
        : '{"ok":true,"texto":"iPhone conectado"}',
    }));
    let activo = true;
    const crear = (inbound: Inbound) =>
      stardiveParaTurno({
        chatKey: 'telegram:fixture:7',
        cuenta: 'fixture',
        ownerId: 7,
        inbound,
        sigueActivo: () => activo,
        plataforma: 'iphone',
        env,
        recibos: () => new RecibosFinalesMovil(':memory:', 'fixture'),
        puente: () => new PuenteMovil('http://127.0.0.1:8790', 'fixture', fetch),
      });
    expect(crear({ ...owner, userId: '' })).toBeUndefined();
    expect(crear({ ...owner, isGroup: true })).toBeUndefined();
    expect(crear({ ...owner, authorised: false })).toBeUndefined();
    expect(crear({ ...owner, agenteId: 'otro' })).toBeUndefined();
    expect(crear({ ...owner, account: 'otra' })).toBeUndefined();
    const tool = crear(owner);
    expect(tool?.name).toBe('movil_control');
    expect((await tool?.execute('a', estado))?.content[0]).toMatchObject({
      text: expect.stringMatching(/^iPhone conectado[\s\S]*Puente Stardive OK.*iphone/i),
    });
    expect(
      (await tool?.execute('otro', { ...estado, plataforma: 'android' }))?.content[0],
    ).toMatchObject({ text: 'Ese no es el dispositivo indicado en este turno.' });
    activo = false;
    expect((await tool?.execute('b', estado))?.content[0]).toMatchObject({
      text: 'El turno de Stardive ya no está autorizado.',
    });
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/rpc', '/health']);
  });

  it.each([
    'Estas conectada a mi iphone?',
    '¿Está conectado mi iPhone?',
    'Usa solo movil_control, iPhone, acción estado. No uses el navegador ni la consola.',
  ])('diagnóstico exacto: %s', (text) => {
    expect(tipoTurnoStardive({ ...owner, text }, 7)).toBe('estado');
  });

  it.each([
    'usa la automatización que tenemos de Stardive en mi iPhone',
    'Puedes abrir Instagram en mi iPhone con la automatización de Stardive?',
    'mira la pantalla de mi iphone',
    'Quiero que entres en x en mi Iphone y scrolles solo eso',
    'Entra en mi iPhone y empieza a scrollar en X.',
    'abre Twitter en el iPhone con Stardive',
    'usa Stardive para leer la pantalla del iPhone',
  ])('botón de giro explícito: %s', (text) => {
    expect(tipoTurnoStardive({ ...owner, text }, 7)).toBe('control');
  });

  it.each([
    'No uses Stardive',
    'abre X en el iPhone con Stardive y busca en el PC',
    'explica la frase «usa Stardive»',
  ])('no confunde otros destinos o citas: %s', (text) => {
    expect(tipoTurnoStardive({ ...owner, text }, 7)).toBeNull();
    expect(
      tipoTurnoStardive({ ...owner, text: 'usa Stardive', forwardedFrom: 'externo' }, 7),
    ).toBeNull();
  });

  it('solo el panel autenticado del propietario puede usar su hilo sintético', () => {
    const inbound = { ...owner, account: 'dm', userId: '', messageId: 'main#panel',
      text: 'Entra en mi iPhone y empieza a scrollar en X.' };
    expect(tipoTurnoStardive(inbound, 7, true)).toBe('control');
    expect(tipoTurnoStardive(inbound, 7)).toBeNull();
    expect(tipoTurnoStardive(inbound, 8, true)).toBeNull();
    expect(tipoTurnoStardive({ ...inbound, authorised: false }, 7, true)).toBeNull();
    expect(tipoTurnoStardive({ ...inbound, agenteId: 'otro' }, 7, true)).toBeNull();
  });

  it('el estado no conecta cuando está desactivado o no cambia de dispositivo si falla', async () => {
    const crear = vi.fn(
      () =>
        new PuenteMovil('http://127.0.0.1:8790', 'fixture', async () => {
          throw new Error('puente caído');
        }),
    );
    expect(await estadoStardive({}, crear)).toMatch(/no está configurado/);
    expect(crear).not.toHaveBeenCalled();
    expect(await estadoStardive(env, crear)).toMatch(/No he probado otro dispositivo/);
    expect(crear).toHaveBeenCalledOnce();
  });
});
