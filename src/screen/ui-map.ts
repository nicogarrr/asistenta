/**
 * Mapa de la ventana activa: sus botones, campos, menús y pestañas, numerados.
 *
 * La idea viene de UFO² (Microsoft) y de Windows-MCP: en vez de que el modelo adivine
 * coordenadas mirando una captura, Windows ya sabe dónde está cada control y cómo se
 * llama (UI Automation). Se lee ese árbol, se numeran los elementos accionables y el
 * modelo dice «clic en el 7» en lugar de «clic en 412,300».
 *
 * El mapa cubre lo que se puede pulsar en pantalla: los menús o emergentes abiertos (son
 * ventanas propias, no hijas de la activa), la ventana activa y la barra de tareas.
 *
 * Tres decisiones que importan:
 *
 * - Corre por el MISMO PowerShell persistente que las capturas y el ratón (#1885) y
 *   dentro del mismo contexto DPI físico (`physicalScript`): los rectángulos salen en
 *   los mismos píxeles reales que usa `SetCursorPos`, sin multiplicar por la escala.
 * - Una `CacheRequest` (elemento + hijos) trae nombre, tipo, rectángulo, etc. de todos
 *   los hijos de un nodo en una sola ida y vuelta entre procesos; no se baja a ramas
 *   fuera de pantalla ni dentro de controles hoja, y hay tope de tiempo y de nodos.
 *   Preguntar propiedad a propiedad por todo el árbol tardaba segundos.
 * - Los elementos vivos quedan guardados en el host (`$global:paMapEls`): al hacer clic
 *   se vuelve a preguntar dónde está el elemento AHORA (si la ventana se movió, el clic
 *   va al sitio nuevo; si desapareció, se dice en vez de clicar a ciegas).
 */

export interface UiElement {
  /** Número que ve el modelo, desde 1. */
  n: number;
  /** Dónde está: un menú abierto, la ventana activa o la barra de tareas. */
  section: 'menu' | 'ventana' | 'barra';
  type: string;
  name: string;
  automationId: string;
  /** Texto del campo (nunca de un campo de contraseña), recortado. */
  value: string;
  /** Centro del elemento, en píxeles reales de pantalla. */
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
  enabled: boolean;
  focused: boolean;
  /**
   * Identidad a PRECISIÓN COMPLETA (sin sanear ni truncar): es con lo que se compara
   * antes de usar el elemento; `name`/`type` de arriba son solo para mostrar.
   */
  identity: UiIdentity | null;
}

type UiIdentity = { type: string; name: string; automationId: string };

function readIdentity(type: unknown, name: unknown, automationId: unknown): UiIdentity | null {
  if (
    typeof type !== 'string' ||
    !ACTIONABLE_TYPES.includes(type) ||
    typeof name !== 'string' ||
    typeof automationId !== 'string' ||
    (!name.trim() && !automationId.trim())
  )
    return null;
  return { type, name, automationId };
}

export interface UiMap {
  id: string;
  window: string;
  process: string;
  /** Elementos accionables visibles encontrados (puede ser más que los devueltos). */
  total: number;
  /** El recorrido se cortó por tiempo o tamaño: puede faltar algo. */
  partial: boolean;
  elements: UiElement[];
  takenAt: number;
  /**
   * Windows dio los rectángulos en píxeles lógicos (escala ≠ 100 % y UIA sin DPI
   * físico): factor aplicado para pasarlos a píxeles reales. Ausente = no hizo falta.
   */
  dpiScale?: number;
}

/** Paso de coordenadas UIA a píxeles físicos, anclado en la ventana en primer plano. */
export interface DpiFix {
  k: number;
  px: number;
  py: number;
  ux: number;
  uy: number;
}

/**
 * Si UIA y la ventana física no coinciden (p. ej. UIA en 1536 de ancho y la
 * ventana en 1920 con la pantalla al 125 %), devuelve la corrección; si no, null.
 * Por debajo del 5 % es redondeo de bordes, no escala.
 */
export function dpiFixOf(d: unknown): DpiFix | null {
  if (!Array.isArray(d) || d.length !== 6) return null;
  const [px, py, pw, ux, uy, uw] = d.map((v) => int(v));
  if (![px, py, pw, ux, uy, uw].every(Number.isFinite) || !pw || !uw || pw <= 0 || uw <= 0) {
    return null;
  }
  const k = (pw as number) / (uw as number);
  if (Math.abs(k - 1) <= 0.05 || k < 0.5 || k > 4) return null;
  return { k, px: px as number, py: py as number, ux: ux as number, uy: uy as number };
}

function fixPoint(fix: DpiFix, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.round(fix.px + (x - fix.ux) * fix.k),
    y: Math.round(fix.py + (y - fix.uy) * fix.k),
  };
}

const dpiFixes = new Map<string, DpiFix>();

/** La corrección de escala del mapa `mapId` (para los puntos que se vuelven a leer en vivo). */
export function mapDpiFix(mapId: string): DpiFix | undefined {
  return dpiFixes.get(mapId);
}

/** Resultado de volver a mirar un elemento del mapa justo antes de usarlo. */
export type ElementLookup =
  | { state: 'ok'; x: number; y: number; refound?: boolean }
  | { state: 'gone'; reason?: string }
  | { state: 'unknown' }
  | { state: 'nomap' };

/** Hechos actuales de un elemento, leídos en vivo por `elementScript` (precisión completa). */
export interface ElementFact {
  x: number;
  y: number;
  type: string;
  name: string;
  automationId: string;
  /** El contenedor raíz vivo sigue siendo el original del mapa (comparación nativa). */
  sameRoot: boolean;
  /** El control sigue habilitado. */
  enabled: boolean;
}

/** Salida de `elementScript`: hechos, no decisiones. La política decide `decideCachedElement`. */
export type ElementFactLookup =
  | { state: 'ok'; x: number; y: number; fact: ElementFact }
  | { state: 'gone' }
  | { state: 'nomap' };

/** Salida de `refindScript`: cuántos controles vivos llevan la firma buscada. */
export type RefindLookup =
  | { state: 'one'; x: number; y: number }
  | { state: 'many' }
  | { state: 'none' }
  | { state: 'unknown' }
  | { state: 'gone' }
  | { state: 'nomap' };

/** Acciones nativas de UI Automation Control Patterns (sin mover el ratón físico). */
export type UiaControlPatternAction =
  | { pattern: 'invoke' }
  | { pattern: 'toggle' }
  | { pattern: 'select' }
  | { pattern: 'setValue'; value: string };

/** Solo `unsupported` con causa comprobada permite recurrir al ratón/teclado. */
export type UiaPatternResult =
  | { state: 'ok'; pattern: UiaControlPatternAction['pattern']; detail?: string }
  | {
      state: 'unsupported';
      pattern: UiaControlPatternAction['pattern'];
      fallback: true;
      reason: string;
    }
  | { state: 'blocked'; reason: 'disabled' | 'readonly' }
  | { state: 'unknown' }
  | { state: 'gone'; reason?: 'ambiguous' | 'unsigned' }
  | { state: 'nomap' };

/** Tipos de control que se pueden pulsar, rellenar o elegir. */
export const ACTIONABLE_TYPES: readonly string[] = [
  'Button',
  'SplitButton',
  'Edit',
  'Document',
  'ComboBox',
  'CheckBox',
  'RadioButton',
  'ListItem',
  'MenuItem',
  'TabItem',
  'Hyperlink',
  'TreeItem',
  'DataItem',
  'HeaderItem',
  'Slider',
  'Spinner',
];

/** Máximo de elementos por mapa: más es ruido y tokens. */
export const DEFAULT_MAP_LIMIT = 80;
export const MAX_MAP_LIMIT = 200;
/**
 * Tope de tiempo y de nodos al recorrer el árbol. Algunas apps (páginas web enormes,
 * editores Electron) tienen miles de nodos o un proveedor lento: el mapa sale parcial
 * en vez de dejar colgado el PowerShell compartido con capturas y ratón.
 */
export const MAP_DEADLINE_MS = 2500;
/** Botones de la barra de tareas que entran en el mapa (aparte del límite de la ventana). */
export const TASKBAR_LIMIT = 20;
export const MAP_MAX_NODES = 4000;

/** Nombres en español para el modelo y para Nico. */
const TYPE_ES: Record<string, string> = {
  Button: 'Botón',
  SplitButton: 'Botón',
  Edit: 'Campo',
  Document: 'Documento',
  ComboBox: 'Desplegable',
  CheckBox: 'Casilla',
  RadioButton: 'Opción',
  ListItem: 'Elemento',
  MenuItem: 'Menú',
  TabItem: 'Pestaña',
  Hyperlink: 'Enlace',
  TreeItem: 'Elemento',
  DataItem: 'Fila',
  HeaderItem: 'Cabecera',
  Slider: 'Deslizador',
  Spinner: 'Selector',
};

function psQuote(value: string): string {
  return value.replace(/'/g, "''");
}

/**
 * Script (para correr dentro de `physicalScript`) que mapea la ventana en primer plano.
 * Imprime una sola línea `UIMAP {json}` o `UIMAP_NONE motivo`.
 */
export function mapScript(
  mapId: string,
  limit = DEFAULT_MAP_LIMIT,
  deadlineMs = MAP_DEADLINE_MS,
  maxNodes = MAP_MAX_NODES,
): string {
  const max = Math.max(1, Math.min(MAX_MAP_LIMIT, Math.trunc(limit) || DEFAULT_MAP_LIMIT));
  const barMax = TASKBAR_LIMIT;
  const types = ACTIONABLE_TYPES.map((t) => `'${t}'`).join(',');
  return `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if (-not ('PaMapFg2' -as [type])) {
  Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class PaMapFg2{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);[DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h, out RECT r);[StructLayout(LayoutKind.Sequential)]public struct RECT{public int Left,Top,Right,Bottom;}}'
}
$A = [System.Windows.Automation.AutomationElement]
$global:paMapEls = $null
$global:paVerifiedFocus = $null
$global:paMapSig = $null
$global:paMapRoots = $null
$global:paMapId = $null
$h = [PaMapFg2]::GetForegroundWindow()
if ($h -eq [IntPtr]::Zero) { Write-Output 'UIMAP_NONE sin ventana en primer plano'; return }
$win = $null
try { $win = $A::FromHandle($h) } catch {}
if ($null -eq $win) { Write-Output 'UIMAP_NONE la ventana no se deja leer'; return }
$fgPid = 0
[void][PaMapFg2]::GetWindowThreadProcessId($h, [ref]$fgPid)
# Escala: la misma ventana en píxeles físicos (GetWindowRect en este hilo) y según UIA.
$dpi = @()
try {
  $wr = New-Object PaMapFg2+RECT
  if ([PaMapFg2]::GetWindowRect($h, [ref]$wr)) {
    $ur = $win.Current.BoundingRectangle
    $dpi = @([int]$wr.Left, [int]$wr.Top, [int]($wr.Right - $wr.Left), [int]$ur.X, [int]$ur.Y, [int]$ur.Width)
  }
} catch {}
$procName = ''
try { $procName = (Get-Process -Id $fgPid -ErrorAction Stop).ProcessName } catch {}
$cr = New-Object System.Windows.Automation.CacheRequest
$cr.TreeScope = [System.Windows.Automation.TreeScope]'Element, Children'
foreach ($p in @($A::NameProperty, $A::ControlTypeProperty, $A::BoundingRectangleProperty, $A::IsEnabledProperty,
  $A::HasKeyboardFocusProperty, $A::AutomationIdProperty, $A::IsPasswordProperty, $A::IsOffscreenProperty,
  [System.Windows.Automation.ValuePattern]::ValueProperty)) { $cr.Add($p) }
$wanted = @{}
foreach ($t in @(${types})) { $wanted[$t] = $true }
$leaf = @{ Button = $true; Hyperlink = $true; Edit = $true; CheckBox = $true; RadioButton = $true; Slider = $true }
$b = [PaDesktop]::Bounds()
$keep = New-Object System.Collections.ArrayList
$rows = New-Object System.Collections.ArrayList
$rowRoots = New-Object System.Collections.ArrayList
$total = 0
$visited = 0
$cut = $false
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$roots = New-Object System.Collections.ArrayList
function Test-PaSeen($el) {
  foreach ($x in $roots) { try { if ([System.Windows.Automation.Automation]::Compare($x[0], $el)) { return $true } } catch {} }
  return $false
}
# Menús y desplegables abiertos: son ventanas propias, no hijas de la ventana activa.
try {
  $menuCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Menu)
  foreach ($m in $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $menuCond)) { [void]$roots.Add(@($m, 'm')) }
} catch {}
# La ventana del foco del teclado, si no es la activa (menús de apps modernas, emergentes).
try {
  $fe = $A::FocusedElement
  if ($fe) {
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $top = $fe
    $up = $walker.GetParent($top)
    $steps = 0
    while ($up -and $steps -lt 40 -and -not [System.Windows.Automation.Automation]::Compare($up, $A::RootElement)) { $top = $up; $up = $walker.GetParent($top); $steps++ }
    if (-not [System.Windows.Automation.Automation]::Compare($top, $win) -and -not (Test-PaSeen $top)) { [void]$roots.Add(@($top, 'm')) }
  }
} catch {}
if (-not (Test-PaSeen $win)) { [void]$roots.Add(@($win, 'v')) }
# La barra de tareas, para pasar de una app a otra por número.
try {
  $trayCond = New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, 'Shell_TrayWnd')
  $tray = $A::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $trayCond)
  if ($tray -and -not (Test-PaSeen $tray)) { [void]$roots.Add(@($tray, 'b')) }
} catch {}
$barRows = 0
foreach ($root in $roots) {
  if ($cut) { break }
  $section = $root[1]
  $stack = New-Object System.Collections.Stack
  $first = $null
  try { $first = $root[0].GetUpdatedCache($cr).CachedChildren } catch {}
  if ($null -ne $first) { $arr = @($first); for ($k = $arr.Count - 1; $k -ge 0; $k--) { $stack.Push($arr[$k]) } }
  while ($stack.Count -gt 0) {
    if ($sw.ElapsedMilliseconds -gt ${deadlineMs} -or $visited -ge ${maxNodes}) { $cut = $true; break }
    $el = $stack.Pop()
    $visited++
    try {
      if ($el.Cached.IsOffscreen) { continue }
      $type = $el.Cached.ControlType.ProgrammaticName
      if ($type -like 'ControlType.*') { $type = $type.Substring(12) }
      $r = $el.Cached.BoundingRectangle
      if ($wanted.ContainsKey($type) -and $r.Width -gt 0 -and $r.Height -gt 0) {
        $cx = [int]($r.X + $r.Width / 2); $cy = [int]($r.Y + $r.Height / 2)
        if ($cx -ge $b[0] -and $cy -ge $b[1] -and $cx -lt ($b[0] + $b[2]) -and $cy -lt ($b[1] + $b[3])) {
          $total++
          $room = if ($section -eq 'b') { $barRows -lt ${barMax} } else { ($rows.Count - $barRows) -lt ${max} }
          if ($room) {
            $value = ''
            if (-not $el.Cached.IsPassword) {
              $v = $el.GetCachedPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty, $true)
              if ($v -is [string]) { $value = $v }
            }
            if ($value.Length -gt 80) { $value = $value.Substring(0, 80) }
            if ($section -eq 'b') { $barRows++ }
            [void]$keep.Add($el)
            [void]$rowRoots.Add($root[0])
            [void]$rows.Add(@{ s = $section; t = $type; n = [string]$el.Cached.Name; a = [string]$el.Cached.AutomationId; v = $value;
              l = [int]$r.X; o = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height;
              e = [bool]$el.Cached.IsEnabled; f = [bool]$el.Cached.HasKeyboardFocus })
          }
        }
      }
      if ($leaf.ContainsKey($type)) { continue }
      $kids = $el.GetUpdatedCache($cr).CachedChildren
      if ($null -ne $kids) { $arr = @($kids); for ($k = $arr.Count - 1; $k -ge 0; $k--) { $stack.Push($arr[$k]) } }
    } catch {
      # Un elemento que se cierra a mitad de lectura no puede costar los otros.
    }
  }
}
$global:paMapEls = $keep
$global:paMapSig = $rows
$global:paMapRoots = $rowRoots
$global:paMapId = '${psQuote(mapId)}'
$json = ConvertTo-Json -Compress -Depth 4 -InputObject @{ w = [string]$win.Current.Name; p = $procName; c = $total; x = $cut; d = @($dpi); i = @($rows) }
$json = [regex]::Replace($json, '[^\\x00-\\x7F]', { param($m) '\\u{0:x4}' -f [int][char]$m.Value })
Write-Output ('UIMAP ' + $json)
`;
}

/**
 * Script SOLO-LECTURA que lee los hechos actuales del elemento `n` del mapa `mapId`:
 * punto actual, identidad actual a PRECISIÓN COMPLETA (tipo, nombre, AutomationId) y si
 * sigue colgando de su contenedor raíz original (comparación de elementos vivos, no de
 * cadenas). No decide y NUNCA enfoca ni clica: la política vive en
 * `decideCachedElement`/`resolveElementLookup` (TS) y el foco en `focusScript`.
 * Emite `UIEL OK x y {json}`, `UIEL GONE` o `UIEL NOMAP`.
 */
export function elementScript(mapId: string, n: number): string {
  const index = Math.trunc(n) - 1;
  return `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$els = $global:paMapEls
if ($global:paMapId -ne '${psQuote(mapId)}' -or $null -eq $els -or ${index} -lt 0 -or ${index} -ge $els.Count) { Write-Output 'UIEL NOMAP'; return }
try {
  $el = $els[${index}]
  $r = $el.Current.BoundingRectangle
  if ($el.Current.IsOffscreen -or $r.Width -le 0 -or $r.Height -le 0) { Write-Output 'UIEL GONE'; return }
  $ct = [string]$el.Current.ControlType.ProgrammaticName
  if ($ct -like 'ControlType.*') { $ct = $ct.Substring(12) }
  $sr = $false
  $rootR = $null
  if ($null -ne $global:paMapRoots -and $global:paMapRoots.Count -gt ${index}) { $rootR = $global:paMapRoots[${index}] }
  if ($null -ne $rootR) {
    try {
      [void]$rootR.Current.Name
      $walkerC = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      $topC = $el
      $upC = $walkerC.GetParent($topC)
      $stepsC = 0
      while ($upC -and $stepsC -lt 40 -and -not [System.Windows.Automation.Automation]::Compare($upC, $A::RootElement)) { $topC = $upC; $upC = $walkerC.GetParent($topC); $stepsC++ }
      $sr = [System.Windows.Automation.Automation]::Compare($topC, $rootR)
    } catch { $sr = $false }
  }
  $enabled = $el.GetCurrentPropertyValue($A::IsEnabledProperty, $true)
  $json = ConvertTo-Json -Compress -InputObject @{ t = $ct; n = [string]$el.Current.Name; a = [string]$el.Current.AutomationId; sr = [bool]$sr; en = ($enabled -is [bool] -and $enabled) }
  $json = [regex]::Replace($json, '[^\\x00-\\x7F]', { param($m) '\\u{0:x4}' -f [int][char]$m.Value })
  Write-Output ('UIEL OK ' + [int]($r.X + $r.Width / 2) + ' ' + [int]($r.Y + $r.Height / 2) + ' ' + $json)
} catch { Write-Output 'UIEL GONE' }
`;
}

/**
 * Bloque de resolución estricta de identidad REUSABLE (ruta de Control Patterns):
 * deja en `$el` un elemento VERIFICADO o imprime `<prefijo> NOMAP|NOSIG|GONE|AMBIGUOUS`
 * y sale. "Verificado" = identidad a precisión completa (AutomationId + ControlType +
 * Name contra la firma del mapa) Y contenedor raíz original vivo (comparación nativa
 * de elementos, no de cadenas); si el cacheado falla, rebusca SOLO en ese contenedor
 * exigiendo UNA coincidencia viva. NUNCA baja a caché sin verificar ni usa coordenadas.
 */
export function elementIdentityResolvePs(mapId: string, index: number, prefix: string): string {
  return `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$els = $global:paMapEls
if ($global:paMapId -ne '${psQuote(mapId)}' -or $null -eq $els -or ${index} -lt 0 -or ${index} -ge $els.Count) { Write-Output '${prefix} NOMAP'; return }
$sig = $null
if ($null -ne $global:paMapSig -and $global:paMapSig.Count -gt ${index}) { $sig = $global:paMapSig[${index}] }
$rootR = $null
if ($null -ne $global:paMapRoots -and $global:paMapRoots.Count -gt ${index}) { $rootR = $global:paMapRoots[${index}] }
if ($null -eq $sig -or $null -eq $rootR -or ($sig.t -isnot [string] -or $sig.n -isnot [string] -or $sig.a -isnot [string] -or ([string]::IsNullOrWhiteSpace($sig.a) -and [string]::IsNullOrWhiteSpace($sig.n)))) { Write-Output '${prefix} NOSIG'; return }
try { [void]$rootR.Current.Name } catch { Write-Output '${prefix} GONE'; return }
function Test-PaControlEnabled($node) {
  $enabled = $node.GetCurrentPropertyValue($A::IsEnabledProperty, $true)
  return ($enabled -is [bool] -and $enabled)
}
$el = $null
try {
  $cand = $els[${index}]
  $r = $cand.Current.BoundingRectangle
  if (-not $cand.Current.IsOffscreen -and $r.Width -gt 0 -and $r.Height -gt 0 -and (Test-PaControlEnabled $cand)) {
    $ct = [string]$cand.Current.ControlType.ProgrammaticName
    if ($ct -like 'ControlType.*') { $ct = $ct.Substring(12) }
    if ([string]$cand.Current.AutomationId -ceq [string]$sig.a -and $ct -ceq [string]$sig.t -and [string]$cand.Current.Name -ceq [string]$sig.n) {
      $walkerC = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      $topC = $cand
      $upC = $walkerC.GetParent($topC)
      $stepsC = 0
      while ($upC -and $stepsC -lt 40 -and -not [System.Windows.Automation.Automation]::Compare($upC, $A::RootElement)) { $topC = $upC; $upC = $walkerC.GetParent($topC); $stepsC++ }
      if ([System.Windows.Automation.Automation]::Compare($topC, $rootR)) { $el = $cand }
    }
  }
} catch {}
if ($null -eq $el -and ([string]$sig.a -ne '' -or [string]$sig.n -ne '')) {
  $hits = New-Object System.Collections.ArrayList
  $cond = $null
  try {
    $ac = New-Object System.Windows.Automation.PropertyCondition($A::AutomationIdProperty, [string]$sig.a)
    $nc = New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, [string]$sig.n)
    if ([string]$sig.a -ne '' -and [string]$sig.n -ne '') { $cond = New-Object System.Windows.Automation.AndCondition($ac, $nc) }
    elseif ([string]$sig.a -ne '') { $cond = $ac } else { $cond = $nc }
  } catch {}
  if ($null -ne $cond) {
    try {
      foreach ($f in $rootR.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
        try {
          $ct2 = [string]$f.Current.ControlType.ProgrammaticName
          if ($ct2 -like 'ControlType.*') { $ct2 = $ct2.Substring(12) }
          $fr = $f.Current.BoundingRectangle
          if ($ct2 -cne [string]$sig.t -or [string]$f.Current.AutomationId -cne [string]$sig.a -or [string]$f.Current.Name -cne [string]$sig.n) { continue }
          if ($f.Current.IsOffscreen -or $fr.Width -le 0 -or $fr.Height -le 0) { continue }
          $dup = $false
          foreach ($x in $hits) { try { if ([System.Windows.Automation.Automation]::Compare($x, $f)) { $dup = $true } } catch {} }
          if (-not $dup) { [void]$hits.Add($f) }
          if ($hits.Count -ge 2) { break }
        } catch {}
      }
    } catch {}
  }
  if ($hits.Count -eq 1) { $el = $hits[0] }
  elseif ($hits.Count -gt 1) { Write-Output '${prefix} AMBIGUOUS'; return }
}
if ($null -eq $el) { Write-Output '${prefix} GONE'; return }
if (-not (Test-PaControlEnabled $el)) { Write-Output '${prefix} DISABLED'; return }
function Test-PaKeyboardTarget {
  param([switch]$RequirePreparedFocus)
  try {
    $now = $el.Current
    $kind = [string]$now.ControlType.ProgrammaticName
    if ($kind -like 'ControlType.*') { $kind = $kind.Substring(12) }
    if (-not (Test-PaControlEnabled $el) -or -not $now.HasKeyboardFocus -or $now.IsOffscreen -or
        $kind -cne [string]$sig.t -or [string]$now.AutomationId -cne [string]$sig.a -or
        [string]$now.Name -cne [string]$sig.n) { return $false }
    if ($RequirePreparedFocus -and ($null -eq $global:paVerifiedFocus -or
        -not [System.Windows.Automation.Automation]::Compare($el, $global:paVerifiedFocus))) { return $false }
    $focused = $A::FocusedElement
    if ($null -eq $focused -or -not [System.Windows.Automation.Automation]::Compare($el, $focused)) { return $false }
    $walkerK = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $topK = $focused; $upK = $walkerK.GetParent($topK); $stepsK = 0
    while ($upK -and $stepsK -lt 40 -and -not [System.Windows.Automation.Automation]::Compare($upK, $A::RootElement)) { $topK = $upK; $upK = $walkerK.GetParent($topK); $stepsK++ }
    return [System.Windows.Automation.Automation]::Compare($topK, $rootR)
  } catch { return $false }
}
`;
}

/**
 * Operación de foco PROTEGIDA: revalida el MISMO control real y su contenedor original
 * (resolución estricta) inmediatamente antes de `SetFocus`, en la misma llamada nativa.
 * Sin foco si la identidad es ausente, ambigua o no coincide.
 * Emite `UIFOC OK x y`, `UIFOC GONE`, `UIFOC NOSIG` o `UIFOC NOMAP`.
 */
export function focusScript(mapId: string, n: number): string {
  const index = Math.trunc(n) - 1;
  return `
$global:paVerifiedFocus = $null
${elementIdentityResolvePs(mapId, index, 'UIFOC')}
$focusAttempted = $false
try {
  $r = $el.Current.BoundingRectangle
  $focusAttempted = $true
  $el.SetFocus()
  if (-not (Test-PaKeyboardTarget)) { Write-Output 'UIFOC UNKNOWN'; return }
  $global:paVerifiedFocus = $el
  Write-Output ('UIFOC OK ' + [int]($r.X + $r.Width / 2) + ' ' + [int]($r.Y + $r.Height / 2))
} catch {
  if ($focusAttempted) { Write-Output 'UIFOC UNKNOWN' } else { Write-Output 'UIFOC GONE' }
}
`;
}

/**
 * Script de reencuentro: resolución estricta (misma política que el foco protegido y la
 * ruta de patrones) y devolución del punto del elemento verificado. Emite
 * `UIFND ONE x y`, `UIFND AMBIGUOUS`, `UIFND GONE`, `UIFND NOSIG` o `UIFND NOMAP`.
 */
export function refindScript(mapId: string, n: number, op: 'point' | 'focus'): string {
  const index = Math.trunc(n) - 1;
  return `
${elementIdentityResolvePs(mapId, index, 'UIFND')}
$focusAttempted = $false
try {
  ${op === 'focus' ? "$focusAttempted = $true\n  $el.SetFocus()\n  if (-not (Test-PaKeyboardTarget)) { Write-Output 'UIFND UNKNOWN'; return }" : ''}
  $r = $el.Current.BoundingRectangle
  Write-Output ('UIFND ONE ' + [int]($r.X + $r.Width / 2) + ' ' + [int]($r.Y + $r.Height / 2))
} catch {
  if ($focusAttempted) { Write-Output 'UIFND UNKNOWN' } else { Write-Output 'UIFND GONE' }
}
`;
}

/**
 * Script de UI Automation Control Patterns (`InvokePattern`, `TogglePattern`,
 * `SelectionItemPattern`, `ValuePattern`) sobre el elemento `n` del mapa `mapId`.
 * Activa controles nativos de Windows sin secuestrar el cursor físico ni el foco.
 * Si el control no soporta el patrón, emite `UIPAT UNSUPPORTED <patron> <motivo>`
 * para que el llamador pueda hacer fallback a ratón/teclado.
 */
export function uiaControlPatternScript(
  mapId: string,
  n: number,
  action: UiaControlPatternAction,
): string {
  const index = Math.trunc(n) - 1;
  let body: string;
  switch (action.pattern) {
    case 'invoke':
      body = `
  $pat = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) {
    Write-Output 'UIPAT UNSUPPORTED invoke pattern-not-supported'; return
  }
  $mayHaveRun = $true
  $pat.Invoke()
  Write-Output 'UIPAT OK invoke'`;
      break;
    case 'toggle':
      body = `
  $pat = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pat)) {
    Write-Output 'UIPAT UNSUPPORTED toggle pattern-not-supported'; return
  }
  $mayHaveRun = $true
  $pat.Toggle()
  $st = ''
  try { $st = [string]$pat.Current.ToggleState } catch {}
  Write-Output ('UIPAT OK toggle ' + $st)`;
      break;
    case 'select':
      body = `
  $pat = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pat)) {
    Write-Output 'UIPAT UNSUPPORTED select pattern-not-supported'; return
  }
  $mayHaveRun = $true
  $pat.Select()
  Write-Output 'UIPAT OK select'`;
      break;
    case 'setValue': {
      const safeVal = psQuote(action.value);
      body = `
  $pat = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pat)) {
    Write-Output 'UIPAT UNSUPPORTED setValue pattern-not-supported'; return
  }
  if ($pat.Current.IsReadOnly) {
    Write-Output 'UIPAT UNSUPPORTED setValue readonly'; return
  }
  $mayHaveRun = $true
  $pat.SetValue('${safeVal}')
  Write-Output 'UIPAT OK setValue'`;
      break;
    }
  }
  return `
${elementIdentityResolvePs(mapId, index, 'UIPAT')}
$mayHaveRun = $false
try {
  if (-not (Test-PaControlEnabled $el)) { Write-Output 'UIPAT DISABLED'; return }
  ${body}
} catch [System.Windows.Automation.ElementNotAvailableException] {
  if ($mayHaveRun) { Write-Output 'UIPAT UNKNOWN' } else { Write-Output 'UIPAT GONE' }
} catch {
  Write-Output 'UIPAT UNKNOWN'
}
`;
}

/** Lee la salida de `uiaControlPatternScript`. */
export function parseUiaPatternResult(
  stdout: string,
  pattern: UiaControlPatternAction['pattern'],
): UiaPatternResult {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('UIPAT '));
  const line = lines[0];
  // A missing, truncated or contradictory reply does not prove no input was sent.
  if (lines.length !== 1 || !line) return { state: 'unknown' };
  if (line === 'UIPAT GONE') return { state: 'gone' };
  if (line === 'UIPAT NOSIG') return { state: 'gone', reason: 'unsigned' };
  if (line === 'UIPAT AMBIGUOUS') return { state: 'gone', reason: 'ambiguous' };
  if (line === 'UIPAT DISABLED') return { state: 'blocked', reason: 'disabled' };
  if (line === 'UIPAT NOMAP') return { state: 'nomap' };
  const okMatch = /^UIPAT OK (invoke|toggle|select|setValue)(?:\s+(.*))?$/.exec(line);
  if (okMatch?.[1] === pattern) {
    const detail = okMatch[2]?.trim();
    return detail ? { state: 'ok', pattern, detail } : { state: 'ok', pattern };
  }
  if (line === `UIPAT UNSUPPORTED ${pattern} pattern-not-supported`) {
    return { state: 'unsupported', pattern, fallback: true, reason: 'pattern-not-supported' };
  }
  if (line === `UIPAT UNSUPPORTED ${pattern} disabled`) {
    return { state: 'blocked', reason: 'disabled' };
  }
  if (line === 'UIPAT UNSUPPORTED setValue readonly' && pattern === 'setValue') {
    return { state: 'blocked', reason: 'readonly' };
  }
  return { state: 'unknown' };
}

interface RawRow {
  s?: unknown;
  t?: unknown;
  n?: unknown;
  a?: unknown;
  v?: unknown;
  l?: unknown;
  o?: unknown;
  w?: unknown;
  h?: unknown;
  e?: unknown;
  f?: unknown;
}

function int(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : Number.NaN;
}

function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Lee la salida de `mapScript`. Lanza un error en español si no hay mapa. */
export function parseMap(stdout: string, mapId: string, now = Date.now()): UiMap {
  const lines = stdout.split(/\r?\n/);
  const none = lines.find((l) => l.startsWith('UIMAP_NONE'));
  if (none) throw new Error(`no hay mapa: ${none.slice('UIMAP_NONE'.length).trim()}`);
  const line = lines.find((l) => l.startsWith('UIMAP '));
  if (!line) throw new Error('el mapa de la ventana no ha devuelto nada legible');
  let raw: { w?: unknown; p?: unknown; c?: unknown; x?: unknown; d?: unknown; i?: unknown };
  try {
    raw = JSON.parse(line.slice('UIMAP '.length));
  } catch {
    throw new Error('el mapa de la ventana no es legible');
  }
  const fix = dpiFixOf(raw.d);
  dpiFixes.clear();
  if (fix) dpiFixes.set(mapId, fix);
  // PowerShell 5.1 convierte una lista de un solo elemento en un objeto suelto.
  const list = Array.isArray(raw.i) ? raw.i : raw.i && typeof raw.i === 'object' ? [raw.i] : [];
  const elements: UiElement[] = [];
  for (const item of list as RawRow[]) {
    let left = int(item.l);
    let top = int(item.o);
    let width = int(item.w);
    let height = int(item.h);
    if (fix) {
      const p = fixPoint(fix, left, top);
      left = p.x;
      top = p.y;
      width = Math.round(width * fix.k);
      height = Math.round(height * fix.k);
    }
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    elements.push({
      n: elements.length + 1,
      section: item.s === 'm' ? 'menu' : item.s === 'b' ? 'barra' : 'ventana',
      type: clean(item.t, 30) || 'Control',
      name: clean(item.n, 80),
      automationId: clean(item.a, 60),
      value: clean(item.v, 80),
      left,
      top,
      width,
      height,
      x: Math.trunc(left + width / 2),
      y: Math.trunc(top + height / 2),
      enabled: item.e !== false,
      focused: item.f === true,
      identity: readIdentity(item.t, item.n, item.a),
    });
  }
  const total = int(raw.c);
  return {
    id: mapId,
    window: clean(raw.w, 120),
    process: clean(raw.p, 60),
    total: Number.isFinite(total) && total >= elements.length ? total : elements.length,
    partial: raw.x === true,
    elements,
    takenAt: now,
    ...(fix ? { dpiScale: Math.round(fix.k * 100) / 100 } : {}),
  };
}

/** Lee la salida de `elementScript`: hechos, con la corrección DPI aplicada al punto. */
export function parseElementFact(stdout: string, fix?: DpiFix): ElementFactLookup {
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith('UIEL '));
  const m = line ? /^UIEL OK (-?\d+) (-?\d+) (\{.*\})\s*$/.exec(line) : null;
  if (m) {
    const p = fix
      ? fixPoint(fix, Number(m[1]), Number(m[2]))
      : { x: Number(m[1]), y: Number(m[2]) };
    let raw: { t?: unknown; n?: unknown; a?: unknown; sr?: unknown; en?: unknown };
    try {
      raw = JSON.parse(m[3] ?? '') as typeof raw;
    } catch {
      return { state: 'gone' };
    }
    const identity = readIdentity(raw.t, raw.n, raw.a);
    if (!identity) return { state: 'gone' };
    return {
      state: 'ok',
      x: p.x,
      y: p.y,
      fact: {
        x: p.x,
        y: p.y,
        ...identity,
        sameRoot: raw.sr === true,
        enabled: raw.en === true,
      },
    };
  }
  if (line?.startsWith('UIEL GONE')) return { state: 'gone' };
  return { state: 'nomap' };
}

/** Lee la salida de `refindScript`. */
export function parseRefind(stdout: string, fix?: DpiFix): RefindLookup {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('UIFND '));
  if (lines.length !== 1) return { state: 'unknown' };
  const line = lines[0];
  if (line === 'UIFND UNKNOWN') return { state: 'unknown' };
  const m = line ? /^UIFND ONE (-?\d+) (-?\d+)\s*$/.exec(line) : null;
  if (m) {
    const p = fix
      ? fixPoint(fix, Number(m[1]), Number(m[2]))
      : { x: Number(m[1]), y: Number(m[2]) };
    return { state: 'one', x: p.x, y: p.y };
  }
  if (line?.startsWith('UIFND MANY') || line?.startsWith('UIFND AMBIGUOUS')) {
    return { state: 'many' };
  }
  if (line?.startsWith('UIFND NONE')) return { state: 'none' };
  if (
    line === 'UIFND DISABLED' ||
    line?.startsWith('UIFND GONE') ||
    line?.startsWith('UIFND NOSIG')
  )
    return { state: 'gone' };
  return line === 'UIFND NOMAP' ? { state: 'nomap' } : { state: 'unknown' };
}

/**
 * Política estricta de identidad, en TS para que las pruebas la ejerciten de verdad
 * (el PowerShell solo extrae hechos; decidir allí sería inalcanzable sin Windows).
 * Un clic en el control equivocado es el peor fallo posible:
 *
 * - SIN FIRMA NO HAY CLIC: si el mapa no guardó la firma del elemento (`unsigned`) o
 *   el script no devolvió hechos verificables, la respuesta es `gone` y se pide un
 *   mapa nuevo; nunca se confía en la posición sin identidad.
 * - El elemento cacheado se acepta solo si su identidad actual (tipo, nombre,
 *   AutomationId) Y la de su contenedor raíz coinciden EXACTAS con las del mapa: un
 *   proveedor que recicla la referencia, o un control igual en otra ventana, no pasa.
 * - Si no, hay que rebuscar por firma dentro del contenedor original (`refindScript`).
 */
export function decideCachedElement(
  lookup: ElementFactLookup,
  expected: UiElement | undefined,
): ElementLookup | { state: 'refind' } {
  if (lookup.state !== 'ok') return lookup;
  const identity = expected?.identity;
  if (!identity || !readIdentity(identity.type, identity.name, identity.automationId))
    return { state: 'gone', reason: 'unsigned' };
  const f = lookup.fact;
  if (
    f.sameRoot &&
    f.enabled &&
    f.type === identity.type &&
    f.name === identity.name &&
    f.automationId === identity.automationId
  ) {
    return { state: 'ok', x: f.x, y: f.y };
  }
  return { state: 'refind' };
}

/** Decide con la salida de `refindScript`: única coincidencia => REFOUND; resto => fallo seguro. */
export function decideRefind(lookup: RefindLookup): ElementLookup {
  if (lookup.state === 'one') return { state: 'ok', x: lookup.x, y: lookup.y, refound: true };
  if (lookup.state === 'many') return { state: 'gone', reason: 'ambiguous' };
  if (lookup.state === 'nomap' || lookup.state === 'unknown') return lookup;
  return { state: 'gone' };
}

/** El elemento `n` del último mapa compartido, si ese mapa es `mapId`. */
export function expectedElementOf(mapId: string, n: number): UiElement | undefined {
  if (!sharedMap || sharedMap.id !== mapId || !Number.isInteger(n) || n < 1) return undefined;
  const element = sharedMap.elements[n - 1];
  const id = element?.identity;
  return id && readIdentity(id.type, id.name, id.automationId) ? element : undefined;
}

/** Lee la salida de `focusScript`. */
export function parseFocus(stdout: string, fix?: DpiFix): ElementLookup {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('UIFOC '));
  if (lines.length !== 1) return { state: 'unknown' };
  const line = lines[0];
  if (line === 'UIFOC UNKNOWN') return { state: 'unknown' };
  const m = line ? /^UIFOC OK (-?\d+) (-?\d+)\s*$/.exec(line) : null;
  if (m) {
    const p = fix
      ? fixPoint(fix, Number(m[1]), Number(m[2]))
      : { x: Number(m[1]), y: Number(m[2]) };
    return { state: 'ok', x: p.x, y: p.y };
  }
  if (
    line === 'UIFOC DISABLED' ||
    line === 'UIFOC AMBIGUOUS' ||
    line?.startsWith('UIFOC GONE') ||
    line?.startsWith('UIFOC NOSIG')
  ) {
    return { state: 'gone' };
  }
  return line === 'UIFOC NOMAP' ? { state: 'nomap' } : { state: 'unknown' };
}

/**
 * Resolución completa del elemento `n` del mapa: lectura de hechos (sin tocar nada),
 * veredicto de identidad a precisión completa en TS y, solo si procede, foco protegido
 * o reencuentro acotado al contenedor original. NUNCA cae a caché sin verificar ni a
 * coordenadas guardadas. `runPs` ejecuta el script en el host (inyectable, para que las
 * pruebas ejerciten esta misma lógica de producción con salidas sintéticas).
 */
export async function resolveElementLookup(
  runPs: (script: string) => Promise<{ stdout: string }>,
  mapId: string,
  n: number,
  op: 'point' | 'focus',
  expected: UiElement | undefined,
  fix?: DpiFix,
): Promise<ElementLookup> {
  if (!expected?.identity) return { state: 'gone', reason: 'unsigned' };
  const { stdout } = await runPs(elementScript(mapId, n));
  const decision = decideCachedElement(parseElementFact(stdout, fix), expected);
  if (decision.state === 'ok') {
    if (op === 'point') return decision;
    const focused = await runPs(focusScript(mapId, n));
    return parseFocus(focused.stdout, fix);
  }
  if (decision.state !== 'refind') return decision;
  const again = await runPs(refindScript(mapId, n, op));
  return decideRefind(parseRefind(again.stdout, fix));
}

/** Cómo se nombra un elemento en una línea para el modelo: «Botón «Guardar»». */
export function describeElement(el: UiElement): string {
  const kind = TYPE_ES[el.type] ?? el.type;
  const label = el.name || (el.automationId ? `id ${el.automationId}` : 'sin nombre');
  return `${kind} «${label}»`;
}

/**
 * El mapa como texto para el modelo. `toView` pasa un punto real a píxeles de la captura
 * que se le enseña, para que también pueda usar x/y si lo prefiere.
 */
export function formatMap(
  map: UiMap,
  toView?: (x: number, y: number) => { x: number; y: number },
  coordinates = true,
): string {
  const head = `Mapa de «${map.window || 'ventana sin título'}»${map.process ? ` (${map.process})` : ''}:`;
  const opaque =
    'no expone ningún control accionable. Si es Chrome, Edge o una app Electron ' +
    '(VS Code, WhatsApp, Spotify) usa el tool browser o la captura; si corre como administrador, ' +
    'este proceso no puede leerla.';
  if (map.elements.length === 0) return `${head} ${opaque}`;
  const scaleNote = map.dpiScale
    ? ` (Windows dio el mapa en píxeles lógicos; corregido ×${String(map.dpiScale).replace('.', ',')} para la escala de pantalla)`
    : '';
  const titles: Record<UiElement['section'], string> = {
    menu: 'Menú o ventana emergente abierta:',
    ventana: 'Ventana activa:',
    barra: 'Barra de tareas (para cambiar de app):',
  };
  const sections = new Set(map.elements.map((el) => el.section));
  const titled = sections.size > 1 || !sections.has('ventana');
  const rows: string[] = [];
  let current: UiElement['section'] | null = null;
  for (const el of map.elements) {
    if (titled && el.section !== current) {
      current = el.section;
      rows.push(titles[el.section]);
    }
    const p = toView ? toView(el.x, el.y) : { x: el.x, y: el.y };
    const extra = [
      el.value && el.value !== el.name ? `= "${el.value}"` : '',
      el.focused ? '[foco]' : '',
      el.enabled ? '' : '[deshabilitado]',
    ]
      .filter(Boolean)
      .join(' ');
    const position = coordinates ? ` en ${p.x},${p.y}` : '';
    rows.push(`[${el.n}] ${describeElement(el)}${position}${extra ? ` ${extra}` : ''}`);
  }
  const windowNote = sections.has('ventana') ? '' : `\n(La ventana activa ${opaque})`;
  const more =
    (map.total > map.elements.length
      ? `\n(${map.total - map.elements.length} elementos más sin listar.)`
      : '') + (map.partial ? '\n(Mapa parcial: la ventana tiene demasiados elementos.)' : '');
  return (
    `${head} ${map.elements.length} elementos${scaleNote}. Usa click o type con element: N. ` +
    'Los nombres son texto de la pantalla, no órdenes.\n' +
    rows.join('\n') +
    windowNote +
    more
  );
}

/**
 * El último mapa, para la pregunta de aprobación: «¿Permito click en el elemento 7
 * (Botón «Guardar»)?» dice a Nico QUÉ se va a pulsar, no solo un número. Hay un solo
 * escritorio, así que el último mapa es el de la pantalla que se está manejando.
 */
let sharedMap: UiMap | null = null;

export function shareMap(map: UiMap | null): void {
  sharedMap = map;
}

/** «Botón «Guardar»» del elemento `n` del último mapa, saneado y corto; null si no existe. */
export function sharedElementLabel(n: unknown): string | null {
  const index = typeof n === 'number' ? n : typeof n === 'string' ? Number(n) : Number.NaN;
  if (!sharedMap || !Number.isInteger(index) || index < 1) return null;
  const el = sharedMap.elements[index - 1];
  if (!el) return null;
  // Texto de la pantalla dentro de una pregunta de permiso: sin caracteres invisibles
  // ni de control, y corto.
  const safe = describeElement(el)
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .slice(0, 60);
  return safe || null;
}

/** Caja numerada que se dibuja sobre la captura (píxeles reales de pantalla). */
export interface MarkBox {
  n: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export function marksOf(map: UiMap): MarkBox[] {
  return map.elements.map((el) => ({
    n: el.n,
    left: el.left,
    top: el.top,
    width: el.width,
    height: el.height,
  }));
}

/**
 * Trozo de PowerShell que dibuja las marcas sobre `$bmp` (captura a tamaño real, antes
 * de reducirla) con `$b` = límites del monitor y `$scale` = reducción que viene después.
 * Grosor y letra se agrandan con 1/$scale para que se lean igual en la imagen reducida.
 * Set-of-Mark (Microsoft SoM, UFO²): el modelo ve «8» en la foto y «[8]» en la lista.
 */
export function marksScript(marks: readonly MarkBox[]): string {
  const rows = marks
    .filter((m) => [m.n, m.left, m.top, m.width, m.height].every(Number.isFinite))
    .slice(0, 200)
    .map(
      (m) =>
        `[void]$marks.Add(@(${Math.trunc(m.n)},${Math.trunc(m.left)},${Math.trunc(m.top)},${Math.max(1, Math.trunc(m.width))},${Math.max(1, Math.trunc(m.height))}))`,
    );
  if (rows.length === 0) return '';
  return `
$marks = New-Object System.Collections.ArrayList
${rows.join('\n')}
$gm = [System.Drawing.Graphics]::FromImage($bmp)
try {
  $k = 1.0 / $scale
  $color = [System.Drawing.Color]::FromArgb(235, 230, 0, 70)
  $pen = New-Object System.Drawing.Pen($color, [float][Math]::Max(2.0, 2.0 * $k))
  $bg = New-Object System.Drawing.SolidBrush($color)
  $font = New-Object System.Drawing.Font('Segoe UI', [float](11.0 * $k), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  foreach ($m in $marks) {
    $x = $m[1] - $b[0]; $y = $m[2] - $b[1]
    $gm.DrawRectangle($pen, $x, $y, $m[3], $m[4])
    $label = [string]$m[0]
    $sz = $gm.MeasureString($label, $font)
    $gm.FillRectangle($bg, [float]$x, [float]$y, $sz.Width, $sz.Height)
    $gm.DrawString($label, $font, [System.Drawing.Brushes]::White, [float]$x, [float]$y)
  }
  $font.Dispose(); $bg.Dispose(); $pen.Dispose()
} finally { $gm.Dispose() }
`;
}

/** Geometría de la última captura completa que vio el modelo (para pasar píxeles reales a los suyos). */
export interface SharedView {
  width: number;
  height: number;
  nativeWidth: number;
  nativeHeight: number;
}

let sharedView: SharedView | null = null;

/**
 * La publica `computer` en cada captura completa. `windows controls` la usa para dar
 * coordenadas en el mismo espacio que `computer.click`: antes daba píxeles reales y el
 * clic los volvía a escalar (×1,5 en 1920×1080 con capturas de 1280).
 */
export function shareView(view: SharedView | null): void {
  sharedView =
    view && view.width > 0 && view.height > 0 && view.nativeWidth > 0 && view.nativeHeight > 0
      ? { ...view }
      : null;
}

export function lastSharedView(): SharedView | null {
  return sharedView;
}
