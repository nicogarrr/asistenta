import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import type { Inbound } from '../src/channels/types.js';
import { PanelStop } from '../src/daemon/panel-stop.js';
import { crearEncargos, type Encargos } from '../src/recuperacion/encargos.js';
import { startWebUi } from '../src/webui/server.js';

const token = 'solo-prueba-de-consulta';
const owner = 71;
const consulta = '¿Cuál es el estado del último encargo?';
const primerTurno = 'Busca un horario en el PC';
const dm: Inbound = {
  channel: 'telegram',
  account: 'main',
  chatId: '71',
  userId: '71',
  isGroup: false,
  authorised: true,
  text: '/stop',
  messageId: '1',
  receivedAt: '2026-01-03T00:00:00Z',
};

/**
 * Se ejecuta el despacho real del daemon antes de construir el hilo (cli.ts),
 * no un doble que presuponga el orden consulta→nuevo intento. El resto del
 * turno sí es un doble: nunca se abre el agente ni se conecta un dispositivo.
 */
function chatAntesDelAgente(panelStop: PanelStop, encargos: Encargos) {
  const cli = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
  const inicio = '// Consultar desde otro dispositivo no inicia un turno ni caduca su recibo.';
  const offset = cli.indexOf(inicio);
  const fin = cli.indexOf('// Multiagente:', offset);
  if (offset < 0 || fin < 0) throw new Error('No se encuentra el despacho del chat del panel.');
  const antes = cli.slice(offset, fin);
  return runInNewContext(`(said, opts) => { ${antes}; return { intentoPanel }; }`, {
    panelStop,
    tareas: { encargos },
    vigilanteOwnerId: owner,
  }) as (
    texto: string,
    opts: { signal?: AbortSignal },
  ) => { text: string } | { intentoPanel: symbol };
}

async function abrir(conHistorial: boolean) {
  const valores = new Map<string, string>();
  const kvSet = vi.fn((k: string, v: string) => valores.set(k, v));
  const encargos = crearEncargos(
    { kvSet, kvGet: (k) => valores.get(k) ?? null },
    { kind: 'start', token },
    owner,
  );
  if (conHistorial) {
    const t = encargos.iniciar(
      { cuenta: 'main', owner },
      'Pon la tele y busca en el PC',
      () => true,
    );
    t?.antes('lectura', 'browser', 'snapshot', false);
    t?.despues('lectura', { bloqueado: false, fallo: false, respuesta: true });
  }
  kvSet.mockClear();
  const panelStop = new PanelStop(owner);
  const ruta = chatAntesDelAgente(panelStop, encargos);
  let anterior: { intento: symbol; texto: string } | undefined;
  const agente = vi.fn((texto: string) => ({
    text: texto === primerTurno ? 'Sin modelo.' : 'Otro turno.',
    outage: true as const,
  }));
  const recuperado = vi.fn((texto: string) => ({ text: texto }));
  const web = await startWebUi({
    token,
    status: () => ({}),
    memory: () => [],
    sessions: () => [],
    auditVerify: () => ({}),
    registrarTurno: (corte) => panelStop.registrar(corte),
    chat: async (texto, opts) => {
      const r = ruta(texto, opts ?? {});
      if ('text' in r) return r;
      anterior = { intento: r.intentoPanel, texto };
      return panelStop.reintentos.terminar(r.intentoPanel, agente(texto));
    },
    retry: async (_signal, recibo) => {
      if (!anterior || !panelStop.reintentos.tomar(anterior.intento, recibo)) return null;
      return recuperado(anterior.texto);
    },
    transcribe: async (audio) => audio.toString(),
    speak: async () => null,
  });
  const post = (ruta: 'chat' | 'chat/retry' | 'voz', dato: unknown, tokenActual = token) =>
    fetch(`${web.url}/api/${ruta}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenActual}`,
        'Content-Type': ruta === 'voz' ? 'audio/wav' : 'application/json',
      },
      body: ruta === 'voz' ? String(dato) : JSON.stringify(dato),
    });
  const anteriorEnPc = async () => {
    const r = await (await post('chat', { text: primerTurno })).json();
    expect(r.recibo).toMatch(/^[a-f0-9]{32}$/);
    return { recibo: r.recibo };
  };
  return { web, post, anteriorEnPc, kvSet, agente, recuperado, panelStop };
}

describe('Consultar el mismo encargo desde otra superficie sin cambiar de turno', () => {
  it.each([
    ['chat', true],
    ['chat', false],
    ['voz', true],
    ['voz', false],
  ] as const)(
    '%s deja válido el recibo del PC y no escribe (historial: %s)',
    async (canal, conHistorial) => {
      const b = await abrir(conHistorial);
      try {
        const recibo = await b.anteriorEnPc();
        const peticion = await b.post(canal, canal === 'voz' ? consulta : { text: consulta });
        expect(peticion.status).toBe(200);
        const estado = await peticion.json();
        expect(estado.text).toContain(conHistorial ? 'PC' : 'No tengo un estado reciente');
        expect(estado).not.toHaveProperty('recibo');
        expect(b.agente).toHaveBeenCalledTimes(1);
        expect(b.kvSet).not.toHaveBeenCalled();
        expect(b.recuperado).not.toHaveBeenCalled();

        // Simulación del clic ya existente: identidad del turno, no herramientas.
        expect(await (await b.post('chat/retry', recibo)).json()).toEqual({ text: primerTurno });
        expect(b.recuperado).toHaveBeenCalledExactlyOnceWith(primerTurno);
        expect((await b.post('chat/retry', recibo)).status).toBe(409);
      } finally {
        await b.web.close();
      }
    },
  );

  it('un nuevo turno real desplaza la marca, una consulta sin sesión no llega y /stop sigue acotado', async () => {
    const b = await abrir(true);
    try {
      const recibo = await b.anteriorEnPc();
      expect((await b.post('voz', consulta, 'otra-sesion')).status).toBe(401);
      expect(b.agente).toHaveBeenCalledTimes(1);
      expect(b.panelStop.parar({ ...dm, account: 'secundaria' }, owner)).toBe(0);
      expect(b.panelStop.parar({ ...dm, userId: '72' }, owner)).toBe(0);
      expect(await (await b.post('chat/retry', recibo)).json()).toEqual({ text: primerTurno });

      const siguiente = await b.anteriorEnPc();
      const normal = await (
        await b.post('chat', { text: 'Estado del último encargo y otra cosa' })
      ).json();
      expect(normal.text).toBe('Otro turno.');
      expect((await b.post('chat/retry', siguiente)).status).toBe(409);

      const ultimo = await b.anteriorEnPc();
      b.panelStop.parar(dm, owner);
      expect((await b.post('chat/retry', ultimo)).status).toBe(409);
      expect(b.recuperado).toHaveBeenCalledExactlyOnceWith(primerTurno);
      expect(b.kvSet).not.toHaveBeenCalled();
    } finally {
      await b.web.close();
    }
  });
});
