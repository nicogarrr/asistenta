// Protocolo Canvas/A2UI declarativo, estilo OpenClaw.
//
// El agente nunca envía HTML, JS ni CSS: envía paneles hechos de componentes
// de una lista cerrada y el cliente los pinta con sus propios widgets. Todo
// mensaje que entra se valida entero antes de tocar el estado; si algo no
// encaja, se rechaza con el motivo y la ruta del campo, sin aplicar nada.

export const CANVAS_PROTOCOL_VERSION = 1;

export const CANVAS_LIMITS = {
  maxPanels: 24,
  maxComponentsPerPanel: 64,
  maxActionsPerPanel: 32,
  maxTextLength: 4_000,
  maxTitleLength: 160,
  maxListItems: 100,
  maxTableRows: 100,
  maxTableColumns: 12,
  maxPayloadBytes: 16_384,
} as const;

export type CanvasTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export type CanvasFieldType = 'string' | 'number' | 'boolean';

export interface CanvasActionField {
  name: string;
  type: CanvasFieldType;
  required?: boolean;
  maxLength?: number;
}

/** Acción que el usuario puede disparar desde un panel. La declara el agente
 * al presentar el panel; el cliente solo puede invocarla por id, con un
 * payload que encaje en `fields`. No hay acciones libres ni URLs. */
export interface CanvasAction {
  id: string;
  label: string;
  tone?: CanvasTone;
  fields?: CanvasActionField[];
}

export type CanvasComponent =
  | { kind: 'heading'; text: string; level?: 1 | 2 | 3 }
  | { kind: 'text'; text: string; tone?: CanvasTone }
  | { kind: 'badge'; text: string; tone?: CanvasTone }
  | { kind: 'metric'; label: string; value: string; detail?: string }
  | { kind: 'list'; items: string[]; ordered?: boolean }
  | { kind: 'table'; columns: string[]; rows: string[][] }
  | { kind: 'progress'; label: string; value: number }
  | { kind: 'divider' }
  | { kind: 'button'; actionId: string; label?: string };

export interface CanvasPanel {
  id: string;
  title: string;
  components: CanvasComponent[];
  actions?: CanvasAction[];
}

export interface CanvasPresentMessage {
  type: 'canvas.present';
  version: typeof CANVAS_PROTOCOL_VERSION;
  sessionKey: string;
  canvasId: string;
  /** Revisión monótona por canvas: una revisión vieja nunca pisa una nueva. */
  revision: number;
  panels: CanvasPanel[];
}

export interface CanvasPatchMessage {
  type: 'canvas.patch';
  version: typeof CANVAS_PROTOCOL_VERSION;
  sessionKey: string;
  canvasId: string;
  revision: number;
  upsertPanels?: CanvasPanel[];
  removePanelIds?: string[];
}

export interface CanvasDismissMessage {
  type: 'canvas.dismiss';
  version: typeof CANVAS_PROTOCOL_VERSION;
  sessionKey: string;
  canvasId: string;
  revision: number;
}

/** Lo que vuelve del cliente cuando el usuario pulsa algo. `actionId` es
 * único por pulsación: reenviar el mismo evento no lo ejecuta dos veces. */
export interface CanvasActionMessage {
  type: 'canvas.action';
  version: typeof CANVAS_PROTOCOL_VERSION;
  sessionKey: string;
  canvasId: string;
  panelId: string;
  actionId: string;
  eventId: string;
  payload?: Record<string, string | number | boolean>;
}

export type CanvasMessage =
  CanvasPresentMessage | CanvasPatchMessage | CanvasDismissMessage | CanvasActionMessage;

export type CanvasValidation =
  { ok: true; message: CanvasMessage } | { ok: false; error: string; path: string };

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const TONES: ReadonlySet<string> = new Set(['neutral', 'info', 'success', 'warning', 'danger']);
const FIELD_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'boolean']);
// Nada de HTML ni de esquemas ejecutables colados en un texto: el cliente
// pinta texto plano, pero rechazamos en origen para que ningún render futuro
// pueda interpretarlo por accidente.
const HTML_RE = /<\s*\/?\s*[a-zA-Z][^>]*>/;
const SCRIPT_SCHEME_RE = /^\s*(javascript|data|vbscript)\s*:/i;

function fail(error: string, path: string): CanvasValidation {
  return { ok: false, error, path };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkText(value: unknown, path: string, max: number): string | CanvasValidation {
  if (typeof value !== 'string' || value.length === 0) {
    return fail('texto vacío o no textual', path);
  }
  if (value.length > max) return fail(`texto de más de ${max} caracteres`, path);
  if (HTML_RE.test(value)) return fail('HTML no permitido en Canvas', path);
  if (SCRIPT_SCHEME_RE.test(value)) return fail('esquema ejecutable no permitido', path);
  return value;
}

function checkId(value: unknown, path: string): string | CanvasValidation {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    return fail('id inválido (letras, dígitos, . _ -, máx. 64)', path);
  }
  return value;
}

function isFail(value: unknown): value is CanvasValidation {
  return isRecord(value) && value.ok === false;
}

function checkTone(
  raw: Record<string, unknown>,
  path: string,
): CanvasTone | undefined | CanvasValidation {
  if (raw.tone !== undefined && !TONES.has(String(raw.tone))) {
    return fail('tone desconocido', `${path}.tone`);
  }
  return raw.tone as CanvasTone | undefined;
}

function validateTextItems(
  raw: unknown,
  path: string,
  maxItems: number,
  maxLength: number,
): string[] | CanvasValidation {
  if (!Array.isArray(raw) || raw.length > maxItems) {
    return fail(`lista de más de ${maxItems} elementos`, path);
  }
  const items: string[] = [];
  for (const [i, item] of raw.entries()) {
    const text = checkText(item, `${path}[${i}]`, maxLength);
    if (isFail(text)) return text;
    items.push(text);
  }
  return items;
}

function validateTable(
  raw: Record<string, unknown>,
  path: string,
): CanvasComponent | CanvasValidation {
  if (!Array.isArray(raw.rows) || raw.rows.length > CANVAS_LIMITS.maxTableRows) {
    return fail('tabla fuera de límites', path);
  }
  const columns = validateTextItems(
    raw.columns,
    `${path}.columns`,
    CANVAS_LIMITS.maxTableColumns,
    CANVAS_LIMITS.maxTitleLength,
  );
  if (isFail(columns)) return columns;
  if (columns.length === 0) return fail('tabla sin columnas', `${path}.columns`);
  const rows: string[][] = [];
  for (const [r, row] of raw.rows.entries()) {
    if (!Array.isArray(row) || row.length !== columns.length) {
      return fail('fila con distinto número de celdas que columnas', `${path}.rows[${r}]`);
    }
    const cells = validateTextItems(
      row,
      `${path}.rows[${r}]`,
      columns.length,
      CANVAS_LIMITS.maxTextLength,
    );
    if (isFail(cells)) return cells;
    rows.push(cells);
  }
  return { kind: 'table', columns, rows };
}

function validateMetric(
  raw: Record<string, unknown>,
  path: string,
): CanvasComponent | CanvasValidation {
  const label = checkText(raw.label, `${path}.label`, CANVAS_LIMITS.maxTitleLength);
  if (isFail(label)) return label;
  const value = checkText(raw.value, `${path}.value`, CANVAS_LIMITS.maxTitleLength);
  if (isFail(value)) return value;
  if (raw.detail === undefined) return { kind: 'metric', label, value };
  const detail = checkText(raw.detail, `${path}.detail`, CANVAS_LIMITS.maxTextLength);
  if (isFail(detail)) return detail;
  return { kind: 'metric', label, value, detail };
}

function validateButton(
  raw: Record<string, unknown>,
  path: string,
): CanvasComponent | CanvasValidation {
  const actionId = checkId(raw.actionId, `${path}.actionId`);
  if (isFail(actionId)) return actionId;
  if (raw.label === undefined) return { kind: 'button', actionId };
  const label = checkText(raw.label, `${path}.label`, CANVAS_LIMITS.maxTitleLength);
  if (isFail(label)) return label;
  return { kind: 'button', actionId, label };
}

function validateComponent(raw: unknown, path: string): CanvasComponent | CanvasValidation {
  if (!isRecord(raw) || typeof raw.kind !== 'string') {
    return fail('componente sin kind', path);
  }
  switch (raw.kind) {
    case 'heading': {
      const text = checkText(raw.text, `${path}.text`, CANVAS_LIMITS.maxTitleLength);
      if (isFail(text)) return text;
      const level = raw.level ?? 2;
      if (level !== 1 && level !== 2 && level !== 3) {
        return fail('level debe ser 1, 2 o 3', `${path}.level`);
      }
      return { kind: 'heading', text, level };
    }
    case 'text':
    case 'badge': {
      const text = checkText(raw.text, `${path}.text`, CANVAS_LIMITS.maxTextLength);
      if (isFail(text)) return text;
      const tone = checkTone(raw, path);
      if (isFail(tone)) return tone;
      return { kind: raw.kind, text, tone };
    }
    case 'metric':
      return validateMetric(raw, path);
    case 'list': {
      const items = validateTextItems(
        raw.items,
        `${path}.items`,
        CANVAS_LIMITS.maxListItems,
        CANVAS_LIMITS.maxTextLength,
      );
      if (isFail(items)) return items;
      return { kind: 'list', items, ordered: raw.ordered === true };
    }
    case 'table':
      return validateTable(raw, path);
    case 'progress': {
      const label = checkText(raw.label, `${path}.label`, CANVAS_LIMITS.maxTitleLength);
      if (isFail(label)) return label;
      if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) {
        return fail('progress.value debe ser un número', `${path}.value`);
      }
      return { kind: 'progress', label, value: Math.min(1, Math.max(0, raw.value)) };
    }
    case 'divider':
      return { kind: 'divider' };
    case 'button':
      return validateButton(raw, path);
    default:
      // Lista cerrada: 'html', 'iframe', 'script', 'image' con URL libre y
      // cualquier kind futuro sin validar caen aquí.
      return fail(`componente no permitido: ${raw.kind}`, `${path}.kind`);
  }
}

function validateActionFields(raw: unknown, path: string): CanvasActionField[] | CanvasValidation {
  if (!Array.isArray(raw) || raw.length > 16) {
    return fail('fields fuera de límites', path);
  }
  const fields: CanvasActionField[] = [];
  const seen = new Set<string>();
  for (const [i, field] of raw.entries()) {
    if (!isRecord(field)) return fail('field inválido', `${path}[${i}]`);
    const name = checkId(field.name, `${path}[${i}].name`);
    if (isFail(name)) return name;
    if (seen.has(name)) return fail(`field duplicado: ${name}`, `${path}[${i}].name`);
    seen.add(name);
    if (!FIELD_TYPES.has(String(field.type))) {
      return fail('tipo de field desconocido', `${path}[${i}].type`);
    }
    fields.push({
      name,
      type: field.type as CanvasFieldType,
      required: field.required === true,
      maxLength:
        typeof field.maxLength === 'number' && field.maxLength > 0
          ? Math.min(field.maxLength, CANVAS_LIMITS.maxTextLength)
          : undefined,
    });
  }
  return fields;
}

function validateAction(raw: unknown, path: string): CanvasAction | CanvasValidation {
  if (!isRecord(raw)) return fail('acción no textual', path);
  const id = checkId(raw.id, `${path}.id`);
  if (isFail(id)) return id;
  const label = checkText(raw.label, `${path}.label`, CANVAS_LIMITS.maxTitleLength);
  if (isFail(label)) return label;
  const tone = checkTone(raw, path);
  if (isFail(tone)) return tone;
  const action: CanvasAction = { id, label, tone };
  if (raw.fields !== undefined) {
    const fields = validateActionFields(raw.fields, `${path}.fields`);
    if (isFail(fields)) return fields;
    action.fields = fields;
  }
  return action;
}

function validatePanelActions(raw: unknown, path: string): CanvasAction[] | CanvasValidation {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > CANVAS_LIMITS.maxActionsPerPanel) {
    return fail('actions fuera de límites', path);
  }
  const actions: CanvasAction[] = [];
  const seen = new Set<string>();
  for (const [i, action] of raw.entries()) {
    const validated = validateAction(action, `${path}[${i}]`);
    if (isFail(validated)) return validated;
    if (seen.has(validated.id)) {
      return fail(`acción duplicada: ${validated.id}`, `${path}[${i}].id`);
    }
    seen.add(validated.id);
    actions.push(validated);
  }
  return actions;
}

export function validatePanel(raw: unknown, path: string): CanvasPanel | CanvasValidation {
  if (!isRecord(raw)) return fail('panel inválido', path);
  const id = checkId(raw.id, `${path}.id`);
  if (isFail(id)) return id;
  const title = checkText(raw.title, `${path}.title`, CANVAS_LIMITS.maxTitleLength);
  if (isFail(title)) return title;
  if (
    !Array.isArray(raw.components) ||
    raw.components.length > CANVAS_LIMITS.maxComponentsPerPanel
  ) {
    return fail('components fuera de límites', `${path}.components`);
  }
  const components: CanvasComponent[] = [];
  for (const [i, component] of raw.components.entries()) {
    const validated = validateComponent(component, `${path}.components[${i}]`);
    if (isFail(validated)) return validated;
    components.push(validated);
  }
  const actions = validatePanelActions(raw.actions, `${path}.actions`);
  if (isFail(actions)) return actions;
  // Un botón solo puede apuntar a una acción declarada en su propio panel:
  // nada de disparar acciones de otro panel o inventadas por el cliente.
  for (const [i, component] of components.entries()) {
    if (component.kind === 'button' && !actions.some((a) => a.id === component.actionId)) {
      return fail(
        `botón sin acción declarada: ${component.actionId}`,
        `${path}.components[${i}].actionId`,
      );
    }
  }
  return { id, title, components, actions };
}

function validatePanels(raw: unknown, path: string): CanvasPanel[] | CanvasValidation {
  if (!Array.isArray(raw) || raw.length > CANVAS_LIMITS.maxPanels) {
    return fail(`panels fuera de límites (máx. ${CANVAS_LIMITS.maxPanels})`, path);
  }
  const panels: CanvasPanel[] = [];
  const seen = new Set<string>();
  for (const [i, panel] of raw.entries()) {
    const validated = validatePanel(panel, `${path}[${i}]`);
    if (isFail(validated)) return validated;
    if (seen.has(validated.id)) return fail(`panel duplicado: ${validated.id}`, `${path}[${i}].id`);
    seen.add(validated.id);
    panels.push(validated);
  }
  return panels;
}

function validateHeader(
  raw: Record<string, unknown>,
): { sessionKey: string; canvasId: string } | CanvasValidation {
  if (raw.version !== CANVAS_PROTOCOL_VERSION) {
    return fail(`versión de protocolo no soportada: ${String(raw.version)}`, 'version');
  }
  if (typeof raw.sessionKey !== 'string' || raw.sessionKey.length === 0) {
    return fail('sessionKey vacío', 'sessionKey');
  }
  const canvasId = checkId(raw.canvasId, 'canvasId');
  if (isFail(canvasId)) return canvasId;
  return { sessionKey: raw.sessionKey, canvasId };
}

function validateRevision(raw: Record<string, unknown>): number | CanvasValidation {
  if (typeof raw.revision !== 'number' || !Number.isInteger(raw.revision) || raw.revision < 1) {
    return fail('revision debe ser un entero >= 1', 'revision');
  }
  return raw.revision;
}

type CanvasHeader = { sessionKey: string; canvasId: string };

function validatePresent(raw: Record<string, unknown>, header: CanvasHeader): CanvasValidation {
  const revision = validateRevision(raw);
  if (isFail(revision)) return revision;
  const panels = validatePanels(raw.panels, 'panels');
  if (isFail(panels)) return panels;
  return {
    ok: true,
    message: {
      type: 'canvas.present',
      version: CANVAS_PROTOCOL_VERSION,
      ...header,
      revision,
      panels,
    },
  };
}

function validatePatch(raw: Record<string, unknown>, header: CanvasHeader): CanvasValidation {
  const revision = validateRevision(raw);
  if (isFail(revision)) return revision;
  const message: CanvasPatchMessage = {
    type: 'canvas.patch',
    version: CANVAS_PROTOCOL_VERSION,
    ...header,
    revision,
  };
  if (raw.upsertPanels !== undefined) {
    const panels = validatePanels(raw.upsertPanels, 'upsertPanels');
    if (isFail(panels)) return panels;
    message.upsertPanels = panels;
  }
  if (raw.removePanelIds !== undefined) {
    if (!Array.isArray(raw.removePanelIds)) {
      return fail('removePanelIds debe ser una lista', 'removePanelIds');
    }
    const ids: string[] = [];
    for (const [i, id] of raw.removePanelIds.entries()) {
      const checked = checkId(id, `removePanelIds[${i}]`);
      if (isFail(checked)) return checked;
      ids.push(checked);
    }
    message.removePanelIds = ids;
  }
  if (!message.upsertPanels && !message.removePanelIds) {
    return fail('patch sin upsertPanels ni removePanelIds', 'type');
  }
  return { ok: true, message };
}

function validateDismiss(raw: Record<string, unknown>, header: CanvasHeader): CanvasValidation {
  const revision = validateRevision(raw);
  if (isFail(revision)) return revision;
  return {
    ok: true,
    message: { type: 'canvas.dismiss', version: CANVAS_PROTOCOL_VERSION, ...header, revision },
  };
}

function validateActionPayloadRaw(
  raw: unknown,
): Record<string, string | number | boolean> | CanvasValidation {
  if (!isRecord(raw)) return fail('payload debe ser un objeto', 'payload');
  const payload: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!ID_RE.test(key)) return fail(`clave de payload inválida: ${key}`, 'payload');
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      return fail('payload solo admite string/number/boolean', `payload.${key}`);
    }
    if (typeof value === 'string' && HTML_RE.test(value)) {
      return fail('HTML no permitido en Canvas', `payload.${key}`);
    }
    payload[key] = value;
  }
  if (JSON.stringify(payload).length > CANVAS_LIMITS.maxPayloadBytes) {
    return fail('payload demasiado grande', 'payload');
  }
  return payload;
}

function validateActionMessage(
  raw: Record<string, unknown>,
  header: CanvasHeader,
): CanvasValidation {
  const panelId = checkId(raw.panelId, 'panelId');
  if (isFail(panelId)) return panelId;
  const actionId = checkId(raw.actionId, 'actionId');
  if (isFail(actionId)) return actionId;
  const eventId = checkId(raw.eventId, 'eventId');
  if (isFail(eventId)) return eventId;
  const message: CanvasActionMessage = {
    type: 'canvas.action',
    version: CANVAS_PROTOCOL_VERSION,
    ...header,
    panelId,
    actionId,
    eventId,
  };
  if (raw.payload !== undefined) {
    const payload = validateActionPayloadRaw(raw.payload);
    if (isFail(payload)) return payload;
    message.payload = payload;
  }
  return { ok: true, message };
}

/** Valida un mensaje Canvas crudo (JSON del agente o del cliente). Devuelve
 * una copia normalizada: nunca se guarda el objeto original sin revisar. */
export function validateCanvasMessage(raw: unknown): CanvasValidation {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return fail('mensaje sin type', 'type');
  }
  const header = validateHeader(raw);
  if (isFail(header)) return header;
  switch (raw.type) {
    case 'canvas.present':
      return validatePresent(raw, header);
    case 'canvas.patch':
      return validatePatch(raw, header);
    case 'canvas.dismiss':
      return validateDismiss(raw, header);
    case 'canvas.action':
      return validateActionMessage(raw, header);
    default:
      return fail(`tipo de mensaje no permitido: ${raw.type}`, 'type');
  }
}

/** Comprueba el payload de una pulsación contra los fields que el panel
 * declaró para esa acción: ni campos de más, ni tipos cambiados. */
export function validateActionPayload(
  action: CanvasAction,
  payload: Record<string, string | number | boolean> | undefined,
): { ok: true; payload: Record<string, string | number | boolean> } | { ok: false; error: string } {
  const fields = action.fields ?? [];
  const given = payload ?? {};
  for (const key of Object.keys(given)) {
    if (!fields.some((f) => f.name === key)) {
      return { ok: false, error: `campo no declarado en la acción: ${key}` };
    }
  }
  for (const field of fields) {
    const value = given[field.name];
    if (value === undefined) {
      if (field.required) return { ok: false, error: `falta el campo requerido: ${field.name}` };
      continue;
    }
    if (typeof value !== field.type) {
      return { ok: false, error: `campo ${field.name} debe ser ${field.type}` };
    }
    if (
      field.type === 'string' &&
      field.maxLength !== undefined &&
      typeof value === 'string' &&
      value.length > field.maxLength
    ) {
      return { ok: false, error: `campo ${field.name} de más de ${field.maxLength} caracteres` };
    }
  }
  return { ok: true, payload: { ...given } };
}
