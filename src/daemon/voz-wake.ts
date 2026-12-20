/* Ciclo de vida del micrófono de activación; el turno y sus permisos siguen en cli.ts. */
import { join } from 'node:path';
import type { Config } from '../config.js';
import { log } from '../log.js';

export { createBargeVadScorer } from '../voice/barge-vad.js';

import { plainVoiceError } from '../voice/plain-error.js';
import { WakeWordListener, type WakeWordOptions, wakeVadEnabled } from '../voice/wake.js';
import { WAKE_AGAIN_ASK } from '../wake-texts.js';
import { failedReply } from './owner-notices.js';

interface WakeLifecycleDeps {
  desktop: boolean;
  wakeWord: string;
  modelDir: string;
  config: () => Config['voiceWake'];
  audio: NonNullable<WakeWordOptions['onAudio']>;
  score: NonNullable<WakeWordOptions['speechScore']>;
  handleWake: (heard: string) => Promise<void>;
  endSession: (reason: 'apagado' | 'fallo', detail?: string) => void;
  notifyStopped: (text: string) => Promise<void>;
  makeListener?: (opts: WakeWordOptions) => WakeWordListener;
}

export function createWakeLifecycle(deps: WakeLifecycleDeps) {
  const {
    desktop,
    wakeWord,
    modelDir,
    config,
    audio,
    score,
    handleWake,
    endSession,
    notifyStopped,
  } = deps;
  let wake: WakeWordListener | null = null;
  const currentWake = (): WakeWordListener | null => wake;

  /** Otro capturador necesita soltar el dispositivo, no solo suprimir audio. */
  const withMicrophone = async <T>(fn: () => Promise<T>): Promise<T> => {
    const listener = wake;
    const wasRunning = listener?.isRunning() ?? false;
    if (wasRunning) endSession('apagado');
    if (wasRunning) await listener?.stop().catch(() => {});
    try {
      return await fn();
    } finally {
      if (wasRunning) {
        await listener
          ?.start()
          .catch((err: unknown) => log.warn('wake listener did not restart', { err }));
      }
    }
  };

  const startWake = async (): Promise<void> => {
    if (!desktop) throw new Error('sin micrófono en modo servidor');
    let told = false;
    const wakeCfg = config();
    const listener = (deps.makeListener ?? ((opts) => new WakeWordListener(opts)))({
      word: wakeWord,
      engine: wakeCfg.engine,
      ...(wakeCfg.engine === 'oww'
        ? {
            oww: {
              modelDir: join(modelDir, 'oww'),
              wordModelFile: wakeCfg.owwModel,
              threshold: wakeCfg.owwThreshold,
            },
          }
        : {}),
      initialPrompt: wakeWord,
      ...(wakeVadEnabled() ? { speechScore: score } : {}),
      onAudio: audio,
      onWake: (heard) => {
        // La captura no espera a que termine el turno.
        void handleWake(heard).catch((err: unknown) => log.error('wake turn failed', { err }));
      },
      onError: (err) => {
        log.warn('wake listener error', { err });
        endSession('fallo', plainVoiceError(err));
        if (told) return;
        told = true;
        void notifyStopped(
          `${failedReply(`He dejado de escuchar "${wakeWord}"`, err).replace(/\.?$/, '.')} ${WAKE_AGAIN_ASK}`,
        ).catch(() => {});
      },
    });
    await listener.start();
    wake = listener;
    log.info('wake word listening', {
      word: wakeWord,
      engine: wakeCfg.engine,
      ...listener.stats(),
    });
  };

  const stopWake = async (): Promise<void> => {
    const listener = wake;
    if (!listener) return;
    wake = null;
    endSession('apagado');
    await listener.stop();
    log.info('wake word stopped', listener.stats());
  };
  return { currentWake, withMicrophone, startWake, stopWake };
}
