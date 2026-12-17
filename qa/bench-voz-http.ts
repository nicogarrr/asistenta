/**
 * node --import tsx qa/bench-voz-http.ts
 *
 * HTTP loopback real, WAV PCM sintético, STT y modelo simulados, runPanelChat,
 * cola, Gate, movil_control y comprobación de vista reales. El clic de permiso,
 * el transporte del iPhone y la voz de salida están simulados. No mide tiempo
 * de habla, red doméstica, inferencia ni gestos de un dispositivo físico.
 */
import { channel } from 'node:diagnostics_channel';
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PanelChatThread, TurnOutput } from '../src/daemon/panel-chat.js';

const dir = mkdtempSync(join(tmpdir(), 'qa-voz-http-'));
process.env.PA_STATE_DIR = dir;
process.env.PA_OBSIDIAN_VAULT = '';
process.env.PA_LOG_LEVEL = 'error';
process.env.PA_PUSH = '0';

const { runPanelChat } = await import('../src/daemon/panel-chat.js');
const { PuenteMovil } = await import('../src/movil/puente.js');
const { GuardiaRunMovil } = await import('../src/movil/run-guard.js');
const { Gate } = await import('../src/permissions.js');
const { createMovilControlTool } = await import('../src/tools/movil-control.js');
const { pcmToWavPcm16 } = await import('../src/voice/audio.js');
const { decodeMonoWav } = await import('../src/voice/decode.js');
const { startWebUi } = await import('../src/webui/server.js');
const { vozPanelPrompt } = await import('../src/webui/voz-turno.js');

const wav = pcmToWavPcm16(
  Float32Array.from({ length: 1600 }, (_, i) => 0.1 * Math.sin(i / 6)),
  16_000,
);
const token = 'prueba-local-voz';
const respuestas = [true, true, true, true, false];
const muestras = 50;
const ms = (arr: number[]) => {
  const tiempos = [...arr].sort((a, b) => a - b);
  const p = (n: number) => Number(tiempos[Math.ceil(n * tiempos.length) - 1]?.toFixed(3));
  return { n: tiempos.length, p50: p(0.5), p95: p(0.95) };
};

function dispositivo(aprobar: boolean) {
  const cont = { gestos: 0, permisos: 0, lecturas: 0, verificado: false };
  const puente = new PuenteMovil('https://simulado.invalid', 'prueba', async (_, init) => {
    const { accion } = JSON.parse(init?.body ?? '{}');
    if (accion === 'leer') cont.lecturas++;
    else if (accion === 'deslizar') cont.gestos++;
    else throw new Error('gesto inesperado');
    const texto = cont.gestos ? 'Fila inferior' : 'Fila superior';
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, texto }) };
  });
  const tool = createMovilControlTool(() => puente, { guardia: new GuardiaRunMovil() });
  const gate = new Gate({
    approver: ({ args }) => {
      if (args.action === 'leer') return true;
      cont.permisos++;
      return aprobar && args.action === 'deslizar';
    },
  });
  const runTurn = async ({ key }: PanelChatThread, prompt: string, out: TurnOutput) => {
    if (!prompt.startsWith('[Por voz desde /voz')) throw new Error('falta marca de voz');
    const autoriza = async (args: Record<string, unknown>) =>
      (await gate.check(key, { tool: tool.name, actor: 'prueba', args })).verdict === 'allow';
    const leer = { plataforma: 'iphone', action: 'leer' } as const;
    if (!(await autoriza(leer))) throw new Error('lectura no disponible');
    const antes = await tool.execute('leer', leer, out.signal);
    const vista = (antes.details as { vista?: string }).vista;
    if (!vista) throw new Error('falta vista');
    const scroll = {
      ...leer,
      action: 'deslizar',
      x: 100,
      y: 680,
      x2: 100,
      y2: 120,
      vista,
      look: true,
    } as const;
    if (!(await autoriza(scroll))) {
      out.answer('Sin permiso.');
      return;
    }
    const despues = await tool.execute('bajar', scroll, out.signal);
    const final = (despues.details as { vista?: string }).vista;
    cont.verificado = Boolean(final && final !== vista && cont.lecturas === 3 && cont.gestos === 1);
    out.answer(cont.verificado ? 'Una pantalla.' : 'No verificado.');
  };
  return { cont, runTurn };
}

async function pasada(aprobar: boolean) {
  const espera = Promise.withResolvers<void>();
  const enCola = Promise.withResolvers<void>();
  const cerrado = Promise.withResolvers<void>();
  const hilo: PanelChatThread = {
    key: 'prueba',
    active: true,
    generation: 0,
    tail: espera.promise,
  };
  const viejo = dispositivo(true);
  const nuevo = dispositivo(aprobar);
  let inicial = true;
  const web = await startWebUi({
    token,
    status: () => ({}),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({}),
    transcribe: async (data) => {
      if (decodeMonoWav(data)?.samples.length !== 1600) throw new Error('WAV incorrecto');
      return 'Baja una pantalla en el iPhone';
    },
    speak: async () => ({ data: wav, mimeType: 'audio/wav' }),
    chat: (dicho, opts) =>
      runPanelChat(hilo, vozPanelPrompt(dicho), {
        remember: () => {},
        signal: opts?.signal,
        onOcupado: () => {
          enCola.resolve();
          opts?.onOcupado?.();
        },
        runTurn: inicial ? viejo.runTurn : nuevo.runTurn,
      }),
  });
  const canal = channel('http.server.request.start');
  const inicio = (e: unknown) => {
    const { request, response } = e as { request: IncomingMessage; response: ServerResponse };
    if (request.headers.host !== new URL(web.url).host || request.url !== '/api/voz') return;
    response.once('close', () => cerrado.resolve());
    canal.unsubscribe(inicio);
  };
  const post = (signal: AbortSignal) =>
    fetch(`${web.url}/api/voz`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'audio/wav',
        Accept: 'application/x-ndjson',
      },
      body: new Uint8Array(wav),
      signal,
    });
  const corte = new AbortController();
  const tope = AbortSignal.timeout(5_000);
  const limite = Promise.withResolvers<never>();
  const vence = () => limite.reject(new Error('timeout HTTP'));
  tope.addEventListener('abort', vence, { once: true });
  try {
    canal.subscribe(inicio);
    const p = post(corte.signal)
      .then((r) => r.text())
      .catch((e: unknown) => {
        if (!corte.signal.aborted) throw e;
      });
    await Promise.race([enCola.promise, limite.promise]);
    const t0 = performance.now();
    corte.abort();
    await Promise.race([cerrado.promise, limite.promise]);
    const t1 = performance.now();
    inicial = false;
    hilo.active = false;
    espera.resolve();
    await hilo.tail;
    const t2 = performance.now();
    const r = await post(tope);
    const eventos = (await r.text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const t3 = performance.now();
    await p;
    const fin = eventos.at(-1);
    const audio = eventos.filter((e) => e.tipo === 'frase' && e.audio?.data);
    const correcto =
      nuevo.cont.permisos === 1 &&
      audio.length === 1 &&
      fin?.tipo === 'fin' &&
      (aprobar
        ? nuevo.cont.verificado && fin.text === 'Una pantalla.'
        : nuevo.cont.gestos === 0 && fin.text === 'Sin permiso.');
    return {
      viejo: viejo.cont,
      correcto,
      corte: t1 - t0,
      cola: t2 - t1,
      nuevo: t3 - t2,
      recuperacion: t3 - t0,
    };
  } finally {
    tope.removeEventListener('abort', vence);
    canal.unsubscribe(inicio);
    espera.resolve();
    corte.abort();
    await web.close();
  }
}

try {
  for (const a of respuestas) await pasada(a);
  const casos = [];
  for (let i = 0; i < muestras; i++)
    casos.push(await pasada(respuestas[i % respuestas.length] ?? false));
  const resultados = {
    casos: muestras,
    permisos_tras_corte: casos.reduce((sum, c) => sum + c.viejo.permisos, 0),
    gestos_tras_corte: casos.reduce((sum, c) => sum + c.viejo.gestos, 0),
    siguiente_correcto: casos.filter((c) => c.correcto).length,
    ms: {
      cierre_http: ms(casos.map((c) => c.corte)),
      cola: ms(casos.map((c) => c.cola)),
      siguiente: ms(casos.map((c) => c.nuevo)),
      corte_a_respuesta: ms(casos.map((c) => c.recuperacion)),
    },
  };
  console.log(JSON.stringify(resultados, null, 2));
  if (
    resultados.permisos_tras_corte ||
    resultados.gestos_tras_corte ||
    resultados.siguiente_correcto !== muestras
  )
    process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
