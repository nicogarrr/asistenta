import { describe, expect, it, vi } from 'vitest';
import type { Inbound } from '../src/channels/types.js';
import { outageRecovery } from '../src/core/friendly-error.js';
import { PanelStop } from '../src/daemon/panel-stop.js';
import { esReciboPanel, ReintentosPanel } from '../src/daemon/reintento-panel.js';
import { startWebUi } from '../src/webui/server.js';

const caida = { text: 'Sin modelo.', outage: true as const };
const titular: Inbound = {
  channel: 'telegram',
  account: 'main',
  chatId: '71',
  userId: '71',
  isGroup: false,
  authorised: true,
  messageId: '9',
  text: '/stop',
  receivedAt: '2026-01-03T00:00:00Z',
};

describe('Reintentar solo el intento del panel que falló', () => {
  it('solo emite recibos si se sabe que no hubo una acción ni resultados', () => {
    const r = new ReintentosPanel();
    const base = { text: '', error: 'fetch failed', toolCalls: 1 };
    expect(outageRecovery(base)).toBe('verify');
    expect(outageRecovery({ ...base, possibleEffects: 0 })).toBe('retry');
    for (const respuesta of [
      { text: 'hecho' },
      { ...caida, images: ['captura'] },
      { ...caida, files: [{ name: 'a', url: 'b' }] },
    ]) {
      expect(r.terminar(r.iniciar(), respuesta)).not.toHaveProperty('recibo');
    }
    const a = r.iniciar();
    r.iniciar();
    expect(r.terminar(a, caida)).toEqual({ text: caida.text });
  });

  it('un nuevo turno, incluso pendiente, desplaza la marca antes de rebobinar', () => {
    const r = new ReintentosPanel();
    const a = r.iniciar();
    const id = r.terminar(a, caida).recibo ?? '';
    const b = r.iniciar();
    expect(r.tomar(a, id)).toBeUndefined();
    const otro = r.terminar(b, caida).recibo ?? '';
    expect(r.tomar(a, otro)).toBeUndefined();
    expect(r.tomar(b, id)).toBeUndefined();
    const cola = r.tomar(b, otro);
    if (!cola) throw Error('no se consumió el recibo correcto');
    expect(r.vigente(cola)).toBe(true);
    r.iniciar();
    expect(r.vigente(cola)).toBe(false);
  });

  it('la orden de otra cuenta no corta el recibo; /stop del dueño sí', () => {
    const p = new PanelStop(71);
    const a = p.reintentos.iniciar();
    const id = p.reintentos.terminar(a, caida).recibo ?? '';
    p.parar({ ...titular, account: 'otra' }, 71);
    expect(p.reintentos.vigente(a)).toBe(true);
    p.parar(titular, 71);
    expect(p.reintentos.tomar(a, id)).toBeUndefined();
    const b = p.reintentos.iniciar();
    expect(p.reintentos.tomar(b, id)).toBeUndefined();
  });

  it('una sesión nueva y un recibo caducado no permiten repetir', () => {
    const r = new ReintentosPanel(),
      a = r.iniciar();
    const id = r.terminar(a, caida).recibo ?? '';
    expect(new ReintentosPanel().tomar(a, id)).toBeUndefined();
    const futuro = Date.now() + 31 * 60_000;
    const ahora = vi.spyOn(Date, 'now').mockReturnValue(futuro);
    try {
      expect(r.tomar(a, id)).toBeUndefined();
    } finally {
      ahora.mockRestore();
    }
    expect(r.tomar(a, id)).toBeUndefined();
  });

  it('HTTP: una sola petición gana al competir; el segundo fallo rota el recibo', async () => {
    const p = new PanelStop(71);
    let intentos = 0,
      ejecuciones = 0;
    let marca = p.reintentos.iniciar();
    const token = 'sintetico-no-usado';
    const web = await startWebUi({
      token,
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      registrarTurno: (corte) => p.registrar(corte),
      chat: async () => p.reintentos.terminar(marca, caida),
      retry: async (_signal, id) => {
        intentos++;
        const nuevo = p.reintentos.tomar(marca, id);
        if (!nuevo) return null;
        marca = nuevo;
        ejecuciones++;
        return p.reintentos.terminar(nuevo, ejecuciones === 1 ? caida : { text: 'Lista' });
      },
    });
    const post = async (body: unknown, ruta = 'chat/retry', credencial = token) =>
      fetch(`${web.url}/api/${ruta}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${credencial}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    try {
      const r = await post({ text: 'A' }, 'chat');
      expect(r.headers.get('cache-control')).toBe('no-store');
      const inicio = (await r.json()) as { recibo: string };
      expect(esReciboPanel(inicio.recibo)).toBe(true);
      for (const recibo of [undefined, null, 123, '', 'f'.repeat(33), ['x']]) {
        expect((await post({ recibo })).status).toBe(409);
      }
      expect((await post(inicio, 'chat/retry', 'otra')).status).toBe(401);
      expect(intentos).toBe(0);
      const pedidos = await Promise.all([post(inicio), post(inicio)]);
      expect(pedidos.map((x) => x.status).sort()).toEqual([200, 409]);
      const fallo = (await pedidos.find((x) => x.ok)?.json()) as { recibo: string };
      expect(esReciboPanel(fallo.recibo)).toBe(true);
      expect(fallo.recibo).not.toBe(inicio.recibo);
      expect((await post(inicio)).status).toBe(409);
      expect(ejecuciones).toBe(1);
      expect(await (await post(fallo)).json()).toEqual({ text: 'Lista' });
      expect((await post(fallo)).status).toBe(409);
      expect(ejecuciones).toBe(2);
    } finally {
      await web.close();
    }
  });
});
