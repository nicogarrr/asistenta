/**
 * Tool `delegate` (multi-agente) fuera de cli.ts (troceo fase 2).
 */

import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Config } from '../config.js';
import type { BackgroundJob } from '../core/background-delegate.js';
import { createDelegateWiring } from '../core/subagent-wiring.js';
import { createFetchTool } from '../tools/fetch.js';
import { fsTools } from '../tools/fs.js';
import { createWebTool } from '../tools/web.js';
import { protectedPaths, secretFilePaths, secretStatePaths } from './gate.js';

/**
 * Tool `delegate` (multi-agente). El hijo solo recibe herramientas de lectura del
 * padre, con Gate propia sin approver: ver core/subagent-wiring.ts. Un pool por
 * proceso para que los limites de concurrencia valgan para todos los hilos.
 */
let delegateWiring: ReturnType<typeof createDelegateWiring> | undefined;
/**
 * Con `threadTools`, los especialistas (correo, calendario…) eligen de las
 * herramientas de ESE hilo, con sus propias comprobaciones; el pool es el mismo.
 */
/** Herramientas de solo lectura del proceso para un hijo genérico (delegate las vuelve a filtrar). */
export function defaultDelegateParentTools(config: Config): AgentTool[] {
  return [...fsTools, createFetchTool(), createWebTool(config)] as AgentTool[];
}

export function delegateTool(
  config: Config,
  threadTools?: () => readonly AgentTool[],
  approve?: (question: string) => Promise<boolean>,
  background?: (job: BackgroundJob) => boolean,
  owner?: string,
): AgentTool {
  delegateWiring ??= createDelegateWiring({
    config,
    protectedPaths: protectedPaths(),
    secretPaths: secretStatePaths(),
    secretFiles: secretFilePaths(),
    parentTools: () => defaultDelegateParentTools(config),
  });
  return threadTools
    ? delegateWiring.forThread(threadTools, approve, background, owner)
    : delegateWiring.tool;
}

/** Pool del wiring de delegación (para reanudar trabajos de fondo al arrancar). */
export function delegatePool(): ReturnType<typeof createDelegateWiring>['pool'] | undefined {
  return delegateWiring?.pool;
}
