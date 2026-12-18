// Pantalla, voz y freno de presupuesto del daemon, extraídos de serveCommand (PR5).
import { join } from 'node:path';
import type { Config } from '../config.js';
import {
  type BudgetBrakeRun,
  BudgetBrakeStore,
  budgetBrakeDecision,
  cheapModelFor,
} from '../core/budget-brake.js';
import { usageToday } from '../core/usage.js';
import { localDay } from '../datecontext.js';
import { BaseExpertos } from '../expertos/base.js';
import { log } from '../log.js';
import { ocrImageBytes } from '../memory/images.js';
import type { semanticFromEnv } from '../memory/semantic.js';
import { paths } from '../paths.js';
import { ocrAvailable, ocrImage } from '../screen/ocr.js';
import { WindowsScreen } from '../screen/windows.js';
import { Mutex } from '../utils.js';
import { vaultGet } from '../vault.js';
import { createDefaultTts } from '../voice/piper.js';
import { precalentarWhisper } from '../voice/stt.js';
import { createTtsConVozLocal } from '../voice/voz-local.js';

export function crearSuperficieServe(deps: { config: Config }) {
  const { config } = deps;
  const screen = new WindowsScreen();
  // Voz local (sherpa-onnx) primero; mientras se descarga o si falla, la de siempre.
  const tts = createTtsConVozLocal(process.env, {
    respaldo: createDefaultTts(process.env, {
      onFallback: (err) => log.warn('tts fallback', { err }),
    }),
    onFallback: (err) => log.warn('voz local: fallback', { err }),
  });
  // Al arrancar (también tras autoactualizar) baja la voz si falta o cambió; no bloquea.
  void tts.precargar();
  /** Última vez que se precargó whisper y la voz (al arrancar o al abrir /voz). */
  let vozCalentadaEn = 0;
  /**
   * Whisper y la voz cargados ya (como mucho una vez cada 5 min), para que la primera
   * nota no espere a cargarlos. La voz nueva se descarga si falta; mientras, habla la de
   * siempre (createTtsConVozLocal).
   */
  const calentarVoz = (por: string): void => {
    // Whisper siempre (si ya está cargado no cuesta nada y aplaza soltarlo: con /voz
    // abierta el grande no se descarga de memoria; recargarlo tardaba hasta 2 min).
    void precalentarWhisper().then(
      (modelo) => log.debug('voz: whisper listo', { modelo, por }),
      (err: unknown) => log.warn('voz: no pude precargar whisper', { err: String(err), por }),
    );
    const ahora = Date.now();
    if (ahora - vozCalentadaEn < 5 * 60_000) return;
    vozCalentadaEn = ahora;
    // Con la voz local ya bajada, una frase de prueba deja el motor cargado (en frío,
    // la primera frase tardaba ~8 s con 4 núcleos).
    void tts.precargar().then((lista) =>
      lista
        ? tts.speak('Vale.').then(
            () => undefined,
            () => undefined,
          )
        : undefined,
    );
  };
  // Al arrancar (Nico, 7 nov: «tarda muchísimo en contestarme al hablar»), no en la
  // primera nota. Tras 20 s para no frenar el arranque; PA_VOZ_PRECALENTAR=0 lo apaga.
  if ((process.env.PA_VOZ_PRECALENTAR ?? '').trim() !== '0') {
    setTimeout(() => calentarVoz('arranque'), 20_000).unref?.();
  }

  /**
   * One mutex for everything that moves the machine. Reasoning runs outside it;
   * acting does not. A 90-second browser task therefore no longer blocks the user
   * from asking a second question that only needs a sentence.
   */
  const machine = new Mutex();
  /**
   * Freno de presupuesto diario (F2): override del dueño («seguir igual hoy»)
   * y trabajo de fondo aplazado, en `<estado>/budget-brake.json`. Solo el
   * daemon lo escribe; `pa run` y la REPL leen el mismo fichero.
   */
  const brakeStore = new BudgetBrakeStore(join(paths.state, 'budget-brake.json'));
  /** ¿Está el freno activo ahora? Se lee en cada consulta: el gasto de hoy crece. */
  const budgetBrakeActive = (): boolean =>
    budgetBrakeDecision({
      mode: config.budgetMode,
      budgetEur: config.dailyBudgetEur,
      todayCostEur: usageToday().costEur,
      overrideDay: brakeStore.overrideDay(),
      today: localDay(),
    }).active;
  /** Lo que el agente necesita para degradar un turno, o null si no toca. */
  const budgetBrakeRun = (): BudgetBrakeRun | null => {
    if (!budgetBrakeActive()) return null;
    const cheap = cheapModelFor(config, config.model);
    return cheap ? { model: cheap, reason: 'presupuesto diario superado' } : null;
  };
  return { screen, tts, calentarVoz, machine, brakeStore, budgetBrakeActive, budgetBrakeRun };
}

export async function crearExpertosServe(deps: {
  desktop: boolean;
  semanticRecall: ReturnType<typeof semanticFromEnv>;
}) {
  const { desktop, semanticRecall } = deps;
  const fullControl = (await vaultGet('agent:fullControl')) === 'true';
  const ocrAvailability = desktop ? await ocrAvailable().catch(() => false) : false;
  // Apuntes por tema («modo experto»): una carpeta por tema con sus PDF, Word, textos y
  // fotos; se busca en ellos antes de contestar y se cita archivo y página.
  const baseExpertos = new BaseExpertos({
    root: process.env.PA_EXPERTOS_DIR?.trim() || join(paths.state, 'expertos'),
    dbPath: join(paths.docs, 'expertos.sqlite'),
    embedder: semanticRecall,
    ocr: async (bytes, ext) => {
      const out = await ocrImageBytes(bytes, `image/${ext === 'jpg' ? 'jpeg' : ext}`, {
        ocrAvailable: async () => ocrAvailability,
        ocrImage,
      });
      return out.status === 'ok' ? out.text : null;
    },
  });
  // Voz solo si Nico la pide (o activa /voz on): por defecto, texto.
  const voiceDefault = (await vaultGet('agent:voice')) === 'on';
  return { fullControl, ocrAvailability, baseExpertos, voiceDefault };
}
