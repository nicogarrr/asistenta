import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { markQaInbox } from '../src/channels/qa-origin.js';
import { chatKey, type Inbound } from '../src/channels/types.js';
import { runPanelChat } from '../src/daemon/panel-chat.js';
import { PanelStop } from '../src/daemon/panel-stop.js';
import { voiceSideInbound } from '../src/daemon/voice-turn.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import { guardarResto, liberarTrasResto, tomarResto } from '../src/webui/voz-rapida.js';

const dm: Inbound = {
  channel: 'telegram',
  account: 'main',
  chatId: '71',
  userId: '71',
  authorised: true,
  isGroup: false,
  text: '/stop',
  messageId: '5',
  receivedAt: '2026-01-03T00:00:00Z',
};
const token = 'prueba-local-panel';
const detenido = { detenido: true, text: 'Turno detenido.' };

const abrir = (panel: PanelStop, deps: Partial<WebUiDeps>) =>
  startWebUi({
    token,
    status: () => ({}),
    memory: () => [],
    sessions: () => [],
    auditVerify: () => ({}),
    registrarTurno: (corte: AbortController) => panel.registrar(corte),
    ...deps,
  });
const post = (url: string, ruta: string, accept = 'application/json') =>
  fetch(`${url}/api/${ruta}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': ruta === 'voz' ? 'audio/wav' : 'application/json',
      Accept: accept,
    },
    body:
      ruta === 'voz'
        ? 'audio simulado'
        : JSON.stringify(
            ruta === 'chat/retry' ? { recibo: 'c'.repeat(32) } : { text: 'abre el documento' },
          ),
  });

describe('parar el panel sin conceder una identidad compartida', () => {
  it('solo el /stop escrito por el titular verificado en su DM principal', () => {
    expect(chatKey(dm)).toBe('telegram:main:71');
    expect(chatKey(dm)).not.toBe('telegram:dm:71');
    const panel = new PanelStop(71);
    const corte = new AbortController();
    panel.registrar(corte);
    const qa = { ...dm };
    markQaInbox(qa);
    const micro = voiceSideInbound('main', { chatId: '71' }, '/stop').inbound;
    for (const parcial of [
      { channel: 'whatsapp' },
      { account: 'segundo' },
      { account: 'dm' },
      { chatId: '-11', isGroup: true },
      { userId: '72' },
      { chatId: '72' },
      { chatId: '710' },
      { isGroup: true },
      { isGroup: undefined },
      { threadId: '8' },
      { replyToMessageId: '99' },
      { threadId: '' },
      { forwardedFrom: 'otro' },
      { forwardedFrom: '' },
      { authorised: false },
      { text: '/stop otro' },
      { text: 'sí' },
      { text: '/stop@otro_bot' },
    ])
      expect(panel.parar({ ...dm, ...parcial }, 71)).toBe(0);
    for (const m of [qa, micro]) expect(panel.parar(m, 71)).toBe(0);
    for (const id of [null, 0, 72, Number.NaN]) expect(panel.parar(dm, id)).toBe(0);
    expect(corte.signal.aborted).toBe(false);
    expect(panel.parar(dm, 71)).toBe(1);
    expect(corte.signal.aborted).toBe(true);
    expect(panel.parar(dm, 71)).toBe(0);
  });

  it('sin dueño o con dos dueños distintos no alcanza el panel', () => {
    for (const id of [null, 72]) {
      const panel = new PanelStop(id);
      const corte = new AbortController();
      panel.registrar(corte);
      expect(panel.parar(dm, 71)).toBe(0);
      expect(corte.signal.aborted).toBe(false);
    }
  });

  it('descarta reintentos antiguos, no el trabajo que nazca al notificar el corte', () => {
    const panel = new PanelStop(71);
    const viejo = new AbortController(),
      vivo = new AbortController(),
      nuevo = new AbortController();
    const anterior = panel.vigente(viejo.signal);
    panel.registrar(viejo)();
    panel.registrar(vivo);
    vivo.signal.addEventListener('abort', () => panel.registrar(nuevo));
    expect(anterior?.()).toBe(true);
    expect(panel.parar(dm, 71)).toBe(1);
    expect(anterior?.()).toBe(false);
    expect(viejo.signal.aborted).toBe(false);
    expect(nuevo.signal.aborted).toBe(false);
    const posterior = panel.vigente(nuevo.signal);
    expect(posterior?.()).toBe(true);
    nuevo.abort();
    expect(posterior?.()).toBe(false);
    expect(panel.parar(dm, 71)).toBe(0);
  });

  it('no registra sin autorización ni alcanza Atajos aunque utilice la misma función chat', async () => {
    const panel = new PanelStop(71);
    const inicio = Promise.withResolvers<void>(),
      salir = Promise.withResolvers<void>();
    const web = await abrir(panel, {
      chat: async (_t, o) => {
        inicio.resolve();
        await salir.promise;
        return { text: o?.signal ? 'no' : 'intacto' };
      },
    });
    try {
      const no = await fetch(`${web.url}/api/chat`, { method: 'POST', body: '{}' });
      expect(no.status).toBe(401);
      const pedido = post(web.url, 'atajo');
      await inicio.promise;
      expect(panel.parar(dm, 71)).toBe(0);
      salir.resolve();
      expect(await (await pedido).text()).toBe('intacto');
    } finally {
      salir.resolve();
      await web.close();
    }
  });

  it('chat y retry en cola: no ejecuta ni recuerda lo cancelado, no toca otra tarea del mismo hilo', async () => {
    const panel = new PanelStop(71);
    const barrera = Promise.withResolvers<void>(),
      lista = Promise.withResolvers<void>();
    const hilo = { key: 'telegram:dm:71#main', active: true, tail: barrera.promise, generation: 9 };
    const llamadas: string[] = [];
    let enCola = 0;
    const turno = (texto: string, signal?: AbortSignal) =>
      runPanelChat(hilo, texto, {
        signal,
        onOcupado: () => {
          if (++enCola === 2) lista.resolve();
        },
        command: () => {
          llamadas.push(`comando ${texto}`);
          return null;
        },
        remember: () => llamadas.push(`recordar ${texto}`),
        runTurn: async (_t, m, out) => {
          llamadas.push(m);
          out.answer(m);
        },
      });
    const web = await abrir(panel, {
      chat: (t, o) => turno(t, o?.signal),
      retry: (s) => turno('reintento', s),
    });
    try {
      const pedidos = [post(web.url, 'chat'), post(web.url, 'chat/retry')];
      await lista.promise;
      const fondo = turno('fondo');
      const n = panel.parar(dm, 71);
      // El panel se libera aunque la tarea que tenía delante siga bloqueada.
      for (const pedido of pedidos) expect(await (await pedido).json()).toEqual(detenido);
      barrera.resolve();
      expect(n).toBe(2);
      expect(await fondo).toEqual({ text: 'fondo' });
      expect(llamadas).toEqual(['comando fondo', 'recordar fondo', 'fondo']);
      expect(hilo.generation).toBe(9);
      expect(await (await post(web.url, 'chat')).json()).toEqual({ text: 'abre el documento' });
      expect(panel.parar(dm, 71)).toBe(0);
    } finally {
      barrera.resolve();
      await web.close();
    }
  });

  it('el resultado tardío del turno vivo no expone adjuntos ni provoca un reintento', async () => {
    const panel = new PanelStop(71);
    const inicio = Promise.withResolvers<void>(),
      salir = Promise.withResolvers<void>();
    let estado: AbortSignal | undefined;
    const web = await abrir(panel, {
      chat: async (_t, o) => {
        estado = o?.signal;
        inicio.resolve();
        await salir.promise;
        return { text: 'contenido tardío', images: ['data:image/png;base64,QQ=='], outage: true };
      },
    });
    try {
      const r = post(web.url, 'chat');
      await inicio.promise;
      panel.parar(dm, 71);
      expect(await (await r).json()).toEqual(detenido);
      salir.resolve();
      expect(estado?.aborted).toBe(true);
    } finally {
      salir.resolve();
      await web.close();
    }
  });

  it.each(['application/x-ndjson', 'application/json'])(
    '%s: durante la transcripción devuelve un único cierre y no ejecuta el audio',
    async (accept) => {
      const panel = new PanelStop(71);
      const inicio = Promise.withResolvers<void>(),
        oir = Promise.withResolvers<string>();
      const chat = vi.fn(async () => ({ text: 'respuesta tardía' })),
        speak = vi.fn(async () => null);
      const web = await abrir(panel, {
        chat,
        speak,
        transcribe: async () => {
          inicio.resolve();
          return oir.promise;
        },
      });
      try {
        const r = post(web.url, 'voz', accept);
        await inicio.promise;
        panel.parar(dm, 71);
        oir.resolve('abre la cámara');
        const partes = (await (await r).text())
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l));
        expect(partes.filter((x) => x.tipo !== 'estado')).toEqual([
          accept.includes('ndjson') ? { tipo: 'fin', ...detenido } : detenido,
        ]);
        expect(chat).not.toHaveBeenCalled();
        expect(speak).not.toHaveBeenCalled();
      } finally {
        oir.resolve('');
        await web.close();
      }
    },
  );

  it('el segundo audio sigue siendo cancelable tras acabar el POST y no se puede recoger dos veces', async () => {
    const panel = new PanelStop(71);
    const audio = Promise.withResolvers<void>();
    const web = await abrir(panel, {
      transcribe: async () => 'explica la situación',
      chat: async () => ({
        text: 'Esta primera frase ya tiene más de cuarenta caracteres. Esta segunda no debe llegar.',
      }),
      speak: async (t) => {
        if (t.includes('segunda')) await audio.promise;
        return { data: Buffer.from('audio'), mimeType: 'audio/wav' };
      },
    });
    try {
      const primero = await (await post(web.url, 'voz')).json();
      expect(primero.audioResto).toEqual(expect.any(String));
      const resto = () =>
        fetch(`${web.url}/api/voz/resto?id=${primero.audioResto}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      panel.parar(dm, 71);
      audio.resolve();
      expect(await (await resto()).json()).toEqual(detenido);
      expect((await resto()).status).toBe(404);
      expect(panel.parar(dm, 71)).toBe(0);
    } finally {
      audio.resolve();
      await web.close();
    }
  });

  it('«Sigo pensando»: /stop también cierra el GET activo antes de que llegue la respuesta', async () => {
    const panel = new PanelStop(71);
    const corte = new AbortController();
    const tarea = Promise.withResolvers<string>();
    const id = guardarResto(tarea.promise, 60_000, corte);
    liberarTrasResto(id, corte, panel.registrar(corte));
    const entrega = tomarResto(id);
    expect(panel.parar(dm, 71)).toBe(1);
    expect(await entrega).toEqual(detenido);
    tarea.resolve('ya no procede');
    expect(await tomarResto(id)).toBeNull();
    expect(panel.parar(dm, 71)).toBe(0);
  });

  it('un resto que caduca sin recoger no deja viva una orden ni anula otro controlador', async () => {
    vi.useFakeTimers();
    try {
      const panel = new PanelStop(71);
      const corte = new AbortController();
      const otro = new AbortController();
      const id = guardarResto(Promise.resolve('audio'), 20, corte);
      liberarTrasResto(id, corte, panel.registrar(corte));
      liberarTrasResto(id, otro, panel.registrar(otro));
      await vi.advanceTimersByTimeAsync(21);
      expect(corte.signal.aborted).toBe(true);
      expect(otro.signal.aborted).toBe(false);
      expect(await tomarResto(id)).toBeNull();
      expect(panel.parar(dm, 71)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('el daemon comparte solo el corte de una petición, no el borrado ni el botón de un hilo', () => {
    const cli = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
    expect(cli).toContain('new PanelStop(gateOwnerId)');
    expect(cli).toContain('registrarTurno: (corte) => panelStop.registrar(corte)');
    expect(cli.match(/panelStop\.parar\(/g)).toHaveLength(1);
    expect(cli).toMatch(
      /isBusyStopToken\(args\.trim\(\)\)\s*\? cmdStopBusy\(inbound, args\.trim\(\)\)\s*: cmdStop\(inbound, panelStop\.parar\(inbound, vigilanteOwnerId\)\)/,
    );
    expect(cli).toContain('await cmdStop(inbound);');
  });
});
