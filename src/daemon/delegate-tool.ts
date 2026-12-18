/**
 * Tool `delegate` (multi-agente) fuera de cli.ts (troceo fase 2).
 */

import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Config } from '../config.js';
import type { BackgroundJob } from '../core/background-delegate.js';
import { BudgetBrakeStore, budgetBrakeDecision, cheapModelFor } from '../core/budget-brake.js';
import type { SubagentStatus } from '../core/subagent.js';
import { createDelegateWiring } from '../core/subagent-wiring.js';
import { localDay, usageToday } from '../core/usage.js';
import { paths } from '../paths.js';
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

/** La misma política global del daemon y la excepción del dueño; se consulta al arrancar cada hijo. */
function delegatedBudgetBrake(config: Config) {
  const store = new BudgetBrakeStore(join(paths.state, 'budget-brake.json'));
  return () => {
    if (config.budgetMode !== 'frenar' || config.dailyBudgetEur <= 0) return null;
    const model = cheapModelFor(config, config.model);
    if (!model) return null;
    const decision = budgetBrakeDecision({
      mode: config.budgetMode,
      budgetEur: config.dailyBudgetEur,
      todayCostEur: usageToday().costEur,
      overrideDay: store.overrideDay(),
      today: localDay(),
    });
    return decision.active ? { model, reason: decision.reason } : null;
  };
}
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
    budgetBrake: delegatedBudgetBrake(config),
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

export interface LiveSubagentView {
  id: string;
  especialista: string;
  label: string;
  modelo?: string;
  estado: SubagentStatus;
  enFondo: boolean;
  iniciadoEn: number;
  duracionMs: number;
}

/** Vista limpia de los subagentes registrados en el pool para el panel web. */
export function listLiveSubagents(): LiveSubagentView[] {
  const pool = delegatePool();
  if (!pool) return [];
  const now = Date.now();
  return pool.list().map((info) => {
    const iniciadoEn = info.startedAt ?? info.queuedAt;
    const duracionMs = info.durationMs ?? Math.max(0, now - iniciadoEn);
    return {
      id: info.id,
      especialista: info.specialist ?? info.role ?? 'explorer',
      label: info.label,
      ...(info.model ? { modelo: info.model } : {}),
      estado: info.status,
      enFondo: info.background === true,
      iniciadoEn,
      duracionMs,
    };
  });
}

/** Corta un subagente vivo concreto desde el panel web. */
export function abortLiveSubagent(id: string): boolean {
  const pool = delegatePool();
  if (!pool) return false;
  return pool.close(id, undefined, 'Cortado desde el panel web.').ok;
}
