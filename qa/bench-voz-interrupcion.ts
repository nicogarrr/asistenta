/**
 * node --import tsx qa/bench-voz-interrupcion.ts
 *
 * Prueba de orquestación, NO de reconocimiento ni de latencia doméstica.
 * Session, voiceUtteranceTurn, Gate, movil_control, el cliente del puente y la
 * cola de frases son los reales. PCM, VAD, STT, modelo, respuesta al botón,
 * transporte, pantalla y audio de salida son dobles locales: nada sale del proceso.
 * El reloj PCM se adelanta por bloques. performance.now() solo mide trabajo local.
 */
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trimForSpeech } from '../src/daemon/speech-text.js';
import { VOICE_PREFIX, voiceUtteranceTurn } from '../src/daemon/voice-turn.js';
import { PuenteMovil } from '../src/movil/puente.js';
import { GuardiaRunMovil } from '../src/movil/run-guard.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';
import { speakPhrases, splitPhrases } from '../src/voice/phrases.js';

// Gate registra sus decisiones: las simuladas no van al estado ni al log del usuario.
process.env.PA_STATE_DIR = join(tmpdir(), `qa-voz-${randomUUID()}`);
process.env.PA_OBSIDIAN_VAULT = '';
process.env.PA_LOG_LEVEL = 'error';
const { Gate } = await import('../src/permissions.js');
const { ConversationSession, SAMPLE_RATE } = await import('../src/voice/conversation.js');

const orden = 'Baja una pantalla en el iPhone';
const bloqueMs = 100;
const tono = (amp: number) =>
  Float32Array.from(
    { length: SAMPLE_RATE / 10 },
    (_, i) => amp * Math.sin((i * 2 * Math.PI * 220) / SAMPLE_RATE),
  );
const [eco, voz, silencio] = [tono(0.12), tono(0.6), tono(0)] as const;
const muestrasPorPulso = voz.filter((v) => Math.abs(v) > 0.3).length;
const vaciar = () => new Promise<void>((resolve) => setImmediate(resolve));

async function pasada(modo: 'auriculares' | 'altavoces', demora: number, aprobar = true) {
  const altavoz = modo === 'altavoces';
  const pulsos = altavoz ? 4 : 3;
  const vad = Promise.withResolvers<number>();
  const anterior = Promise.withResolvers<void>();
  let reloj = 0;
  let botones = 0;
  let gestos = 0;
  let lecturas = 0;
  let audios = 0;
  let finVozAStt: number | null = null;
  let inicio = 0;
  let decision = 0;
  let primera = 0;
  let verificado = 0;
  let audio = 0;
  const puente = new PuenteMovil('https://simulado.invalid', 'prueba', async (_, init) => {
    const { accion } = JSON.parse(init?.body ?? '{}');
    if (accion === 'leer') lecturas++;
    else if (accion === 'deslizar' && botones === 1 && aprobar) gestos++;
    else throw new Error('gesto inesperado');
    const texto = gestos ? 'Fila inferior' : 'Fila superior';
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, texto }) };
  });
  const tool = createMovilControlTool(() => puente, { guardia: new GuardiaRunMovil() });
  const gate = new Gate({
    approver: ({ args }) => {
      if (args.action === 'leer') return true;
      botones++;
      return aprobar && args.action === 'deslizar';
    },
  });
  const s = new ConversationSession({
    bargeIn: modo,
    bargeVad: () => vad.promise,
    speakerGate: async (pcm) =>
      pcm.filter((v) => Math.abs(v) > 0.3).length === pulsos * muestrasPorPulso,
    transcriber: async () => {
      finVozAStt = reloj;
      inicio = performance.now();
      return orden;
    },
    onClose: () => {},
    onUtterance: (frase) =>
      voiceUtteranceTurn({ key: 'telegram:prueba:42', chatId: '42' }, frase, {
        account: 'prueba',
        nextN: () => 1,
        getThread: async (key) => ({ key }),
        linkMessage: () => {},
        logUtterance: () => {},
        enqueue: async (_, work) => work(),
        runTurn: async ({ key }, entrada, texto, { spoken }) => {
          if (texto !== `${VOICE_PREFIX} ${orden}`) return;
          decision = performance.now();
          const comprobar = async (args: Record<string, unknown>) =>
            (await gate.check(key, { tool: tool.name, actor: entrada.userId, args })).verdict ===
            'allow';
          const leer = { plataforma: 'iphone', action: 'leer' } as const;
          if (!(await comprobar(leer))) return;
          primera = performance.now();
          const antes = await tool.execute('leer', leer);
          const vista = (antes.details as { vista?: string }).vista;
          if (!vista) return;
          const gesto = {
            plataforma: 'iphone',
            action: 'deslizar',
            x: 100,
            y: 680,
            x2: 100,
            y2: 120,
            vista,
            look: true,
          } as const;
          if (!(await comprobar(gesto))) return;
          const despues = await tool.execute('bajar', gesto);
          const final = (despues.details as { vista?: string }).vista;
          if (!final || final === vista || lecturas !== 3 || gestos !== 1) return;
          verificado = performance.now();
          await spoken('He bajado una pantalla.');
        },
        speak: async (text) => {
          const frases = splitPhrases(trimForSpeech(text));
          await s.speak(async (ctl) => {
            await speakPhrases(frases, {
              synth: async (frase) => frase,
              play: () => {
                audios++;
                audio = performance.now();
                return { done: Promise.resolve(), stop: () => {} };
              },
              remove: () => {},
              onPhraseStart: () => ctl.phraseStart(),
            }).done;
          });
        },
      }),
  });

  const reproduccion = s.speak(() => anterior.promise, { stop: () => anterior.resolve() });
  for (let i = 0; i < 5; i++) s.feed(altavoz ? eco : silencio);
  for (let i = 0; i < pulsos; i++) s.feed(voz);
  const callar = () => {
    reloj += bloqueMs;
    s.feed(silencio);
  };
  for (let i = 0; i < demora; i++) callar();
  vad.resolve(0.98);
  await vaciar();
  anterior.resolve();
  const corte = await reproduccion;
  for (let i = 0; i < 10; i++) {
    callar();
    await vaciar();
  }
  s.close('apagado');
  const ok =
    corte === 'interrumpido' &&
    botones === 1 &&
    gestos === 1 &&
    audios === 1 &&
    finVozAStt !== null;
  return {
    ok,
    demora,
    denegado: !aprobar && botones === 1 && gestos === 0 && audios === 0,
    pcmMs: finVozAStt,
    decision: decision - inicio,
    primeraTool: primera - inicio,
    verifica: verificado - inicio,
    primerAudio: audio - inicio,
  };
}

function percentiles(muestras: number[]) {
  muestras.sort((a, b) => a - b);
  const p = (n: number) => muestras[Math.ceil(n * muestras.length) - 1]?.toFixed(3);
  return { n: muestras.length, p50: p(0.5), p95: p(0.95) };
}

const demoras = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12];
const filas = [];
const denegadas = [];
for (const modo of ['auriculares', 'altavoces'] as const) {
  await pasada(modo, 0); // calentar el esquema y el motor de JS
  for (let i = 0; i < 5; i++) {
    for (const n of demoras) filas.push(await pasada(modo, n));
  }
  denegadas.push(await pasada(modo, 0, false));
}
const completas = filas.filter((f) => f.ok);
console.log({
  n: filas.length,
  completas: completas.length,
  completasConDemora: completas.filter((f) => f.demora > 0).length,
  denegadasSinGesto: denegadas.filter((f) => f.denegado).length,
  pcmFinVozASttMs: percentiles(completas.map((f) => f.pcmMs ?? NaN)),
  paredLocalDesdeSttSimuladoMs: {
    decision: percentiles(completas.map((f) => f.decision)),
    primeraTool: percentiles(completas.map((f) => f.primeraTool)),
    verifica: percentiles(completas.map((f) => f.verifica)),
    primerAudioSimulado: percentiles(completas.map((f) => f.primerAudio)),
  },
});
if (completas.length !== filas.length || denegadas.some((f) => !f.denegado)) process.exitCode = 1;
