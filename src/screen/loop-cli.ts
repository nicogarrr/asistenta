/**
 * `pa loop`: sesión armada del loop continuo tipo Skydive en Windows.
 *
 * Solo con `PA_LOOP=1` (y el ordenador no apagado con PA_COMPUTER_USE=0).
 * Captura frames sin parar quedándose con el que cambió, oye con Soniox en
 * streaming si hay clave (parciales incluidos) o acepta una orden escrita
 * con `--orden`, tickea el modelo rápido y ejecuta cada comando al cerrarse
 * su línea. Lo irreversible pasa por la Gate con pregunta en esta terminal.
 * Presupuesto por defecto: 5 minutos o 600 ticks, lo que llegue antes.
 * Ctrl+C para. Nada de escucha permanente: sin este comando, no hay loop.
 */

import { createInterface } from 'node:readline';
import { loadConfig } from '../config.js';
import { createProviderHandle } from '../core/provider.js';
import { log } from '../log.js';
import { Gate } from '../permissions.js';
import { createSonioxPartialStream, sonioxLoopHabilitado } from '../voice/soniox.js';
import { FfmpegMicCapture } from '../voice/wake.js';
import {
  LOOP_SYSTEM_PROMPT,
  type LoopCommand,
  type LoopExecutor,
  type LoopFrame,
  type LoopModel,
  loopHabilitado,
  speechText,
} from './loop.js';
import {
  construirDashboardMultimodal,
  dashboardTexto,
  LatenciasMultimodal,
  SesionMultimodal,
} from './multimodal.js';
import { WindowsScreen } from './windows.js';

export const LOOP_USAGE =
  'pa loop [--orden "texto"] [--minutos N]   loop continuo tipo Skydive en Windows (necesita PA_LOOP=1; Soniox si hay clave)';

export interface LoopDeps {
  env?: NodeJS.ProcessEnv;
  platform?: string;
  print?: (line: string) => void;
  /** Inyectables para tests: sin Windows, sin red, sin micrófono. */
  run?: (opts: { orden?: string; minutos: number }) => Promise<number>;
}

/** Coordenada 0–1000 de la imagen → píxel real del escritorio virtual. */
export function aPixel(frame: LoopFrame, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.round((frame.originX ?? 0) + (x / 1000) * frame.nativeWidth),
    y: Math.round((frame.originY ?? 0) + (y / 1000) * frame.nativeHeight),
  };
}

export function executorWindows(screen: WindowsScreen): LoopExecutor {
  return {
    async ejecutar(cmd: LoopCommand, frame: LoopFrame): Promise<void> {
      switch (cmd.kind) {
        case 'click': {
          const p = aPixel(frame, cmd.x, cmd.y);
          await screen.click(p.x, p.y);
          return;
        }
        case 'move': {
          const p = aPixel(frame, cmd.x, cmd.y);
          await screen.move(p.x, p.y);
          return;
        }
        case 'scroll': {
          const p = aPixel(frame, cmd.x, cmd.y);
          if (screen.scroll) await screen.scroll(p.x, p.y, cmd.notches);
          return;
        }
        case 'key':
          await screen.key(cmd.key);
          return;
        case 'type':
          await screen.type(cmd.text);
          return;
        default:
          return;
      }
    },
  };
}

/**
 * Tick contra el modelo rápido configurado (`PA_MODELO_RAPIDO`, si no el
 * principal), sin razonamiento (`variant: 'low'` vía opciones del stream) y
 * en streaming: cada delta de texto sale según llega para que el motor
 * ejecute línea a línea. La sesión fija (`pa-loop`) mantiene la caché del
 * prefijo estable entre ticks.
 */
export async function modeloLoop(): Promise<LoopModel> {
  const config = loadConfig();
  const handle = await createProviderHandle(config);
  const fastId = config.fastModel?.trim();
  const model =
    (fastId ? handle.modelById?.(fastId, 'pa-loop') : undefined) ?? handle.modelFor('pa-loop');
  log.info('loop modelo', { model: model.id });
  return async function* ({ frame, speech, signal }) {
    const texto = speechText(speech);
    const stream = handle.streamFn(
      model,
      {
        systemPrompt: LOOP_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Frame ${frame.seq} (${frame.width}x${frame.height}). El dueño dice${speech.ended ? '' : ' (parcial, aún hablando)'}: ${texto || '(nada todavía)'}`,
              },
              { type: 'image', mimeType: frame.mimeType, data: frame.image.toString('base64') },
            ],
            timestamp: Date.now(),
          },
        ],
      },
      { maxTokens: 200, signal, sessionId: 'pa-loop' },
    );
    for await (const event of stream) {
      if (event.type === 'text_delta' && event.delta) yield event.delta;
    }
  };
}

/** Aprobador de la Gate en esta terminal: pregunta y espera un sí explícito. */
export function aprobadorTerminal(print: (l: string) => void) {
  return async (cmd: LoopCommand): Promise<boolean> => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const respuesta = await new Promise<string>((resolve) => {
        rl.question(
          `⚠️ El loop quiere hacer algo irreversible: ${JSON.stringify(cmd)}. ¿Lo permito? (sí/no) `,
          resolve,
        );
      });
      const ok = /^(s|si|sí|y|yes)$/i.test(respuesta.trim());
      print(ok ? 'Permitido.' : 'Denegado.');
      return ok;
    } finally {
      rl.close();
    }
  };
}

async function runLoopReal(
  opts: { orden?: string; minutos: number },
  env: NodeJS.ProcessEnv,
  print: (l: string) => void,
): Promise<number> {
  const screen = new WindowsScreen();
  screen.setScaling(1280);
  const gate = new Gate({ approver: async () => false });
  const preguntar = aprobadorTerminal(print);
  // Una sola sesión multimodal sobre el mismo LoopEngine: guarda de
  // foco/ventana/UAC antes de ejecutar y latencia por etapa instrumentada.
  const latencias = new LatenciasMultimodal();
  const engine = new SesionMultimodal({
    fuente: 'pc',
    latencias,
    sondaFoco: () => screen.focoActual(),
    model: await modeloLoop(),
    executor: executorWindows(screen),
    approver: async (cmd) => {
      // La Gate de verdad decide si esto pregunta; si ella lo deniega de
      // plano, no se pregunta. Si pregunta, la respuesta es del dueño aquí.
      const decision = await gate.check('pa-loop', {
        tool: 'computer',
        actor: 'loop',
        args: {
          action: cmd.kind,
          text: cmd.kind === 'type' ? cmd.text : undefined,
          label: cmd.kind === 'click' ? cmd.label : undefined,
        },
      });
      if (decision.verdict === 'deny') return false;
      return preguntar(cmd);
    },
    onEvent: (e) => {
      if (e.type === 'ejecutado') print(`▶ ${JSON.stringify(e.cmd)}`);
      else if (e.type === 'descartado-foco')
        print(`⏭ comando descartado por guarda de foco (${e.motivo})`);
      else if (e.type === 'descartado-caducado') print('⏭ comando caducado, descartado');
      else if (e.type === 'denegado-gate') print('⛔ denegado por la Gate');
      else if (e.type === 'done') print(`✅ ${e.summary || 'hecho'}`);
      else if (e.type === 'presupuesto-agotado') print('⏱ presupuesto de ticks agotado');
    },
  });

  const abort = new AbortController();
  const parar = () => abort.abort();
  process.once('SIGINT', parar);
  process.once('SIGTERM', parar);
  const deadline = Date.now() + opts.minutos * 60_000;

  let soniox: ReturnType<typeof createSonioxPartialStream> | null = null;
  let mic: FfmpegMicCapture | null = null;
  if (opts.orden) {
    engine.setSpeech(
      { finalText: opts.orden, provisionalText: '', ended: true, at: Date.now() },
      'daemon',
    );
  } else if (sonioxLoopHabilitado(env)) {
    soniox = createSonioxPartialStream({
      onPartial: (p) => {
        engine.setSpeech({ ...p, at: Date.now() }, 'soniox');
        if (p.provisionalText || p.finalText) {
          print(`🎙 ${p.finalText} ${p.provisionalText}`.trim());
        }
      },
      onError: (err) => print(`Soniox: ${err.message}`),
    });
    mic = new FfmpegMicCapture();
    await mic.start(
      (pcm) => {
        const buf = Buffer.alloc(pcm.length * 2);
        for (let i = 0; i < pcm.length; i++) {
          const v = Math.max(-1, Math.min(1, pcm[i] ?? 0));
          buf.writeInt16LE(Math.round(v * 32767), i * 2);
        }
        soniox?.sendAudio(buf);
      },
      (err) => print(`Micrófono: ${err.message}`),
    );
    print('🎙 Escuchando con Soniox (parciales en vivo). Ctrl+C para parar.');
  } else {
    print('Sin SONIOX_API_KEY no hay oído: usa --orden "texto" o mete la clave.');
    return 1;
  }

  print(`Loop armado ${opts.minutos} min. Ctrl+C para parar.`);
  try {
    while (!abort.signal.aborted && !engine.contadores.done && Date.now() < deadline) {
      try {
        const tCaptura = Date.now();
        const shot = await screen.screenshot();
        const foco = await screen.focoActual();
        engine.ofrecerFrame(
          { ...shot, at: Date.now() },
          { foco, capturaMs: Date.now() - tCaptura },
        );
      } catch (err) {
        log.warn('loop captura', { err: String(err) });
      }
      await engine.maybeTick(abort.signal).catch((err: unknown) => {
        log.warn('loop tick', { err: String(err) });
      });
      await new Promise((r) => setTimeout(r, 120));
    }
  } finally {
    process.removeListener('SIGINT', parar);
    process.removeListener('SIGTERM', parar);
    soniox?.close();
    await mic?.stop().catch(() => undefined);
  }
  print(`Loop parado. Ticks: ${engine.contadores.ticks}.`);
  // Dashboard de la sesión: latencias medidas aquí; evals/failover de este
  // proceso no se inventan (null / vacío lo dice el propio texto).
  print(
    dashboardTexto(
      construirDashboardMultimodal({ latencias, sesion: engine.contadores }),
    ),
  );
  return 0;
}

export async function loopCommand(args: string[], deps: LoopDeps = {}): Promise<number> {
  const print = deps.print ?? ((l: string) => console.log(l));
  const env = deps.env ?? process.env;
  if (!loopHabilitado(env)) {
    print('El loop está apagado. Enciéndelo con PA_LOOP=1 (y PA_COMPUTER_USE sin apagar).');
    return 1;
  }
  if ((deps.platform ?? process.platform) !== 'win32') {
    print('El loop continuo es solo para Windows de momento.');
    return 1;
  }
  let orden: string | undefined;
  let minutos = 5;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--orden') orden = args[++i];
    else if (args[i] === '--minutos') minutos = Number(args[++i]);
  }
  if (!Number.isFinite(minutos) || minutos <= 0 || minutos > 60) {
    print('Los minutos tienen que estar entre 1 y 60.');
    return 1;
  }
  try {
    return await (deps.run ?? ((o) => runLoopReal(o, env, print)))({ orden, minutos });
  } catch (err) {
    print(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
