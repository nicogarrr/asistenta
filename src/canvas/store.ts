// Estado Canvas por sesión: qué canvas hay en pantalla, con qué revisión y
// qué acciones puede disparar el usuario. Las revisiones viejas se descartan
// (un agente lento no pisa el panel nuevo) y cada pulsación se ejecuta una
// sola vez aunque el cliente reenvíe el evento.

import {
  type CanvasAction,
  type CanvasActionMessage,
  type CanvasPanel,
  validateActionPayload,
  validateCanvasMessage,
} from './protocol.js';

export interface CanvasState {
  sessionKey: string;
  canvasId: string;
  revision: number;
  panels: CanvasPanel[];
  dismissed: boolean;
}

export type CanvasApplyResult =
  { ok: true; state: CanvasState } | { ok: false; error: string; path?: string; stale?: boolean };

export interface CanvasActionEvent {
  sessionKey: string;
  canvasId: string;
  panelId: string;
  action: CanvasAction;
  eventId: string;
  payload: Record<string, string | number | boolean>;
}

export type CanvasActionResult =
  | { ok: true; event: CanvasActionEvent; duplicate?: boolean }
  | { ok: false; error: string; path?: string };

const MAX_SEEN_EVENTS = 512;

export class CanvasStore {
  private readonly bySession = new Map<string, CanvasState>();
  private readonly seenEvents = new Map<string, CanvasActionEvent>();

  get(sessionKey: string): CanvasState | undefined {
    const state = this.bySession.get(sessionKey);
    return state ? structuredClone(state) : undefined;
  }

  /** Aplica un mensaje del agente (present/patch/dismiss). Los mensajes de
   * acción del cliente van por `dispatchAction`. */
  apply(raw: unknown): CanvasApplyResult {
    const validated = validateCanvasMessage(raw);
    if (!validated.ok) return { ok: false, error: validated.error, path: validated.path };
    const message = validated.message;
    if (message.type === 'canvas.action') {
      return { ok: false, error: 'canvas.action se despacha con dispatchAction', path: 'type' };
    }
    const current = this.bySession.get(message.sessionKey);
    // Otro canvas en la misma sesión sustituye al anterior solo si su
    // revisión no es menor; el mismo canvas exige revisión estrictamente
    // mayor para que un reenvío viejo no revierta el estado.
    if (current && message.revision <= current.revision) {
      return {
        ok: false,
        error: `revisión obsoleta: ${message.revision} <= ${current.revision}`,
        path: 'revision',
        stale: true,
      };
    }
    let state: CanvasState;
    if (message.type === 'canvas.present') {
      state = {
        sessionKey: message.sessionKey,
        canvasId: message.canvasId,
        revision: message.revision,
        panels: message.panels,
        dismissed: false,
      };
    } else if (message.type === 'canvas.patch') {
      if (!current || current.canvasId !== message.canvasId || current.dismissed) {
        return {
          ok: false,
          error: 'patch sobre un canvas que no está en pantalla',
          path: 'canvasId',
        };
      }
      const panels = new Map(current.panels.map((p) => [p.id, p]));
      for (const id of message.removePanelIds ?? []) panels.delete(id);
      for (const panel of message.upsertPanels ?? []) panels.set(panel.id, panel);
      state = { ...current, revision: message.revision, panels: [...panels.values()] };
    } else {
      state = {
        sessionKey: message.sessionKey,
        canvasId: message.canvasId,
        revision: message.revision,
        panels: [],
        dismissed: true,
      };
    }
    this.bySession.set(message.sessionKey, state);
    return { ok: true, state: structuredClone(state) };
  }

  /** Valida y registra una pulsación del cliente. Solo se aceptan acciones
   * declaradas en el panel visible, con el payload declarado, y cada
   * `eventId` cuenta una vez (reenvío = mismo evento, `duplicate: true`). */
  dispatchAction(raw: unknown): CanvasActionResult {
    const validated = validateCanvasMessage(raw);
    if (!validated.ok) return { ok: false, error: validated.error, path: validated.path };
    const message = validated.message;
    if (message.type !== 'canvas.action') {
      return { ok: false, error: 'se esperaba canvas.action', path: 'type' };
    }
    const action = message as CanvasActionMessage;
    const dedupeKey = `${action.sessionKey}\n${action.eventId}`;
    const seen = this.seenEvents.get(dedupeKey);
    if (seen) return { ok: true, event: seen, duplicate: true };

    const state = this.bySession.get(action.sessionKey);
    if (!state || state.dismissed || state.canvasId !== action.canvasId) {
      return {
        ok: false,
        error: 'acción sobre un canvas que no está en pantalla',
        path: 'canvasId',
      };
    }
    const panel = state.panels.find((p) => p.id === action.panelId);
    if (!panel)
      return { ok: false, error: `panel desconocido: ${action.panelId}`, path: 'panelId' };
    const declared = (panel.actions ?? []).find((a) => a.id === action.actionId);
    if (!declared) {
      return {
        ok: false,
        error: `acción no declarada en el panel: ${action.actionId}`,
        path: 'actionId',
      };
    }
    const payload = validateActionPayload(declared, action.payload);
    if (!payload.ok) return { ok: false, error: payload.error, path: 'payload' };

    const event: CanvasActionEvent = {
      sessionKey: action.sessionKey,
      canvasId: action.canvasId,
      panelId: action.panelId,
      action: declared,
      eventId: action.eventId,
      payload: payload.payload,
    };
    this.seenEvents.set(dedupeKey, event);
    if (this.seenEvents.size > MAX_SEEN_EVENTS) {
      const oldest = this.seenEvents.keys().next().value;
      if (oldest !== undefined) this.seenEvents.delete(oldest);
    }
    return { ok: true, event };
  }

  /** Olvida el canvas de una sesión (al cerrarla). */
  clear(sessionKey: string): void {
    this.bySession.delete(sessionKey);
  }
}
