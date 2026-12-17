import { AsyncLocalStorage } from 'node:async_hooks';
import { isQaInbox } from '../channels/qa-origin.js';
import type { Inbound } from '../channels/types.js';
import { isOwnerDm } from '../vigilante.js';
import type { ChatsPrincipales } from './board.js';

type Hilo = {
  key: string;
  generation: number;
  active: boolean;
  gate: { taintOf(key: string): string | null };
};
type Origen = {
  panel?: boolean;
  out?: { signal?: AbortSignal };
  external?: string;
  autoRetry?: number;
};

// Una autorización de lectura dura una ejecución de agent.run, nunca todo el
// hilo. Un delegate que termine tarde no la hereda en el siguiente turno.
type Turno = { leer?: (key: string) => ChatsPrincipales | undefined };
const vista = new AsyncLocalStorage<Turno>();

export function parDeTareas(key: string): ChatsPrincipales | undefined {
  return vista.getStore()?.leer?.(key);
}

function autorizado(key: string, m: Inbound, owner: number, opts: Origen): boolean {
  if (
    m.authorised !== true ||
    m.channel !== 'telegram' ||
    m.chatId !== String(owner) ||
    m.isGroup ||
    m.threadId !== undefined ||
    m.forwardedFrom !== undefined ||
    isQaInbox(m) ||
    opts.external !== undefined ||
    opts.autoRetry !== undefined
  )
    return false;
  // El panel se autentica en HTTP, no inventando un userId para Telegram.
  // Los atajos, sin la señal de una petición interactiva, mantienen su ámbito.
  if (opts.panel === true)
    return (
      !!opts.out?.signal &&
      !opts.out.signal.aborted &&
      key === `telegram:dm:${owner}#main` &&
      m.messageId === `${key}#panel` &&
      m.account === 'dm' &&
      (m.userId === '' || m.userId === String(owner))
    );
  return (
    !opts.out &&
    key === `telegram:main:${owner}#main` &&
    m.account === 'main' &&
    m.isGroup === false &&
    isOwnerDm(m, owner)
  );
}

/** Solo los dos chats principales del mismo titular. No son alias para escribir. */
export async function conVistaPrincipal<T>(
  hilo: Hilo,
  m: Inbound,
  gateOwner: number | null,
  owner: number | null,
  opts: Origen,
  run: () => Promise<T>,
): Promise<T> {
  const { key, generation } = hilo;
  if (
    !owner ||
    !Number.isSafeInteger(owner) ||
    owner < 1 ||
    owner !== gateOwner ||
    !autorizado(key, m, owner, opts)
  ) {
    return vista.getStore() ? vista.run({}, run) : run();
  }
  const par: ChatsPrincipales = Object.freeze({ owner, cuenta: opts.panel ? 'dm' : 'main' });
  const turno: Turno = {
    leer: (scope) => {
      if (scope !== key) return undefined;
      if (
        hilo.key === key &&
        hilo.active &&
        hilo.generation === generation &&
        autorizado(key, m, owner, opts) &&
        hilo.gate.taintOf(key) === null
      )
        return par;
      turno.leer = undefined;
      return undefined;
    },
  };
  try {
    return await vista.run(turno, run);
  } finally {
    // También las continuaciones en segundo plano pierden la referencia al hilo.
    turno.leer = undefined;
  }
}
