import { parseChatKey } from '../channels/types.js';
import { type GoalStore, splitGoalScope } from '../goals/store.js';
import { isOwnerPrivateScope } from '../owner-scope.js';

interface PanelTelegramBot {
  account: string;
  username: string | null;
}

/** The panel belongs to the configured owner, not every conversation in the DB. */
export function ownerGoals(
  store: Pick<GoalStore, 'list'>,
  ownerId: string | number | null | undefined,
  telegram?: PanelTelegramBot,
) {
  if (ownerId == null || !/^\d+$/.test(String(ownerId))) {
    throw new Error('Propietario del panel no configurado');
  }
  return store
    .list()
    .filter((goal) => isOwnerPrivateScope(splitGoalScope(goal.scope).chatKey, ownerId))
    .map((goal) => {
      const { chatKey, thread } = splitGoalScope(goal.scope);
      // /api/chat solo escribe en este ámbito exacto (cli.ts), no en cualquier #main.
      const panelChatAvailable = goal.scope === `telegram:dm:${ownerId}#main`;
      const telegramAnswer =
        goal.status === 'blocked' &&
        !panelChatAvailable &&
        telegram &&
        parseChatKey(chatKey).account === telegram.account
          ? {
              bot: /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(telegram.username ?? '')
                ? telegram.username
                : null,
            }
          : null;
      return {
        id: goal.id,
        scope: goal.scope,
        thread,
        title: goal.title,
        status: goal.status,
        plan: goal.plan.map((step) => ({ text: step.text, done: step.done })),
        blockedReason: goal.blockedReason,
        lastOutcome: goal.lastOutcome,
        updatedAt: goal.updatedAt,
        panelChatAvailable,
        ...(telegramAnswer ? { telegramAnswer } : {}),
      };
    });
}

/** No closure over CLI bindings that may still be in their temporal dead zone. */
export function createOwnerGoalsReader() {
  let ready: { store: Pick<GoalStore, 'list'>; ownerId: number | null } | null = null;
  return {
    initialize(store: Pick<GoalStore, 'list'>, ownerId: number | null) {
      ready = { store, ownerId };
    },
    read(telegram?: PanelTelegramBot) {
      if (!ready) return null;
      return ownerGoals(ready.store, ready.ownerId, telegram);
    },
  };
}
