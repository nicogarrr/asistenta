// La llamada a herramienta como dato, en hoja sin dependencias: la leen el
// gate (permissions.ts) y el texto de aprobación (approval-text.ts), que
// antes se importaban en círculo por este tipo (PR5, rotura de ciclos SCC).

/**
 * Where a call sits in a purchase flow.
 *
 * The distinction exists because buying something is a long chain of actions that
 * look exactly like the actions taken while merely browsing - open, type, click,
 * next, next - and a gate that asks about each of them stops the flow on step one.
 * That is not hypothetical: the Renfe flow died at "no pude continuar" with nothing
 * bought and no reason the model could act on. What separates a purchase from
 * browsing is one step at the very end, so the three moments are named here and the
 * policy is written once, on top of them:
 *
 * - `browse`  — find the thing and choose it. No money moves.
 * - `fill`    — put the buyer's details into the form. No money moves.
 * - `confirm` — the charge, and the legal terms that come with it. The human is here.
 *
 * Declared by the caller and never inferred from the arguments. The gate cannot tell
 * a "continue" click on a checkout page from the same click on a recipe site, and a
 * heuristic that tried would be wrong in exactly the direction that costs money.
 */
export type PurchaseStage = 'browse' | 'fill' | 'confirm';

export interface ToolCall {
  tool: string;
  args: Record<string, unknown>;
  /** Who asked: a Telegram user id, or 'local' for the console. */
  actor: string;
  /**
   * Where this call sits in a purchase flow, when the caller knows it.
   *
   * Ignored entirely unless the Gate was built with `allowUntilPayment`, so a caller
   * cannot talk a stricter gate into a laxer policy by labelling its calls.
   */
  stage?: PurchaseStage;
}
