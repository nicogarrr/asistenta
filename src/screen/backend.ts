// Contrato del backend de pantalla y sus errores, en hoja: lo implementa
// screen/windows.ts y lo consume tools/computer.ts, que antes se importaban
// en círculo (con verify.ts en medio) por estos tipos (PR5, ciclos SCC).
import type {
  ElementLookup,
  MarkBox,
  UiaControlPatternAction,
  UiaPatternResult,
  UiMap,
} from './ui-map.js';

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
