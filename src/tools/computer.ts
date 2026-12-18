import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Config } from '../config.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { desktopSignupBlock } from '../credentials/signup-guard.js';
import { log } from '../log.js';
import type { Decision, ToolCall } from '../permissions.js';
import { expand, type Region, scaleRegion } from '../screen/regions.js';
import {
  DEFAULT_MAP_LIMIT,
  describeElement,
  type ElementLookup,
  formatMap,
  type MarkBox,
  marksOf,
  shareMap,
  shareView,
  type UiaControlPatternAction,
  type UiaPatternResult,
  type UiElement,
  type UiMap,
} from '../screen/ui-map.js';
import {
  type BatchVerdict,
  captureRoi,
  compareFrames,
  FrameBaseline,
  type FrameDiff,
  notCompared,
  type Screenshot,
  verifyBatch,
} from '../screen/verify.js';
import {
  isWithinVirtualBounds,
  toVirtualCoordinates,
  type VirtualDesktopBounds,
} from '../screen/windows-geometry.js';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** There is no acknowledgement, but the control may already have acted. */
export class UiaOutcomeUnknown extends Error {}

/** Authenticated by the in-script guard: this fragment sent no input. */
export class VerifiedTypeTargetLost extends Error {
  readonly done: number;
  constructor(done: number) {
    super(
      `El campo ya no tiene el foco verificado. No se escribió este fragmento; ${done} caracteres anteriores enviados. Comprueba el estado antes de continuar.`,
    );
    this.done = done;
  }
}

/** `verified` in details: true/false only when a comparison really ran. */
function verifiedOf(check: FrameDiff | null): boolean | null {
  return check && !check.failed ? check.changed : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

/**
 * Desktop control: screenshot, click, move, drag, type, key, batch.
 *
 * Findings that shaped this file:
 *
 * - Screenshots dominate the token bill: ~1.5k tokens at 1280x800, ~2.85k at
 *   1920x1080. The default max edge is 1280 because a fare table still reads at
 *   that size and it roughly halves the cost versus full resolution.
 * - Every action is a model round trip, and a task of twenty clicks pays twenty
 *   of them even when the plan was decided in one breath. `batch` runs a list of
 *   actions inside ONE tool call so the round trips collapse to one; an optional
 *   `roi` on screenshot/click shrinks the image and the coordinate space to the
 *   part of the screen the task is actually about.
 * - `space-bunny-free` leaks tool calls into `content` roughly a quarter of the
 *   time, tagged `<|minimax|>...<|tool_call|>`. The harness only reads the
 *   tool_calls channel, so those steps would silently vanish. `normalizeAction()`
 *   below is the recovery path for when that happens.
 * - This model returns absolute pixels. Several open computer-use models
 *   (UI-TARS-1.5, Holo) return coordinates normalised to [0,1000] instead, so if
 *   you swap the provider, that is the line to change.
 */
export type Action =
  | { action: 'screenshot'; roi?: Region }
  | {
      action: 'click';
      x: number;
      y: number;
      button?: string;
      clicks?: number;
      roi?: Region;
      pattern?: UiaControlPatternAction['pattern'];
    }
  | { action: 'move'; x: number; y: number }
  | { action: 'drag'; x: number; y: number; toX: number; toY: number }
  | {
      action: 'type';
      text: string;
      secret?: boolean;
      pattern?: UiaControlPatternAction['pattern'];
    }
  | { action: 'key'; key: string }
  | { action: 'scroll'; x: number; y: number; amount?: number }
  | { action: 'batch'; actions: Array<Record<string, unknown>> };

/**
 * The permission check one action must pass before it runs: literally
 * `Gate.check` from permissions.ts with the session and actor bound by the
 * wiring, `(call) => gate.check(sessionId, { ...call, actor })`.
 *
 * A standalone action already passes through this gate in `beforeToolCall`
 * (core/agent.ts). A batch's sub-actions never reach that hook — they are
 * arguments inside one tool call — so the batch runs each one through this same
 * check instead of letting the approval of the outer `batch` cover them all.
 * When nothing is wired the batch fails closed: nothing runs, and the report says
 * so in one clear line rather than silently blocking on the first action.
 */
export type ActionGate = (call: ToolCall) => Decision | Promise<Decision>;

/**
 * Why a batch ran nothing when the tool was built without a gate. One constant so
 * the summary line and the per-item errors can never disagree about the reason.
 */
const NO_GATE_REASON = 'el lote no puede ejecutarse: falta el control de permisos';

/** Fate of one action inside a `batch`, in the order they were requested. */
export interface BatchItemResult {
  index: number;
  action: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  /** La acción empezó y quedó a medias (parada o toma de control): nunca «sin ejecutar». */
  partial?: true;
  outcome?: 'unknown';
}

/** /stop llegó a mitad de una acción compuesta, antes del siguiente despacho. */
class CancelledMidAction extends Error {}

/** A confirmed fallback click ran, but no further input could be sent safely. */
class UiaFallbackPartial extends Error {}

/** La persona cogió el ratón a mitad del lote, antes del siguiente despacho. */
class TakeoverStop extends Error {}

/**
 * Un type se paró por /stop entre trozos: `done` caracteres ya escritos de `total`.
 * El lote lo cuenta como «a medias», no como «sin ejecutar».
 */
export class TypePartialCancel extends Error {
  readonly done: number;
  readonly total: number;
  constructor(message: string, done: number, total: number) {
    super(message);
    this.done = done;
    this.total = total;
    this.name = 'TypePartialCancel';
  }
}

/**
 * Cortafuegos del despacho real: `before` corre justo antes de tocar ratón o
 * teclado (después de TODAS las lecturas del paso) y `after` registra el
 * despacho y dónde quedó el cursor (null si no lo movió).
 */
interface DispatchGuard {
  before(): Promise<void>;
  after(cursorEnd: { x: number; y: number } | null): void;
}

export interface ScreenShot {
  image: Buffer;
  mimeType: string;
  /** Size of the image handed to the model. All coordinates live in this space. */
  width: number;
  height: number;
  nativeWidth: number;
  nativeHeight: number;
  /** Optional virtual-desktop origin (can be negative on multi-monitor setups). */
  originX?: number;
  originY?: number;
}

export interface ScreenBackend {
  /** `marks`: cajas numeradas que dibujar sobre la imagen (Set-of-Mark). */
  screenshot(opts?: { marks?: readonly MarkBox[] }): Promise<ScreenShot>;
  click(x: number, y: number, opts?: { button?: string; clicks?: number }): Promise<void>;
  move(x: number, y: number): Promise<void>;
  drag(x: number, y: number, toX: number, toY: number): Promise<void>;
  /**
   * `signal` se mira ENTRE trozos de texto, nunca a mitad de un SendKeys: la
   * parada no deja teclas a medias y el error lleva el recuento parcial.
   */
  type(
    text: string,
    opts?: { signal?: AbortSignal; target?: { mapId: string; n: number } },
  ): Promise<void>;
  key(key: string): Promise<void>;
  /** Rueda del ratón en un punto real: positivo baja, negativo sube (muescas). */
  scroll?(x: number, y: number, notches: number): Promise<void>;
  /**
   * Dónde está el cursor físico ahora (píxeles físicos del escritorio virtual, el
   * mismo espacio que SetCursorPos). Lo usa la toma de control del lote; null si
   * no se puede leer. Opcional: sin él el lote no vigila la toma de control.
   */
  cursorPos?(): Promise<{ x: number; y: number } | null>;
  screenSize(): Promise<{ width: number; height: number; originX?: number; originY?: number }>;
  /** Mapa numerado de la ventana activa (solo Windows). */
  uiMap?(mapId: string, limit: number): Promise<UiMap>;
  /** Vuelve a mirar el elemento `n` del mapa justo antes de usarlo. */
  elementLookup?(mapId: string, n: number, op: 'point' | 'focus'): Promise<ElementLookup>;
  /** Revalida identidad en vivo para un fallback de Control Pattern. */
  strictElementLookup?(mapId: string, n: number, op: 'point' | 'focus'): Promise<ElementLookup>;
  /** Ejecuta un Control Pattern nativo de UIA sobre el elemento `n` del mapa (solo Windows). */
  controlPattern?(
    mapId: string,
    n: number,
    action: UiaControlPatternAction,
  ): Promise<UiaPatternResult>;
}

/**
 * Sin el mapa vivo en el PowerShell persistente (camino de reserva), los rectángulos
 * guardados solo se usan si el mapa es reciente: una ventana que se movió después
 * haría clicar donde ya no hay nada.
 */

/**
 * Cuánto puede desviarse el cursor de donde el lote lo dejó antes de contar como
 * toma de control (píxeles físicos). Un ratón quieto no se mueve; el margen cubre
 * el redondeo de SetCursorPos/GetCursorPos en escritorios con varios monitores.
 */
export const TAKEOVER_TOLERANCE_PX = 8;

/**
 * A coordinate as a number, or NaN when the value is not one. `Number()` alone
 * turns null, '', '  ', true and [5] into numbers, so an empty x/y (a leaked tool
 * call or a batch item with no coordinates) used to become a click at 0,0. NaN
 * is refused by `coords()` with a Spanish error before anything moves.
 */
function strictNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return Number.NaN;
}

/**
 * Recover an action from text the model emitted outside the tool_calls channel.
 * Returns null when nothing parses, so the caller can re-ask rather than act on a
 * guess.
 */
export function normalizeAction(text: string): Action | null {
  const tagged = /<\|tool_call\|>\s*([\s\S]*?)\s*<\/?tool_call>/.exec(text);
  const blob = tagged?.[1] ?? text;
  const start = blob.indexOf('{');
  const end = blob.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(blob.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;

  const wrapper = parsed as Record<string, unknown>;
  // The leaked form nests the payload one level down:
  //   {"name":"computer","arguments":{"action":"click","x":113,"y":175}}
  const o = (
    typeof wrapper.arguments === 'object' && wrapper.arguments !== null
      ? wrapper.arguments
      : wrapper
  ) as Record<string, unknown>;
  const name =
    typeof o.action === 'string' ? o.action : typeof o.type === 'string' ? o.type : undefined;
  switch (name) {
    case 'screenshot':
      return { action: 'screenshot' };
    case 'click':
      return {
        action: 'click',
        x: strictNumber(o.x),
        y: strictNumber(o.y),
        button: String(o.button ?? 'left'),
        clicks: Number(o.clicks ?? 1),
      };
    case 'move':
      return { action: 'move', x: strictNumber(o.x), y: strictNumber(o.y) };
    case 'drag':
      return {
        action: 'drag',
        x: strictNumber(o.x),
        y: strictNumber(o.y),
        toX: strictNumber(o.toX),
        toY: strictNumber(o.toY),
      };
    case 'type':
      return {
        action: 'type',
        text: String(o.text ?? ''),
        ...(o.secret === true ? { secret: true } : {}),
      };
    case 'key':
      return { action: 'key', key: String(o.key ?? '') };
    default:
      return null;
  }
}

const RegionParams = lazySchema(() =>
  Type.Object(
    {
      x: Type.Number(),
      y: Type.Number(),
      width: Type.Number(),
      height: Type.Number(),
    },
    {
      description: 'Region {x,y,width,height} in screenshot px; click x/y become roi-relative.',
    },
  ),
);

const ComputerParams = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('screenshot'),
      Type.Literal('click'),
      Type.Literal('move'),
      Type.Literal('drag'),
      Type.Literal('type'),
      Type.Literal('key'),
      Type.Literal('scroll'),
      Type.Literal('batch'),
    ]),
    x: Type.Optional(Type.Number({ description: 'Screenshot px (not raw screen).' })),
    y: Type.Optional(Type.Number({ description: 'Screenshot px (not raw screen).' })),
    toX: Type.Optional(Type.Number()),
    toY: Type.Optional(Type.Number()),
    text: Type.Optional(Type.String({ description: 'Text for type.' })),
    secret: Type.Optional(
      Type.Boolean({
        description:
          'type: credential/token (denied in chat; use vault instead, never ask user to paste).',
      }),
    ),
    key: Type.Optional(
      Type.String({
        description: 'Chord for key, e.g. "enter", "ctrl+s", "alt+F4", "shift+tab".',
      }),
    ),
    button: Type.Optional(Type.String()),
    clicks: Type.Optional(Type.Number()),
    amount: Type.Optional(
      Type.Number({
        description: 'scroll notches at x/y or element (+ down, - up; default 3, max 25).',
      }),
    ),
    mapOnly: Type.Optional(
      Type.Boolean({
        description:
          'screenshot or look: return Windows controls as text instead of an image. Use element IDs.',
      }),
    ),
    map: Type.Optional(
      Type.Boolean({
        description: 'screenshot: include numbered Windows UI map (also with look: true).',
      }),
    ),
    element: Type.Optional(
      Type.Number({
        description: 'click/type/scroll: element N from last map (do not pass x/y).',
      }),
    ),
    pattern: Type.Optional(
      Type.Union(
        [
          Type.Literal('invoke'),
          Type.Literal('toggle'),
          Type.Literal('select'),
          Type.Literal('setValue'),
        ],
        {
          description:
            'UIA pattern with element on Windows (invoke|toggle|select|setValue); falls back if unsupported.',
        },
      ),
    ),
    roi: Type.Optional(RegionParams()),
    send: Type.Optional(Type.Boolean({ description: 'screenshot: also send image to chat.' })),
    look: Type.Optional(
      Type.Boolean({
        description: 'Return post-action screenshot (sets coords for next click).',
      }),
    ),
    actions: Type.Optional(
      Type.Array(Type.Record(Type.String(), Type.Unknown()), {
        description: 'batch: ordered action objects.',
      }),
    ),
  }),
);

interface Screen {
  width: number;
  height: number;
  originX?: number;
  originY?: number;
}

/**
 * Clamp and reject out-of-bounds coordinates, then translate them into real screen
 * pixels. A model that hallucinates 99999,99999 would otherwise send the cursor
 * somewhere arbitrary; a clear error is recoverable, a stray click is not.
 *
 * Bounds are checked twice, on purpose: once in the space the model was working in
 * (so a wrong click is caught before it becomes a real event) and once in real
 * pixels (so rounding after scaling cannot push it off the edge). Multi-monitor
 * virtual desktops with negative `originX`/`originY` allow negative physical
 * coordinates inside `[originX, originX + width) × [originY, originY + height)`.
 */
function virtualBoundsOf(native: Screen): VirtualDesktopBounds {
  return {
    left: native.originX ?? 0,
    top: native.originY ?? 0,
    width: native.width,
    height: native.height,
  };
}

function coords(
  args: Record<string, unknown>,
  view: Screen,
  native: Screen,
): { x: number; y: number } {
  const x = strictNumber(args.x);
  const y = strictNumber(args.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('esta acción necesita x e y numéricas');
  }
  const vx = view.originX ?? 0;
  const vy = view.originY ?? 0;
  if (x < vx || y < vy || x >= vx + view.width || y >= vy + view.height) {
    throw new Error(
      `las coordenadas ${x},${y} quedan fuera de la imagen de ${view.width}x${view.height} que se te mostró`,
    );
  }
  const real = clampToLastPixel(toRealCoordinates(x - vx, y - vy, view, native), native);
  if (!isWithinVirtualBounds(real.x, real.y, virtualBoundsOf(native))) {
    throw new Error(
      `las coordenadas ${real.x},${real.y} quedan fuera de la pantalla de ${native.width}x${native.height}`,
    );
  }
  return real;
}

/**
 * A point already proven inside the image can still round up to `origin + native.width`
 * (x=1279.7 on a 1280-wide view of a 1920 screen → 1919.55 → 1920): it is on the
 * last pixel the model saw, so it lands on the last real pixel instead of being
 * refused as «fuera de la pantalla». Only the upper edge moves, and only by the
 * rounding; anything outside the image was refused before this runs.
 */
function clampToLastPixel<T extends { x: number; y: number }>(p: T, native: Screen): T {
  const ox = native.originX ?? 0;
  const oy = native.originY ?? 0;
  const maxX = ox + native.width;
  const maxY = oy + native.height;
  return {
    ...p,
    x: p.x >= maxX && native.width > 0 ? maxX - 1 : p.x,
    y: p.y >= maxY && native.height > 0 ? maxY - 1 : p.y,
  };
}

/**
 * Convert coordinates the model read off a screenshot into real desktop pixels.
 *
 * This exists because screenshots are downscaled to bound token cost, and a model
 * that clicks at (440,347) on a 1280x720 image must land at (660,520) on a 1920x1080
 * desktop. Handing the raw scaled number to SetCursorPos put the click in the wrong
 * place — which looked like the model being careless and cost entire retries.
 *
 * The two alternative designs were both worse:
 *
 * - Tell the model the scale factor and let it multiply: it gets it subtly wrong,
 *   and a wrong multiplier is indistinguishable from a wrong target.
 * - Keep full-resolution screenshots: correct, and ~2x the image tokens on every
 *   step of every task. Cost bought reliability at a 4k-token/step premium.
 *
 * So the model always speaks in "screenshot pixels" and the tool translates. When no
 * screenshot has been taken yet the factor is 1, which is the honest answer.
 * When `native` carries a virtual-desktop `originX`/`originY`, the result is shifted
 * into virtual desktop space (supporting negative coordinates on left/top monitors).
 */
export function toRealCoordinates(
  x: number,
  y: number,
  view: { width: number; height: number },
  native: { width: number; height: number; originX?: number; originY?: number },
): { x: number; y: number } {
  return toVirtualCoordinates(x, y, view, virtualBoundsOf(native));
}

/**
 * Read an optional `roi` argument. Throws on a present-but-malformed roi rather
 * than ignoring it: the model asked to restrict an action to a region, and
 * silently performing it on the whole screen is worse than a clear error.
 */
function parseRegionField(value: unknown, label: string): Region | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} debe ser un objeto con x, y, width y height`);
  }
  const r = value as Record<string, unknown>;
  const x = strictNumber(r.x);
  const y = strictNumber(r.y);
  const width = strictNumber(r.width);
  const height = strictNumber(r.height);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    throw new Error(`${label} necesita x, y, width y height numéricos y finitos`);
  }
  if (width < 0 || height < 0) {
    throw new Error(`${label} no puede tener width ni height negativos`);
  }
  return { x, y, width, height };
}

/**
 * `roi` only means something on screenshot and click. A move or drag carrying one
 * used to ignore it silently and read x/y as full-screenshot pixels, so after a
 * roi screenshot the pointer went somewhere else on the real desktop. Reject it
 * before anything moves (a null/absent roi is fine).
 */
function rejectRoi(args: Record<string, unknown>, action: 'move' | 'drag' | 'scroll'): void {
  if (args.roi === undefined || args.roi === null) return;
  throw new Error(
    `roi solo vale con screenshot y click; en ${action} usa x/y de la captura completa (sin roi). ` +
      'No he movido nada.',
  );
}

/**
 * `coords()` for ROI-relative input. Same double check, same recovery philosophy:
 * first against the box the coordinates are relative to (so a wrong click is
 * caught before it becomes a real event), then in real pixels (so rounding after
 * scaling cannot push it off the edge). The translation itself is `scaleRegion`,
 * the region-native form of `toRealCoordinates`.
 */
function coordsInRoi(
  args: Record<string, unknown>,
  roi: Region,
  view: Screen,
  native: Screen,
): { x: number; y: number; viewX: number; viewY: number } {
  const x = strictNumber(args.x);
  const y = strictNumber(args.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('esta acción necesita x e y numéricas');
  }
  if (x < 0 || y < 0 || x >= roi.width || y >= roi.height) {
    throw new Error(
      `las coordenadas ${x},${y} quedan fuera de la roi de ${roi.width}x${roi.height} a la que se refieren`,
    );
  }
  // Offsetting by the roi lands the point in the full screenshot space first —
  // the space `view` measures — and one scaleRegion then performs exactly the
  // screenshot-to-desktop translation `toRealCoordinates` performs for absolute
  // clicks.
  const viewX = roi.x + x;
  const viewY = roi.y + y;
  // The roi itself is never checked against the image, so a point inside the
  // roi can still lie outside the screenshot (a roi hanging off the edge, or a
  // negative roi.x). Same check, same words as `coords()`.
  if (viewX < 0 || viewY < 0 || viewX >= view.width || viewY >= view.height) {
    throw new Error(
      `las coordenadas ${viewX},${viewY} (roi + x/y) quedan fuera de la imagen de ${view.width}x${view.height} que se te mostró`,
    );
  }
  const ox = native.originX ?? 0;
  const oy = native.originY ?? 0;
  const scaled = clampToLastPixel(
    scaleRegion(
      { x: viewX, y: viewY, width: 0, height: 0 },
      { x: 0, y: 0, width: view.width, height: view.height },
      { x: ox, y: oy, width: native.width, height: native.height },
    ),
    native,
  );
  if (!isWithinVirtualBounds(scaled.x, scaled.y, virtualBoundsOf(native))) {
    throw new Error(
      `las coordenadas ${scaled.x},${scaled.y} quedan fuera de la pantalla de ${native.width}x${native.height}`,
    );
  }
  return { x: scaled.x, y: scaled.y, viewX, viewY };
}

function parsePattern(value: unknown): UiaControlPatternAction['pattern'] | null {
  if (value === undefined || value === null || value === '') return null;
  const pattern = String(value).trim();
  if (
    pattern === 'invoke' ||
    pattern === 'toggle' ||
    pattern === 'select' ||
    pattern === 'setValue'
  ) {
    return pattern;
  }
  throw new Error(`pattern desconocido "${String(value)}": usa invoke, toggle, select o setValue`);
}

function buildUiaPatternAction(
  pattern: UiaControlPatternAction['pattern'],
  text?: string,
): UiaControlPatternAction {
  if (pattern === 'setValue') {
    if (!text) throw new Error('el patrón setValue necesita text');
    return { pattern: 'setValue', value: text };
  }
  return { pattern };
}

/**
 * The mouse button for a click: left, right or middle, case-insensitive. An
 * unknown name is refused here, before any input event: the backend used to turn
 * it into a left-down with no matching left-up, leaving the button held.
 */
function parseButton(value: unknown): 'left' | 'right' | 'middle' {
  if (value === undefined || value === null || value === '') return 'left';
  const name = String(value).trim().toLowerCase();
  if (name === 'left' || name === 'right' || name === 'middle') return name;
  throw new Error(`botón del ratón desconocido "${String(value)}": usa left, right o middle`);
}

/** Click count: a whole number 1-5 (the backend's own range); anything else is refused. */
function parseClicks(value: unknown): number {
  if (value === undefined || value === null) return 1;
  // strictNumber: `true` or `[2]` (a batch item skips the schema) are not counts.
  const n = strictNumber(value);
  if (!Number.isInteger(n) || n < 1 || n > 5) {
    throw new Error(`clicks debe ser un número entero de 1 a 5; recibido ${String(value)}`);
  }
  return n;
}

/**
 * Text for type/key: a string as given, a finite number as its digits, anything
 * else (object, list, boolean, null) as empty so the caller refuses it with its
 * own Spanish error instead of typing «[object Object]».
 */
function textArg(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/** Actions that change the screen, and therefore deserve before/after verification. */
function isMutatingAction(name: string): boolean {
  return name === 'click' || name === 'drag' || name === 'type' || name === 'key';
}

/** Narrow `batch.actions` to a list of action records, or null when the shape is wrong. */
function asActionList(value: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(value)) return null;
  const out: Array<Record<string, unknown>> = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    out.push(item as Record<string, unknown>);
  }
  return out;
}

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string };

interface ActionOutcome {
  content: ContentBlock[];
  details: Record<string, unknown>;
  /**
   * Where a click was expected to land, in screenshot pixels. Feeds the batch's
   * verification pair (a 96x96 window around the point, matching the radius a
   * standalone click verifies with).
   */
  at: { x: number; y: number } | null;
  /**
   * Dónde ha quedado el cursor físico tras la acción, en píxeles físicos (el
   * espacio de `cursorPos`), o null/ausente si la acción no lo mueve (type, key,
   * patrón UIA). Alimenta la toma de control del lote.
   */
  cursorAt?: { x: number; y: number } | null;
}

/**
 * `config` carries screenshot scaling and quality policy so that policy lives in
 * one place. The backend is told about it here, which is also what makes the
 * coordinate translation above possible.
 *
 * `gate` is the permission check for `batch` sub-actions (see `ActionGate`).
 * Single actions do not re-check here: they already passed `Gate.check` in
 * `beforeToolCall`, and asking twice would prompt the human twice.
 */
export function createComputerTool(
  config: Config,
  backend: ScreenBackend,
  gate?: ActionGate,
  sendPhoto?: (bytes: Buffer, opts: { width: number; height: number }) => Promise<boolean>,
): AgentTool<ReturnType<typeof ComputerParams>> {
  const scaling = { maxEdge: config.screenshotMaxEdge, quality: config.screenshotQuality };
  const rescalable = backend as ScreenBackend & {
    setScaling?: (maxEdge: number, quality: number) => void;
  };
  rescalable.setScaling?.(config.screenshotMaxEdge, config.screenshotQuality);

  // Size of the full-frame capture the model's coordinates live in. Until one
  // exists, coordinates are assumed to be real pixels. ROI crops deliberately do
  // NOT change it: a crop keeps the capture's scale, so the model's roi-relative
  // coordinates share this space already (see `captureRoi`).
  let view: { width: number; height: number } | null = null;
  /**
   * The physical desktop size `view` was measured against. Coordinates the model
   * reads off a screenshot only map back to the screen that screenshot was taken
   * of: after a resolution, scaling or primary-monitor change (docking a laptop,
   * a TV taking over as display) the same image pixel lands somewhere else.
   */
  let viewNative: { width: number; height: number; originX?: number; originY?: number } | null =
    null;
  /** The post-action frame `verify` captured last, reused by `look` instead of a new capture. */
  let lastAfter: Screenshot | null = null;
  /** Remembers the last verified full-frame post-action capture as `before` for the next verify pass. */
  const baseline = new FrameBaseline();
  /** El último mapa de la ventana activa: los números que el modelo usa con `element`. */
  let lastMap: UiMap | null = null;
  let mapSeq = 0;

  const recordView = (shot: ScreenShot): void => {
    view = { width: shot.width, height: shot.height };
    viewNative = {
      width: shot.nativeWidth,
      height: shot.nativeHeight,
      ...(shot.originX !== undefined ? { originX: shot.originX } : {}),
      ...(shot.originY !== undefined ? { originY: shot.originY } : {}),
    };
    shareView({
      width: shot.width,
      height: shot.height,
      nativeWidth: shot.nativeWidth,
      nativeHeight: shot.nativeHeight,
    });
  };

  const viewPointFor = (p: { x: number; y: number }, native: Screen): { x: number; y: number } => {
    if (!view) return { x: p.x, y: p.y };
    const ox = native.originX ?? 0;
    const oy = native.originY ?? 0;
    return {
      x: Math.round(((p.x - ox) * view.width) / native.width),
      y: Math.round(((p.y - oy) * view.height) / native.height),
    };
  };

  const validateElementRef = (
    record: Record<string, unknown>,
  ): { n: number; mapId: string; el: UiElement } => {
    const n = strictNumber(record.element);
    if (!Number.isInteger(n) || n < 1) {
      throw new Error('element tiene que ser el número de un elemento del último mapa (1, 2, 3…)');
    }
    if (record.x !== undefined || record.y !== undefined || record.roi !== undefined) {
      throw new Error('usa element o x/y, no los dos a la vez');
    }
    if (!lastMap) throw new Error('no hay mapa: haz antes screenshot con map: true');
    const el = lastMap.elements[n - 1];
    if (!el) {
      throw new Error(
        `el último mapa tiene ${lastMap.elements.length} elementos; no existe el ${n}`,
      );
    }
    return { n, mapId: lastMap.id, el };
  };

  /** Only a confirmed unsupported pattern can fall back to physical input. */
  const tryControlPattern = async (
    ref: { n: number; mapId: string; el: UiElement },
    uiaAction: UiaControlPatternAction,
  ): Promise<Extract<UiaPatternResult, { state: 'ok' }> | null> => {
    if (!backend.controlPattern) return null;
    const uncertain = (cause?: unknown): Error =>
      new UiaOutcomeUnknown(
        `El patrón ${uiaAction.pattern} del elemento ${ref.n} puede haberse ejecutado. ` +
          'Haz otra captura con map: true y comprueba el resultado esperado antes de repetir. ' +
          'Si no puedes determinar si ocurrió, no lo repitas.',
        { cause },
      );
    let res: UiaPatternResult;
    try {
      res = await backend.controlPattern(ref.mapId, ref.n, uiaAction);
    } catch (err) {
      throw uncertain(err);
    }
    if (res.state === 'ok' && res.pattern === uiaAction.pattern) return res;
    if (res.state === 'gone') {
      const reason =
        res.reason === 'ambiguous'
          ? 'tiene varias coincidencias'
          : res.reason === 'unsigned'
            ? 'no tiene una identidad verificable'
            : 'ya no está en pantalla';
      throw new Error(
        `el elemento ${ref.n} (${describeElement(ref.el)}) ${reason}: haz otra captura con map: true`,
      );
    }
    if (res.state === 'nomap') {
      throw new Error(
        `el mapa del elemento ${ref.n} ya no está disponible: haz otra captura con map: true`,
      );
    }
    if (res.state === 'blocked') {
      const reason = res.reason === 'disabled' ? 'deshabilitado' : 'es de solo lectura';
      throw new Error(`el elemento ${ref.n} está bloqueado (${reason}): no se ejecutó el patrón`);
    }
    if (
      res.state === 'unsupported' &&
      res.pattern === uiaAction.pattern &&
      res.reason === 'pattern-not-supported'
    ) {
      log.debug('uia controlPattern fallback', { n: ref.n, pattern: uiaAction.pattern });
      return null;
    }
    throw uncertain();
  };

  /**
   * El elemento `n` del último mapa, donde está AHORA. Con el PowerShell persistente se
   * vuelve a preguntar a Windows (si la ventana se movió, vale el sitio nuevo; si el
   * elemento ya no está, se dice en vez de clicar a ciegas). Sin mapa vivo no hay
   * identidad verificable: no se cae NUNCA a coordenadas guardadas.
   */
  const resolveElement = async (
    record: Record<string, unknown>,
    op: 'point' | 'focus',
    requireLive = false,
  ): Promise<{ el: UiElement; x: number; y: number }> => {
    const { n, mapId, el } = validateElementRef(record);
    const focusUnknown = (cause?: unknown) =>
      new UiaOutcomeUnknown(
        `El foco del elemento ${n} puede haber cambiado, pero no se pudo confirmar. ` +
          'No se escribió texto. Haz otra captura con map: true y verifica el estado; no repitas a ciegas.',
        { cause },
      );
    let found: ElementLookup;
    try {
      found =
        requireLive && backend.strictElementLookup
          ? await backend.strictElementLookup(mapId, n, op)
          : ((await backend.elementLookup?.(mapId, n, op)) ?? { state: 'nomap' });
    } catch (err) {
      if (op === 'focus') throw focusUnknown(err);
      throw err;
    }
    if (found.state === 'unknown' && op === 'focus') throw focusUnknown();
    if (found.state === 'gone') {
      throw new Error(
        `el elemento ${n} (${describeElement(el)}) ya no está en pantalla: haz otra captura con map: true`,
      );
    }
    if (found.state === 'ok') return { el, x: found.x, y: found.y };
    if (requireLive) {
      throw new Error(
        `no se pudo verificar el elemento ${n} en el mapa vivo: haz otra captura con map: true`,
      );
    }
    if (op === 'focus') {
      throw new Error(
        `no puedo dar el foco al elemento ${n} (${describeElement(el)}) sin el mapa vivo: ` +
          `haz click con element: ${n} y después type sin element`,
      );
    }
    throw new Error(
      `no puedo verificar el elemento ${n} (${describeElement(el)}) sin el mapa vivo: ` +
        'haz otra captura con map: true',
    );
  };

  const readControls = async (signal?: AbortSignal): Promise<UiMap> => {
    lastMap = null;
    shareMap(null);
    if (!backend.uiMap)
      throw new Error('Este equipo no ofrece mapa de controles. No se ha tomado ninguna imagen.');
    signal?.throwIfAborted();
    const map = await backend.uiMap(`m${Date.now().toString(36)}-${++mapSeq}`, DEFAULT_MAP_LIMIT);
    signal?.throwIfAborted();
    lastMap = map;
    shareMap(map);
    return map;
  };

  const controlsAfter = async (signal?: AbortSignal): Promise<ContentBlock[]> => {
    try {
      const map = await readControls(signal);
      return [{ type: 'text', text: formatMap(map, undefined, false) }];
    } catch {
      return [
        {
          type: 'text',
          text: 'No se pudo leer el mapa posterior. No repitas lo ya ejecutado. Vuelve a mirar.',
        },
      ];
    }
  };

  /**
   * Captura + mapa de la ventana activa. El mapa se lee primero para poder dibujar sus
   * números sobre la captura (Set-of-Mark, `PA_COMPUTER_MARKS`); si el mapa falla, la
   * captura llega igual y se dice por qué. Las coordenadas del texto van en píxeles de
   * la captura, como las de cualquier clic.
   */
  const captureWithMap = async (
    drawMarks: boolean,
    signal?: AbortSignal,
  ): Promise<{ shot: ScreenShot; mapText: string; mapDetails: Record<string, unknown> }> => {
    signal?.throwIfAborted();
    if (!backend.uiMap) {
      return {
        shot: await backend.screenshot(),
        mapText: 'El mapa de ventanas solo existe en Windows; usa la captura.',
        mapDetails: {},
      };
    }
    let map: UiMap | null = null;
    let failure = '';
    try {
      mapSeq += 1;
      map = await backend.uiMap(`m${Date.now().toString(36)}-${mapSeq}`, DEFAULT_MAP_LIMIT);
    } catch (err) {
      failure = errorText(err);
    }
    signal?.throwIfAborted();
    if (!signal) {
      lastMap = map;
      shareMap(map);
    }
    const marks =
      map && drawMarks && config.computerMarks !== false && map.elements.length > 0
        ? marksOf(map)
        : [];
    const shot = marks.length ? await backend.screenshot({ marks }) : await backend.screenshot();
    signal?.throwIfAborted();
    if (signal) {
      lastMap = map;
      shareMap(map);
    }
    if (!map) {
      return {
        shot,
        // Sin mapa la captura sigue valiendo: se dice y se sigue con coordenadas.
        mapText: `No he podido leer el mapa de la ventana (${failure}); usa la captura.`,
        mapDetails: { mapError: failure },
      };
    }
    const shotOx = shot.originX ?? 0;
    const shotOy = shot.originY ?? 0;
    const toView = (x: number, y: number) => ({
      x: Math.round(((x - shotOx) * shot.width) / shot.nativeWidth),
      y: Math.round(((y - shotOy) * shot.height) / shot.nativeHeight),
    });
    return {
      shot,
      mapText:
        formatMap(map, toView) +
        (marks.length ? '\nCada número está dibujado sobre su elemento en la captura.' : ''),
      mapDetails: {
        mapElements: map.elements.length,
        mapTotal: map.total,
        mapPartial: map.partial,
        marks: marks.length > 0,
      },
    };
  };

  /**
   * `look: true`: the screen after the action, as the same image a `screenshot`
   * action returns, so the model checks the result and picks its next target in
   * the SAME tool call instead of paying another round trip for a screenshot. The
   * verification frame is reused when there is one (it is captured at exactly the
   * model's size); otherwise one capture after the settle delay. It also becomes
   * the coordinate space for the next click, like any screenshot.
   */
  const lookAfter = async (withMap = false, signal?: AbortSignal): Promise<ContentBlock[]> => {
    const stopped: ContentBlock[] = [
      { type: 'text', text: 'Lectura posterior cancelada. No repitas lo ya ejecutado.' },
    ];
    if (signal?.aborted) return stopped;
    let shot: ScreenShot | null = lastAfter;
    let mapText = '';
    if (withMap) {
      // `look` + `map`: la pantalla de después CON su mapa nuevo, para seguir por número
      // (un menú que se acaba de abrir) sin otra vuelta al modelo solo para mirar.
      if (!shot) await sleep(config.verifySettleMs);
      if (signal?.aborted) return stopped;
      try {
        const mapped = await captureWithMap(true, signal);
        shot = mapped.shot;
        mapText = mapped.mapText;
        baseline.clear();
      } catch (err) {
        if (signal?.aborted) return stopped;
        return [
          { type: 'text', text: `No he podido capturar la pantalla después (${errorText(err)}).` },
        ];
      }
    } else if (!shot) {
      await sleep(config.verifySettleMs);
      if (signal?.aborted) return stopped;
      try {
        shot = await backend.screenshot();
      } catch (err) {
        if (signal?.aborted) return stopped;
        return [
          { type: 'text', text: `No he podido capturar la pantalla después (${errorText(err)}).` },
        ];
      }
    }
    if (signal?.aborted) {
      baseline.clear();
      lastMap = null;
      shareMap(null);
      return stopped;
    }
    recordView(shot);
    return [
      {
        type: 'text',
        text: `Captura tras la acción: ${shot.width}x${shot.height}. Origen arriba a la izquierda.`,
      },
      { type: 'image', mimeType: shot.mimeType, data: shot.image.toString('base64') },
      ...(mapText ? [{ type: 'text' as const, text: mapText }] : []),
    ];
  };

  /** Refuse to map coordinates from a screenshot of a desktop that no longer exists. */
  const assertSameDesktop = (native: {
    width: number;
    height: number;
    originX?: number;
    originY?: number;
  }): void => {
    if (!view || !viewNative) return;
    if (
      viewNative.width === native.width &&
      viewNative.height === native.height &&
      (viewNative.originX ?? 0) === (native.originX ?? 0) &&
      (viewNative.originY ?? 0) === (native.originY ?? 0)
    ) {
      return;
    }
    throw new Error(
      `la pantalla ha cambiado de ${viewNative.width}x${viewNative.height} a ` +
        `${native.width}x${native.height} desde tu última captura (resolución, escala o ` +
        'monitor): haz una captura nueva antes de usar coordenadas.',
    );
  };

  /**
   * Verify that an action changed something, by diffing the screen before and after.
   *
   * This is the highest-value thing in the file for a model with mediocre grounding.
   * The dominant failure in GUI work is not a bad decision, it is a click that did
   * nothing followed by the same click again, because the agent had no way to tell
   * the two apart. This returns a fact rather than an opinion and costs no tokens.
   *
   * The price is two extra screenshots per action, which on Windows is a PowerShell
   * round trip each and roughly doubles the latency of a click. That is a deliberate
   * trade against the retry loop it removes; `PA_VERIFY_ACTIONS=0` turns it off for
   * setups where the latency hurts more than the repeats did.
   */
  const verify = async (
    action: () => Promise<void>,
    at?: { x: number; y: number },
    nativeSize?: Screen,
    signal?: AbortSignal,
  ): Promise<FrameDiff | null> => {
    if (!config.verifyActions) {
      // The diff is what is optional, not the action: `PA_VERIFY_ACTIONS=0` buys
      // back the two captures per action, it must not disable clicking.
      baseline.clear();
      await action();
      return null;
    }
    let before: Buffer | null = null;
    if (baseline.has) {
      const size = nativeSize ?? (await backend.screenSize().catch(() => null));
      if (size) {
        const reused = baseline.reuse({
          nativeWidth: size.width,
          nativeHeight: size.height,
          ...(size.originX !== undefined ? { originX: size.originX } : {}),
          ...(size.originY !== undefined ? { originY: size.originY } : {}),
        });
        if (reused) before = reused.image;
      }
    }
    if (!before) {
      try {
        // Captured at the downscaled size on purpose: this frame is never shown to the
        // model, and comparing two frames of the same small geometry keeps the
        // thresholds in one coordinate space. Diffing the model's downscaled image would
        // inject resampler noise into every comparison, which is exactly the noise a
        // perceptual diff exists to reject.
        before = (await backend.screenshot()).image;
      } catch (err) {
        // The capture is what failed, not the action: run it anyway. Returning here
        // without acting reported "Clicked"/"Pressed" for an action that never
        // happened, and the model carried on as if it had.
        baseline.clear();
        log.warn('verification baseline capture failed', { err });
        await action();
        return notCompared(`la captura previa ha fallado (${errorText(err)})`);
      }
    }
    baseline.clear();
    await action();
    // Adaptive settle: poll every ~60ms up to the configured budget and stop at
    // the first real change. Animations land in 150-250ms, but an instant repaint
    // used to wait the whole budget; now it costs one short poll. The budget stays
    // `PA_VERIFY_SETTLE_MS` as the ceiling, so a slow repaint is still seen.
    const budgetMs = Math.max(0, config.verifySettleMs);
    const pollMs = 60;
    const startedAt = Date.now();
    let diff: FrameDiff | null = null;
    let shot: Screenshot | null = null;
    for (;;) {
      const remaining = budgetMs - (Date.now() - startedAt);
      if (remaining > 0) await sleep(Math.min(pollMs, remaining));
      if (signal?.aborted) {
        baseline.clear();
        return notCompared('parada solicitada después de la acción');
      }
      try {
        shot = await backend.screenshot();
      } catch (err) {
        baseline.clear();
        log.warn('verification post-action capture failed', { err });
        return notCompared(`la captura posterior ha fallado (${errorText(err)})`);
      }
      if (signal?.aborted) {
        baseline.clear();
        lastAfter = null;
        return notCompared('parada solicitada después de la acción');
      }
      diff = await compareFrames(before, shot.image, at ? { at, radius: 48 } : {});
      if (signal?.aborted) {
        baseline.clear();
        lastAfter = null;
        return notCompared('parada solicitada después de la acción');
      }
      lastAfter = shot;
      baseline.remember(shot);
      // A change (or an unanswerable comparison) is the answer. Only an inert
      // frame keeps polling, and never past the configured ceiling.
      if (diff.changed || diff.failed) break;
      if (Date.now() - startedAt >= budgetMs) break;
    }
    return diff;
  };

  /**
   * Run exactly one action. This is the single code path for both a standalone
   * call and a batch item: the batch reuses it so no check (`coords`, text
   * required, key required, …) can be skipped by going through `batch`.
   *
   * `verifyResult: false` defers post-action verification to the batch's single
   * final pass — that is the whole point of batching, since a verify per action
   * is two extra captures and a settle per action.
   */
  const runAction = async (
    record: Record<string, unknown>,
    opts: {
      verifyResult: boolean;
      signal?: AbortSignal;
      dispatchGuard?: DispatchGuard;
    },
  ): Promise<ActionOutcome> => {
    /**
     * Último paso antes de tocar ratón o teclado: cede a /stop y a la toma de
     * control DESPUÉS de todas las lecturas del paso (tamaño de pantalla,
     * resolución del elemento, captura previa de verificación). Ninguna
     * comprobación hecha antes de esas lecturas sustituye a esta.
     */
    const dispatch = async <T>(
      fn: () => Promise<T>,
      cursorEnd: { x: number; y: number } | null = null,
      dispatched: (out: T) => boolean = () => true,
    ): Promise<T> => {
      await opts.dispatchGuard?.before();
      const out = await fn();
      if (dispatched(out)) opts.dispatchGuard?.after(cursorEnd);
      return out;
    };
    // A confirmed unsupported result proves the native pattern was not sent.
    // Still guard its attempt, but don't count it as a completed effect on /stop.
    const attemptPattern = (
      ref: Parameters<typeof tryControlPattern>[0],
      action: UiaControlPatternAction,
    ) =>
      dispatch(
        () => tryControlPattern(ref, action),
        null,
        (result) => result !== null,
      );
    const focusElement = async (): Promise<void> => {
      // Windows first reads without changing focus. If /stop or takeover happens
      // during that read, dispatch checks again before calling the focus script.
      // The focus script still resolves the signed target immediately before SetFocus.
      if (backend.strictElementLookup) {
        try {
          await resolveElement(record, 'point', true);
        } catch (err) {
          // A cancellation during a failed read takes priority over its error.
          await opts.dispatchGuard?.before();
          throw err;
        }
      }
      await dispatch(() => resolveElement(record, 'focus', true));
    };
    /**
     * Run one input action, wrapped in verification only when this action owns
     * the verdict. The action ALWAYS runs: a batch item defers the diff to the
     * batch's final pass, it does not defer the click itself.
     */
    const act = async (
      action: () => Promise<void>,
      at?: { x: number; y: number },
      nativeSize?: Screen,
    ): Promise<FrameDiff | null> => {
      if (!opts.verifyResult) {
        await action();
        return null;
      }
      return verify(action, at, nativeSize, opts.signal);
    };

    switch (record.action) {
      case 'screenshot': {
        baseline.clear();
        const roi = parseRegionField(record.roi, 'roi');
        if (record.mapOnly === true) {
          if (roi || record.send === true) throw new Error('mapOnly no admite roi ni send.');
          const map = await readControls(opts.signal);
          return {
            content: [{ type: 'text', text: formatMap(map, undefined, false) }],
            details: {
              mapOnly: true,
              mapElements: map.elements.length,
              mapTotal: map.total,
              mapPartial: map.partial,
            },
            at: null,
          };
        }
        const wantsMap = record.map === true;
        if (roi && wantsMap) {
          throw new Error('map solo vale con la captura completa, sin roi');
        }
        if (roi) {
          const capture: { source?: ScreenShot } = {};
          const cropped = await captureRoi(
            {
              screenshot: async () => {
                const source = await backend.screenshot();
                capture.source = source;
                return source;
              },
            },
            roi,
          );
          if (cropped.image.length === 0) {
            // The capture itself failed: an empty image would reach the model (which
            // refuses an empty image and fails the turn) and the chat. Say why instead.
            throw new Error(cropped.detail ?? 'no pude capturar la pantalla para la roi');
          }
          // A crop's rounded dimensions can't recover both scales. Adopt the
          // source frame only when initializing a view; otherwise preserve the
          // old frame's geometry until an explicit full capture refreshes it.
          if (!view && capture.source) recordView(capture.source);
          // The picture has to reach the chat, not just this context: the user asked
          // for it, and an image they cannot see is an image nobody sent.
          const sent =
            record.send === true
              ? await sendPhoto?.(cropped.image, { width: cropped.width, height: cropped.height })
              : undefined;
          log.debug('screenshot roi', {
            ...cropped,
            image: undefined,
            roi,
            croppedOk: !cropped.detail,
          });
          return {
            content: [
              {
                type: 'text',
                text:
                  `Captura ${cropped.width}x${cropped.height} de la roi (${roi.x},${roi.y} ` +
                  `${roi.width}x${roi.height}). Origen arriba a la izquierda de la roi.` +
                  (cropped.detail ? ` ${cropped.detail}.` : '') +
                  (sent === undefined
                    ? ''
                    : sent
                      ? ' Enviada al chat.'
                      : ' No he podido enviarla al chat.'),
              },
              {
                type: 'image',
                mimeType: cropped.mimeType,
                data: cropped.image.toString('base64'),
              },
            ],
            details: {
              width: cropped.width,
              height: cropped.height,
              nativeWidth: cropped.nativeWidth,
              nativeHeight: cropped.nativeHeight,
              roi,
              cropped: !cropped.detail,
              sent,
              ...scaling,
            },
            at: null,
          };
        }
        // Con map, el mapa va antes que la captura: así la imagen puede llevar dibujados
        // los números (y es la foto más reciente). Una captura que va al chat sale limpia.
        const mapped = wantsMap
          ? await captureWithMap(record.send !== true)
          : { shot: await backend.screenshot(), mapText: '', mapDetails: {} };
        const { shot, mapText, mapDetails } = mapped;
        recordView(shot);
        const downscaled = shot.width !== shot.nativeWidth || shot.height !== shot.nativeHeight;
        log.debug('screenshot', { bytes: shot.image.length, ...shot, image: undefined });
        const sent =
          record.send === true
            ? await sendPhoto?.(shot.image, { width: shot.width, height: shot.height })
            : undefined;
        return {
          content: [
            {
              type: 'text',
              text:
                `Captura ${shot.width}x${shot.height}. Origen arriba a la izquierda.` +
                (downscaled
                  ? ` El escritorio real es ${shot.nativeWidth}x${shot.nativeHeight}.`
                  : '') +
                (sent === undefined
                  ? ''
                  : sent
                    ? ' Enviada al chat.'
                    : ' No he podido enviarla al chat.'),
            },
            { type: 'image', mimeType: shot.mimeType, data: shot.image.toString('base64') },
            ...(mapText ? [{ type: 'text' as const, text: mapText }] : []),
          ],
          details: {
            width: shot.width,
            height: shot.height,
            nativeWidth: shot.nativeWidth,
            nativeHeight: shot.nativeHeight,
            ...(shot.originX !== undefined ? { originX: shot.originX } : {}),
            ...(shot.originY !== undefined ? { originY: shot.originY } : {}),
            sent,
            ...scaling,
            ...mapDetails,
          },
          at: null,
        };
      }

      case 'click': {
        const native = await backend.screenSize();
        assertSameDesktop(native);
        const roi = parseRegionField(record.roi, 'roi');
        const button = parseButton(record.button);
        const clicks = parseClicks(record.clicks);
        const pattern = parsePattern(record.pattern);
        if (pattern && record.element === undefined) {
          throw new Error('pattern necesita element del último mapa');
        }
        if (record.element !== undefined) {
          if (pattern) {
            const ref = validateElementRef(record);
            const uiaText = textArg(record.text);
            const uiaAction = buildUiaPatternAction(pattern, uiaText);
            const at = viewPointFor({ x: ref.el.x, y: ref.el.y }, native);
            let usedPattern: Extract<UiaPatternResult, { state: 'ok' }> | null = null;
            let fallbackTarget: { el: UiElement; x: number; y: number } | null = null;
            const check = await act(
              async () => {
                // El patrón UIA ES un despacho (invoke/toggle/setValue), aunque no mueva el cursor.
                const patOk = await attemptPattern(ref, uiaAction);
                if (patOk) {
                  usedPattern = patOk;
                  return;
                }
                const target = await resolveElement(record, 'point', true);
                if (!isWithinVirtualBounds(target.x, target.y, virtualBoundsOf(native))) {
                  throw new Error(
                    `el elemento ${record.element} (${describeElement(target.el)}) está fuera de la pantalla principal`,
                  );
                }
                fallbackTarget = target;
                await dispatch(() => backend.click(target.x, target.y, { button, clicks }), {
                  x: target.x,
                  y: target.y,
                });
                if (pattern === 'setValue' && uiaText) {
                  try {
                    await focusElement();
                  } catch (err) {
                    if (err instanceof CancelledMidAction || err instanceof TakeoverStop) throw err;
                    if (err instanceof UiaOutcomeUnknown) {
                      throw new UiaOutcomeUnknown(
                        `El clic alternativo sí se ejecutó. ${err.message}`,
                        { cause: err },
                      );
                    }
                    throw new UiaFallbackPartial(
                      `El clic alternativo sí se ejecutó. No se escribió texto: ${errorText(err)}`,
                      { cause: err },
                    );
                  }
                  await dispatch(async () => {
                    try {
                      await backend.type(uiaText, {
                        signal: opts.signal,
                        target: { mapId: ref.mapId, n: ref.n },
                      });
                    } catch (err) {
                      if (!(err instanceof VerifiedTypeTargetLost)) throw err;
                      throw new UiaFallbackPartial(
                        `El clic alternativo sí se ejecutó. ${err.message}`,
                        { cause: err },
                      );
                    }
                  });
                }
              },
              at,
              native,
            );
            const okPat = usedPattern as Extract<UiaPatternResult, { state: 'ok' }> | null;
            if (okPat) {
              log.info('click controlPattern', {
                n: ref.el.n,
                pattern: okPat.pattern,
                changed: check?.changed ?? null,
              });
              return {
                content: [
                  {
                    type: 'text',
                    text: `Patrón ${okPat.pattern}${okPat.detail ? ` (${okPat.detail})` : ''} en el elemento ${ref.el.n} (${describeElement(ref.el)})${
                      check ? `\n${check.verdict}` : ''
                    }`,
                  },
                ],
                details: {
                  element: ref.el.n,
                  pattern: okPat.pattern,
                  ...(okPat.detail ? { detail: okPat.detail } : {}),
                  uia: true,
                  fallback: false,
                  verified: verifiedOf(check),
                  localRatio: check?.localRatio ?? null,
                },
                at,
              };
            }
            const fb = fallbackTarget as { el: UiElement; x: number; y: number } | null;
            if (!fb) throw new Error('el patrón UIA no devolvió resultado ni destino');
            log.info('click element fallback', {
              n: fb.el.n,
              x: fb.x,
              y: fb.y,
              pattern,
              changed: check?.changed ?? null,
            });
            return {
              content: [
                {
                  type: 'text',
                  text: `Clic en el elemento ${fb.el.n} (${describeElement(fb.el)}) en ${fb.x},${fb.y}${
                    check ? `\n${check.verdict}` : ''
                  }`,
                },
              ],
              details: {
                x: fb.x,
                y: fb.y,
                element: fb.el.n,
                fallback: true,
                verified: verifiedOf(check),
                localRatio: check?.localRatio ?? null,
              },
              at: viewPointFor({ x: fb.x, y: fb.y }, native),
              cursorAt: { x: fb.x, y: fb.y },
            };
          }
          const target = await resolveElement(record, 'point');
          if (!isWithinVirtualBounds(target.x, target.y, virtualBoundsOf(native))) {
            throw new Error(
              `el elemento ${record.element} (${describeElement(target.el)}) está fuera de la pantalla principal`,
            );
          }
          const at = viewPointFor({ x: target.x, y: target.y }, native);
          const check = await act(
            () =>
              dispatch(() => backend.click(target.x, target.y, { button, clicks }), {
                x: target.x,
                y: target.y,
              }),
            at,
            native,
          );
          log.info('click element', {
            n: target.el.n,
            x: target.x,
            y: target.y,
            changed: check?.changed ?? null,
          });
          return {
            content: [
              {
                type: 'text',
                text: `Clic en el elemento ${target.el.n} (${describeElement(target.el)}) en ${target.x},${target.y}${
                  check ? `\n${check.verdict}` : ''
                }`,
              },
            ],
            details: {
              x: target.x,
              y: target.y,
              element: target.el.n,
              verified: verifiedOf(check),
              localRatio: check?.localRatio ?? null,
            },
            at,
            cursorAt: { x: target.x, y: target.y },
          };
        }
        if (roi) {
          const p = coordsInRoi(record, roi, view ?? native, native);
          // Verification looks at the point in screenshot space, same as the
          // standalone path below: the comparison frames are captured at that
          // geometry.
          const at = { x: p.viewX, y: p.viewY };
          const check = await act(
            () => dispatch(() => backend.click(p.x, p.y, { button, clicks }), { x: p.x, y: p.y }),
            at,
            native,
          );
          log.info('click roi', { ...p, changed: check?.changed ?? null });
          return {
            content: [
              {
                type: 'text',
                text: `Clic en ${p.x},${p.y} (relativo a la roi ${Number(record.x)},${Number(record.y)})${
                  check ? `\n${check.verdict}` : ''
                }`,
              },
            ],
            details: {
              x: p.x,
              y: p.y,
              viewX: p.viewX,
              viewY: p.viewY,
              roi,
              verified: verifiedOf(check),
              localRatio: check?.localRatio ?? null,
            },
            at,
            cursorAt: { x: p.x, y: p.y },
          };
        }
        const p = coords(record, view ?? native, native);
        // The comparison frames are at the downscaled geometry, so the action point
        // is scaled down with them rather than handed over in native pixels.
        const at = viewPointFor(p, native);
        const check = await act(
          () =>
            dispatch(
              () =>
                backend.click(p.x, p.y, {
                  button,
                  clicks,
                }),
              { x: p.x, y: p.y },
            ),
          at,
          native,
        );
        log.info('click', { ...p, changed: check?.changed ?? null });
        return {
          content: [
            { type: 'text', text: `Clic en ${p.x},${p.y}${check ? `\n${check.verdict}` : ''}` },
          ],
          details: {
            ...p,
            verified: verifiedOf(check),
            localRatio: check?.localRatio ?? null,
          },
          at,
          cursorAt: { x: p.x, y: p.y },
        };
      }

      case 'move': {
        rejectRoi(record, 'move');
        baseline.clear();
        const native = await backend.screenSize();
        assertSameDesktop(native);
        const p = coords(record, view ?? native, native);
        // A move is an observation, not an action. Verifying it would cost two
        // screenshots to learn that a hover sometimes does nothing, which is both
        // true and useless.
        await dispatch(() => backend.move(p.x, p.y), { x: p.x, y: p.y });
        return {
          content: [{ type: 'text', text: `Ratón movido a ${p.x},${p.y}` }],
          details: p,
          at: null,
          cursorAt: { x: p.x, y: p.y },
        };
      }

      case 'scroll': {
        if (!backend.scroll)
          throw new Error('la rueda del ratón no está disponible en este equipo');
        const native = await backend.screenSize();
        assertSameDesktop(native);
        const amount = record.amount === undefined ? 3 : strictNumber(record.amount);
        if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 25) {
          throw new Error('amount tiene que ser un número entero de muescas entre -25 y 25, sin 0');
        }
        let p: { x: number; y: number };
        let what = '';
        if (record.element !== undefined) {
          const target = await resolveElement(record, 'point');
          p = { x: target.x, y: target.y };
          what = ` sobre el elemento ${target.el.n} (${describeElement(target.el)})`;
          if (!isWithinVirtualBounds(p.x, p.y, virtualBoundsOf(native))) {
            throw new Error(`el elemento ${target.el.n} está fuera de la pantalla principal`);
          }
        } else {
          rejectRoi(record, 'scroll');
          p = coords(record, view ?? native, native);
          what = ` en ${p.x},${p.y}`;
        }
        const at = viewPointFor(p, native);
        const wheel = backend.scroll.bind(backend);
        const check = await act(
          () => dispatch(() => wheel(p.x, p.y, amount), { x: p.x, y: p.y }),
          at,
          native,
        );
        return {
          content: [
            {
              type: 'text',
              text: `Rueda ${amount > 0 ? 'abajo' : 'arriba'} ${Math.abs(amount)}${what}${
                check ? `\n${check.verdict}` : ''
              }`,
            },
          ],
          details: { ...p, amount, verified: verifiedOf(check) },
          at,
          cursorAt: { x: p.x, y: p.y },
        };
      }

      case 'drag': {
        rejectRoi(record, 'drag');
        const native = await backend.screenSize();
        assertSameDesktop(native);
        const from = coords(record, view ?? native, native);
        const to = coords({ x: record.toX, y: record.toY }, view ?? native, native);
        const check = await act(
          () => dispatch(() => backend.drag(from.x, from.y, to.x, to.y), { x: to.x, y: to.y }),
          undefined,
          native,
        );
        return {
          content: [
            {
              type: 'text',
              text: `Arrastre de ${from.x},${from.y} a ${to.x},${to.y}${
                check ? `\n${check.verdict}` : ''
              }`,
            },
          ],
          details: { from, to, verified: verifiedOf(check) },
          at: null,
          cursorAt: { x: to.x, y: to.y },
        };
      }

      case 'type': {
        // Only a string (or a plain number, e.g. a code): `String()` turned an
        // object or a list from a batch item into «[object Object]» / «a,b» and
        // typed that on the real desktop.
        const text = textArg(record.text);
        if (!text) throw new Error('la acción type necesita texto');
        const pattern = parsePattern(record.pattern);
        if (pattern && record.element === undefined) {
          throw new Error('pattern necesita element del último mapa');
        }
        // Characters as a person counts them (code points): `text.length` counts an
        // emoji as 2, so «Escritos N» disagreed with the «Parcial: … N de M» that
        // the Windows backend reports, and the model resumed from the wrong place.
        const chars = Array.from(text).length;
        if (pattern) {
          const ref = validateElementRef(record);
          const uiaAction = buildUiaPatternAction(pattern, text);
          let usedPattern: Extract<UiaPatternResult, { state: 'ok' }> | null = null;
          const check = await act(async () => {
            const patOk = await attemptPattern(ref, uiaAction);
            if (patOk) {
              usedPattern = patOk;
              return;
            }
            await focusElement();
            // El foco ya cambió: escribir es un despacho aparte y cede a /stop y a la toma de control.
            await dispatch(() =>
              backend.type(text, { signal: opts.signal, target: { mapId: ref.mapId, n: ref.n } }),
            );
          });
          const okPat = usedPattern as Extract<UiaPatternResult, { state: 'ok' }> | null;
          if (okPat) {
            log.info('type controlPattern', {
              n: ref.el.n,
              pattern: okPat.pattern,
              chars,
              changed: check?.changed ?? null,
            });
            return {
              content: [
                {
                  type: 'text',
                  text: `Patrón ${okPat.pattern} (${chars} caracteres) en el elemento ${ref.el.n} (${describeElement(ref.el)})${
                    check ? `\n${check.verdict}` : ''
                  }`,
                },
              ],
              details: {
                chars,
                element: ref.el.n,
                pattern: okPat.pattern,
                uia: true,
                fallback: false,
                verified: verifiedOf(check),
              },
              at: null,
            };
          }
          log.info('typed (pattern fallback)', { chars, pattern, changed: check?.changed ?? null });
          return {
            content: [
              {
                type: 'text',
                text: `Escritos ${chars} caracteres en el elemento ${ref.el.n} (${describeElement(ref.el)})${
                  check ? `\n${check.verdict}` : ''
                }`,
              },
            ],
            details: {
              chars,
              element: ref.el.n,
              fallback: true,
              verified: verifiedOf(check),
            },
            at: null,
          };
        }
        // Con element, el foco del teclado va antes a ese campo (sin clicar nada).
        const into = record.element !== undefined ? validateElementRef(record) : null;
        const check = await act(async () => {
          if (into) await focusElement();
          await dispatch(() =>
            backend.type(text, {
              signal: opts.signal,
              ...(into ? { target: { mapId: into.mapId, n: into.n } } : {}),
            }),
          );
        });
        log.info('typed', { chars, changed: check?.changed ?? null });
        return {
          content: [
            {
              type: 'text',
              text: `Escritos ${chars} caracteres${into ? ` en el elemento ${into.el.n} (${describeElement(into.el)})` : ''}${check ? `\n${check.verdict}` : ''}`,
            },
          ],
          details: { chars, ...(into ? { element: into.el.n } : {}), verified: verifiedOf(check) },
          at: null,
        };
      }

      case 'key': {
        const key = textArg(record.key);
        if (!key) throw new Error('la acción key necesita el nombre de una tecla');
        const check = await act(() => dispatch(() => backend.key(key)));
        return {
          content: [
            { type: 'text', text: `Pulsada la tecla ${key}${check ? `\n${check.verdict}` : ''}` },
          ],
          details: { key, verified: verifiedOf(check) },
          at: null,
        };
      }

      case 'batch':
        // A nested batch would smuggle ungated actions past the loop below.
        throw new Error('una acción dentro de un lote no puede ser otro lote');

      default:
        throw new Error(`acción desconocida: ${String(record.action)}`);
    }
  };

  /**
   * Run a list of actions in order inside ONE tool call.
   *
   * Three properties matter here and each one cost a bug in an earlier design:
   *
   * - ONE machine lock for the whole list. The caller's exclusive-tool wrapper
   *   (the `machine` mutex in cli.ts) wraps this `execute` once, so the whole
   *   batch runs inside a single acquisition — one mouse, one keyboard, no
   *   interleaving with another conversation's tool call. Taking the lock per
   *   item instead would interleave with other threads mid-sequence.
   * - The SAME permission gate as a standalone action, once per item (see
   *   `ActionGate`). A blocked or failed item is reported and the rest are
   *   skipped: a half-applied sequence the model cannot see is worse than a
   *   shorter one it can.
   * - Post-action verification ONCE at the end, not per action: one settle, one
   *   after-capture, one verdict line. Per-action pairs share those two frames
   *   and differ only in the roi the verifier checks, which is what turns "did
   *   anything move" into "did EACH action land where it should" without paying
   *   two captures per action.
   */
  const runBatch = async (record: Record<string, unknown>, signal?: AbortSignal) => {
    const list = asActionList(record.actions);
    if (!list || list.length === 0) {
      throw new Error('la acción batch necesita una lista actions no vacía');
    } // An unwired gate is a wiring bug, not a permission decision, so the batch is
    // refused before the first action rather than while running it: "blocked on
    // item 0" hides what is actually wrong, and this report must be actionable.
    if (!gate) {
      const results: BatchItemResult[] = list.map((item, index) => ({
        index,
        action: typeof item.action === 'string' ? item.action : 'unknown',
        ok: false,
        error: `blocked: ${NO_GATE_REASON}`,
      }));
      log.warn('batch refused: no permission gate is wired', { actions: list.length });
      return {
        content: [
          {
            type: 'text' as const,
            text: `${NO_GATE_REASON}. Ninguna de las ${list.length} acciones se ha ejecutado.`,
          },
        ],
        details: { results, verified: null, ...scaling },
      };
    }
    const results: BatchItemResult[] = [];
    const images: ContentBlock[] = [];
    const targets: Array<{ at: { x: number; y: number } | null }> = [];
    let before: Screenshot | null = null;
    let baselineError: string | null = null;
    let cutAt = -1;

    // Toma de control (estilo Skydive), OPT-IN con PA_COMPUTER_TAKEOVER=1 hasta
    // medir latencia y comportamiento en un PC real: si el cursor aparece donde
    // el lote no lo dejó, la persona ha cogido el ratón y el lote se para justo
    // antes de despachar el siguiente paso, igual que con /stop. Solo vigila si
    // el backend sabe leer el cursor; una lectura fallida nunca para a ciegas.
    const watchTakeover =
      config.computerTakeover === true && typeof backend.cursorPos === 'function';
    let expectedCursor: { x: number; y: number } | null = null;
    let takeoverAt = -1;
    const checkTakeover = async (): Promise<boolean> => {
      if (!watchTakeover || !backend.cursorPos) return false;
      const pos = await backend.cursorPos().catch(() => null);
      if (!pos) return false;
      if (
        expectedCursor &&
        Math.hypot(pos.x - expectedCursor.x, pos.y - expectedCursor.y) > TAKEOVER_TOLERANCE_PX
      ) {
        return true;
      }
      // Primera lectura: fija la referencia sin poder aún detectar nada.
      expectedCursor ??= pos;
      return false;
    };

    let cancelledAt = -1;
    // Referencia inicial ANTES del primer paso: sin ella, un movimiento durante
    // la captura previa del primer paso era invisible (la primera lectura solo
    // fijaba la referencia y el clic se despachaba igualmente).
    if (watchTakeover && backend.cursorPos) {
      expectedCursor = await backend.cursorPos().catch(() => null);
    }
    for (let i = 0; i < list.length; i++) {
      const item = list[i] ?? {};
      const name = typeof item.action === 'string' ? item.action : 'unknown';

      // Safe stop: /stop (or a run timeout) aborts the agent run, and the rest of a
      // queued sequence must not keep clicking on the desktop after that. Checked
      // before each item, so the action in flight finishes and nothing new starts.
      if (signal?.aborted) {
        cancelledAt = i;
        break;
      }

      // The exact call shape `beforeToolCall` sends to `Gate.check`, so batch
      // items are policed by the same rules as standalone actions rather than
      // riding on the approval of the outer `batch`.
      const decision = await gate({ tool: 'computer', args: item, actor: 'batch' });
      // La decisión puede llegar después de /stop. El permiso no reanuda el
      // turno: ni se toma la captura previa ni se empieza el paso cancelado.
      if (signal?.aborted) {
        cancelledAt = i;
        break;
      }
      if (decision.verdict !== 'allow') {
        results.push({ index: i, action: name, ok: false, error: `blocked: ${decision.reason}` });
        log.info('batch action blocked', { index: i, action: name, reason: decision.reason });
        cutAt = i;
        break;
      }

      if (
        config.verifyActions &&
        isMutatingAction(name) &&
        before === null &&
        baselineError === null
      ) {
        if (baseline.has) {
          const size = await backend.screenSize().catch(() => null);
          if (size) {
            before = baseline.reuse({
              nativeWidth: size.width,
              nativeHeight: size.height,
              ...(size.originX !== undefined ? { originX: size.originX } : {}),
              ...(size.originY !== undefined ? { originY: size.originY } : {}),
            });
          }
        }
        // The baseline only feeds the final diff. A failed capture must not stop
        // the batch: the action has not run yet, and reporting it as FAILED made
        // a flaky capture block every desktop sequence. Not retried on later
        // items: a baseline taken after item 0 ran would compare the wrong frames.
        if (!before) {
          try {
            before = await backend.screenshot();
          } catch (err) {
            baselineError = errorText(err);
            log.warn('batch verification baseline capture failed', { err });
          }
        }
        baseline.clear();
      } else if (!config.verifyActions && isMutatingAction(name)) {
        baseline.clear();
      }
      // La consulta de tamaño o la captura previa también ceden el turno.
      // Si se pidió parar mientras tanto aún NO hemos llamado a runAction.
      if (signal?.aborted) {
        cancelledAt = i;
        break;
      }
      // El guardia de despacho del paso: /stop y toma de control se miran justo
      // antes de CADA despacho real (después de todas las lecturas del paso:
      // tamaño, elemento, captura previa). Cada despacho registra dónde quedó
      // el cursor para la siguiente comparación.
      let dispatchedCount = 0;
      const dispatchGuard: DispatchGuard = {
        before: async () => {
          if (signal?.aborted) {
            throw new CancelledMidAction(
              'cancelada: la ejecución se paró durante esta acción (parada solicitada)',
            );
          }
          const tookOver = await checkTakeover();
          // /stop llegado durante la lectura manda y nunca se informa como toma de control.
          if (signal?.aborted) {
            throw new CancelledMidAction(
              'cancelada: la ejecución se paró durante esta acción (parada solicitada)',
            );
          }
          if (tookOver) throw new TakeoverStop('toma de control');
        },
        after: (cursorEnd) => {
          dispatchedCount += 1;
          if (cursorEnd) expectedCursor = cursorEnd;
        },
      };
      try {
        const out = await runAction(item, { verifyResult: false, signal, dispatchGuard });
        results.push({ index: i, action: name, ok: true, result: out.details });
        for (const block of out.content) {
          if (block.type === 'image') images.push(block);
        }
        if (isMutatingAction(name)) targets.push({ at: out.at });
        // El cursor queda donde la acción lo dejó: es la referencia de la toma de control.
        if (out.cursorAt) expectedCursor = out.cursorAt;
      } catch (err) {
        if (err instanceof TakeoverStop) {
          // Con despachos ya hechos (p. ej. el clic de un setValue) el paso quedó
          // A MEDIAS: contarlo como «sin ejecutar» sería mentira.
          const aMedias = dispatchedCount > 0;
          results.push({
            index: i,
            action: name,
            ok: false,
            error: aMedias
              ? 'interrumpida: el usuario movió el ratón y tomó el control con la acción a medias'
              : 'omitida: el usuario movió el ratón y tomó el control',
            ...(aMedias ? { partial: true as const } : {}),
          });
          takeoverAt = i + 1;
          break;
        }
        // Un type cortado con caracteres ya escritos, o un paso compuesto parado
        // tras despachar algo, quedó A MEDIAS: distinto de «sin ejecutar».
        const aMedias =
          err instanceof UiaFallbackPartial ||
          (err instanceof VerifiedTypeTargetLost && dispatchedCount > 0) ||
          (err instanceof TypePartialCancel && err.done > 0) ||
          (err instanceof CancelledMidAction && dispatchedCount > 0);
        results.push({
          index: i,
          action: name,
          ok: false,
          error: errorText(err),
          ...(err instanceof UiaOutcomeUnknown ? { outcome: 'unknown' as const } : {}),
          ...(aMedias ? { partial: true as const } : {}),
        });
        log.warn('batch action failed', { index: i, action: name, err });
        // Si la acción se cortó por /stop (p. ej. un type largo a la mitad), las
        // que quedan son canceladas, no «falló la anterior»: la distinción cambia
        // lo que el modelo hace después (reintentar vs esperar al usuario).
        if (signal?.aborted) {
          cancelledAt = i + 1;
        } else {
          cutAt = i;
        }
        break;
      }
    }

    if (cancelledAt >= 0) {
      log.info('batch cancelled', { at: cancelledAt, of: list.length });
      for (let j = cancelledAt; j < list.length; j++) {
        const item = list[j] ?? {};
        results.push({
          index: j,
          action: typeof item.action === 'string' ? item.action : 'unknown',
          ok: false,
          error: 'omitida: ejecución cancelada (parada solicitada)',
        });
      }
    }

    if (takeoverAt >= 0) {
      log.info('batch stopped: user took over the mouse', { at: takeoverAt, of: list.length });
      for (let j = takeoverAt; j < list.length; j++) {
        const item = list[j] ?? {};
        results.push({
          index: j,
          action: typeof item.action === 'string' ? item.action : 'unknown',
          ok: false,
          error: 'omitida: el usuario movió el ratón y tomó el control',
        });
      }
    }

    if (cutAt >= 0) {
      for (let j = cutAt + 1; j < list.length; j++) {
        const item = list[j] ?? {};
        results.push({
          index: j,
          action: typeof item.action === 'string' ? item.action : 'unknown',
          ok: false,
          error: `omitida: la acción ${cutAt} no se completó`,
        });
      }
    }

    let verdict: BatchVerdict | null = null;
    /** Set when the diff could not run although the actions did: never a silent gap. */
    let uncompared: string | null = null;
    const unknownCount = results.filter((r) => r.outcome === 'unknown').length;
    const beforeShot = before;
    if (unknownCount || results.some((r) => r.partial)) {
      // An uncertain or partial action may have changed this frame, so a final diff cannot
      // attribute the change to an earlier step with a confirmed dispatch.
      baseline.clear();
    } else if (config.verifyActions && targets.length > 0 && !beforeShot && baselineError) {
      uncompared = `la captura previa ha fallado (${baselineError})`;
    } else if (config.verifyActions && beforeShot && targets.length > 0) {
      // Repintado adaptativo, igual que la verificación de acción suelta (ver
      // `verify`): sondea cada ~60 ms hasta el tope PA_VERIFY_SETTLE_MS en vez de
      // dormir el presupuesto entero. La salida temprana exige firma ESTABLE: el
      // mismo veredicto (done + nº de huellas) en dos sondeos seguidos. Así un
      // lote cuyas animaciones caen en 120-180 ms no paga 300 ms, pero un cambio
      // que aterriza tarde sigue contándose (sin firma estable no hay salida), y
      // "no cambió nada" solo se declara tras el presupuesto completo, como antes.
      // Peor caso: mismo tiempo de pared que antes + unas capturas extra.
      const budgetMs = Math.max(0, config.verifySettleMs);
      const pollMs = 60;
      const startedAt = Date.now();
      let firmaPrevia: string | null = null;
      for (;;) {
        const remaining = budgetMs - (Date.now() - startedAt);
        if (remaining > 0) await sleep(Math.min(pollMs, remaining));
        if (signal?.aborted) {
          baseline.clear();
          verdict = null;
          lastAfter = null;
          uncompared = 'parada solicitada después de las acciones';
          break;
        }
        let after: Screenshot | null = null;
        try {
          after = await backend.screenshot();
        } catch (err) {
          baseline.clear();
          // The actions already ran. Throwing here lost the per-item report and the
          // model, seeing only an error, repeated the whole batch: double clicks,
          // text typed twice.
          log.warn('batch verification post-action capture failed', { err });
          uncompared = `la captura posterior ha fallado (${errorText(err)})`;
          break;
        }
        // Each pair shares the two frames and differs in the window it checks: a
        // click's window is the 96x96 box around its point (radius 48, matching a
        // standalone click), an untargeted action counts anywhere.
        const pairs = targets.map((target) => ({
          before: beforeShot,
          after,
          roi: target.at ? expand({ ...target.at, width: 0, height: 0 }, 48) : undefined,
        }));
        verdict = signal?.aborted ? null : await verifyBatch(pairs);
        if (!verdict || signal?.aborted) {
          baseline.clear();
          verdict = null;
          lastAfter = null;
          uncompared = 'parada solicitada después de las acciones';
          break;
        }
        lastAfter = after;
        baseline.remember(after);
        const firma = `${verdict.done}:${verdict.changed}`;
        if (verdict.done && firma === firmaPrevia) break; // cambios asentados
        firmaPrevia = firma;
        if (Date.now() - startedAt >= budgetMs) break;
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    const partialCount = results.filter((r) => r.partial).length;
    const text = [
      `Lote de ${list.length} acciones: ${okCount} ok, ` +
        `${results.length - okCount - unknownCount - partialCount} sin ejecutar` +
        (unknownCount ? `, ${unknownCount} con resultado incierto` : '') +
        (partialCount ? `, ${partialCount} a medias` : '') +
        '.',
      ...results.map((r) => {
        const head = `[${r.index}] ${r.action}`;
        if (r.ok) return `${head}: ok`;
        if (r.outcome === 'unknown') return `${head}: RESULTADO INCIERTO. ${r.error}`;
        if (r.error?.startsWith('omitida')) return `${head}: ${r.error}`;
        if (r.partial) return `${head}: A MEDIAS — ${r.error ?? 'interrumpida'}`;
        return `${head}: FALLÓ — ${r.error ?? 'error desconocido'}`;
      }),
      verdict ? verdict.reason : '',
      takeoverAt >= 0
        ? 'Toma de control: he visto moverse el ratón y he parado el lote; el usuario tiene el control. No sigas con clics ni teclado hasta que lo pida.'
        : '',
      uncompared
        ? `VERIFICACION: no he podido comparar el lote: ${uncompared}. Las acciones marcadas ok SI ` +
          'se han ejecutado: no repitas el lote; captura y comprueba el estado actual.'
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      content: [{ type: 'text' as const, text }, ...images],
      details: {
        results,
        verified: verdict
          ? { done: verdict.done, changed: verdict.changed, total: verdict.total }
          : null,
        ...(uncompared ? { verifyError: uncompared } : {}),
        ...scaling,
      },
    };
  };

  return {
    name: 'computer',
    label: 'Computer',
    description: [
      'Control the desktop. Actions: screenshot, click (x,y), move (x,y), drag (x,y,toX,toY), type (text), key (chord: "enter", "ctrl+s", "alt+F4", "shift+tab"), scroll (x,y or element, amount), batch (actions: [...], runs in order and stops on first error).',
      'Always screenshot first; never guess coordinates. Coordinates are screenshot pixels (top-left origin); with roi {x,y,width,height}, keep passing the same roi to clicks (x/y become roi-relative).',
      'On Windows prefer screenshot with mapOnly: true for text controls (no image). For visual layout, map: true numbers active UI controls so click/type/scroll can target element: N (exact center even if window moved; prefer over x/y) or fill/click multiple controls in one batch.',
      'Add look: true to an action or batch to get the post-action screenshot (and fresh map if map: true) in the same call.',
      'Every mutating action or batch returns a VERIFICACION line; a screen change does not confirm the requested outcome. Before claiming success, check the exact outcome in the post-action view or a read-only observation. If not confirmed, report it as unverified and do not replay the action.',
      'A batch also stops on its own when the user grabs the mouse (toma de control, only when enabled with PA_COMPUTER_TAKEOVER=1): if a batch reports one, stop clicking and let the user drive until they ask you to continue.',
    ].join(' '),
    parameters: ComputerParams(),
    // Sequential on purpose: two input actions in one batch can interleave and fight
    // over the mouse, which produces a click on the wrong thing and is very hard to
    // diagnose afterwards.
    executionMode: 'sequential',
    execute: async (_id, args, signal) => {
      const startedAt = Date.now();
      try {
        const out = await (async () => {
          // Kill switch: refuse before ANY backend call (no capture, no input). Only an
          // explicit `false` disables it, so a config without the field keeps working.
          if (config.computerUse === false) {
            throw new Error(
              'El control del escritorio está desactivado en este PC (PA_COMPUTER_USE=0): no lo reintentes y díselo al usuario. ' +
                'Para activarlo, quita esa línea del .env y reinicia.',
            );
          }
          const record = args as unknown as Record<string, unknown>;
          lastAfter = null;
          // Alta de cuenta a medias: sin el sí reciente del dueño, ni clic ni Enter.
          const signupBlock = await desktopSignupBlock(record);
          if (signupBlock) throw new Error(signupBlock);
          const wantsLook = record.look === true && args.action !== 'screenshot';
          // A frame diff (even a positive one) is not evidence that the requested
          // result happened. Keep the existing observation and dispatch behavior.
          const evidenceScope = (content: ContentBlock[]): ContentBlock[] => {
            if (
              args.action !== 'batch' &&
              args.action !== 'scroll' &&
              !isMutatingAction(args.action)
            )
              return content;
            return [
              ...content,
              {
                type: 'text' as const,
                text: 'RESULTADO SOLICITADO: no confirmado por esta acción. Comprueba en la vista actual la señal concreta de éxito (o haz solo una lectura si falta). Si no hay evidencia, di que no se ha podido confirmar; no repitas la acción por esta duda.',
              },
            ];
          };
          const despues = () =>
            record.mapOnly === true ? controlsAfter(signal) : lookAfter(record.map === true, signal);
          if (args.action === 'batch') {
            const out = await runBatch(record, signal);
            if (!wantsLook || signal?.aborted)
              return { ...out, content: evidenceScope(out.content) };
            return { ...out, content: [...evidenceScope(out.content), ...(await despues())] };
          }
          if (signal?.aborted && args.action !== 'screenshot') {
            // A queued call that arrives after /stop must not touch mouse or keyboard.
            throw new Error(
              'cancelada: la ejecución se paró antes de esta acción (parada solicitada)',
            );
          }
          const out = await runAction(record, {
            verifyResult: true,
            signal,
            dispatchGuard: {
              // Acción suelta: sin lote no hay referencia de cursor, solo /stop.
              before: async () => {
                if (signal?.aborted) {
                  throw new CancelledMidAction(
                    'cancelada: la ejecución se paró durante esta acción (parada solicitada)',
                  );
                }
              },
              after: () => {},
            },
          });
          if (!wantsLook || signal?.aborted)
            return { content: evidenceScope(out.content), details: out.details };
          return {
            content: [...evidenceScope(out.content), ...(await despues())],
            details: out.details,
          };
        })();
        return withSlowNote(out, Date.now() - startedAt);
      } catch (err) {
        throw slowError(err, Date.now() - startedAt);
      }
    },
  };
}

/** A computer step slower than this gets a «paso lento» note in its result (ms). */
export const SLOW_STEP_MS = 10_000;

/**
 * The line a slow step adds. Under load one step (size + capture + action +
 * verification) can take ~90 s; without a word the model just waits and Nico
 * sees nothing for minutes. In Spanish, like every other line the model reads
 * from this tool, so it can pass it on as-is.
 */
export function slowStepNote(ms: number): string {
  const s = Math.round(ms / 1000);
  return (
    `Paso lento: ${s} s; el PC va cargado. ` +
    'Si los pasos siguen así de lentos, díselo al usuario.'
  );
}

function withSlowNote<T extends { content: Array<{ type: string }> }>(out: T, ms: number): T {
  if (ms <= SLOW_STEP_MS) return out;
  return { ...out, content: [...out.content, { type: 'text' as const, text: slowStepNote(ms) }] };
}

function slowError(err: unknown, ms: number): unknown {
  if (ms <= SLOW_STEP_MS || !(err instanceof Error)) return err;
  err.message = `${err.message}\n${slowStepNote(ms)}`;
  return err;
}
