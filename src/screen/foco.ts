/**
 * Guarda de foco/ventana/UAC para el loop continuo (PC Windows).
 *
 * El frame que vio el modelo pertenece a una ventana concreta. Si entre la
 * captura y la ejecución el foco cambió (otra ventana, otro proceso), un
 * clic/tecleo apuntaría a una pantalla que el modelo no vio: se descarta.
 * Y si la ventana en primer plano es el escritorio seguro (UAC `consent.exe`,
 * pantalla de bloqueo `LogonUI.exe`/`LockApp.exe`), el loop no toca nada:
 * aprobar un UAC es del dueño, nunca del loop, ni con Gate.
 *
 * Módulo puro: el script de PowerShell se construye como texto y su salida se
 * parsea aquí; quien lo ejecuta es `WindowsScreen.focoActual()`. Sin probar
 * en Windows real en esta ronda: los tests cubren script, parser y veredicto
 * con salidas simuladas.
 */

import type { LoopCommand } from './loop.js';

export interface VentanaFoco {
  /** Handle de la ventana en primer plano (decimal, como texto: cabe en JS). */
  hwnd: string;
  pid: number;
  /** Nombre del proceso dueño, en minúsculas y sin ruta (`chrome.exe`). */
  proceso: string;
  /** Título visible; puede venir vacío. Solo para diagnóstico, no identidad. */
  titulo: string;
}

/** Procesos del escritorio seguro: UAC y bloqueo. Nunca se automatizan. */
export const PROCESOS_ESCRITORIO_SEGURO: ReadonlySet<string> = new Set([
  'consent.exe',
  'logonui.exe',
  'lockapp.exe',
  'credentialuibroker.exe',
]);

export type MotivoGuardaFoco =
  | 'ok'
  | 'escritorio-seguro'
  | 'sin-foco'
  | 'foco-desconocido'
  | 'ventana-cambiada';

export interface VeredictoFoco {
  permitido: boolean;
  motivo: MotivoGuardaFoco;
}

/**
 * ¿Puede correr `cmd`, pensado para el frame capturado con foco `capturado`,
 * si ahora el foco es `actual`?
 *
 * - Escritorio seguro (UAC/bloqueo): nada, ni mover.
 * - Sin foco actual o sin foco capturado: solo `move` (no toca nada); clic,
 *   scroll, tecla y tecleo fallan cerrados, porque no se puede probar que
 *   la ventana sea la que vio el modelo.
 * - Ventana distinta (hwnd o pid): igual, solo `move`.
 * - Misma ventana: todo, y lo irreversible sigue pasando por la Gate del
 *   motor (esta guarda no sustituye a la Gate, la precede).
 */
export function evaluarGuardaFoco(
  capturado: VentanaFoco | null | undefined,
  actual: VentanaFoco | null | undefined,
  cmd: LoopCommand,
): VeredictoFoco {
  if (actual && PROCESOS_ESCRITORIO_SEGURO.has(actual.proceso)) {
    return { permitido: false, motivo: 'escritorio-seguro' };
  }
  if (cmd.kind === 'move' || cmd.kind === 'noop' || cmd.kind === 'done') {
    return { permitido: true, motivo: 'ok' };
  }
  if (!actual) return { permitido: false, motivo: 'sin-foco' };
  if (!capturado) return { permitido: false, motivo: 'foco-desconocido' };
  if (capturado.hwnd !== actual.hwnd || capturado.pid !== actual.pid) {
    return { permitido: false, motivo: 'ventana-cambiada' };
  }
  return { permitido: true, motivo: 'ok' };
}

/**
 * PowerShell que imprime `PA_FOCO {json}` con la ventana en primer plano.
 * Solo lectura: GetForegroundWindow + pid + nombre de proceso + título.
 * Si no hay ventana (escritorio seguro sin acceso, sesión sin foco), imprime
 * `PA_FOCO null` y el veredicto falla cerrado para lo que toca.
 */
export function focoScript(): string {
  return `
$ErrorActionPreference='Stop'
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class PaFoco {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
}
"@
$h = [PaFoco]::GetForegroundWindow()
if ($h -eq [IntPtr]::Zero) { Write-Output 'PA_FOCO null'; return }
$pidFoco = [uint32]0
[void][PaFoco]::GetWindowThreadProcessId($h, [ref]$pidFoco)
$proceso = ''
try { $proceso = (Get-Process -Id $pidFoco).ProcessName + '.exe' } catch {}
$sb = New-Object System.Text.StringBuilder 512
[void][PaFoco]::GetWindowText($h, $sb, $sb.Capacity)
$foco = @{ hwnd = $h.ToInt64().ToString(); pid = [int]$pidFoco; proceso = $proceso.ToLowerInvariant(); titulo = $sb.ToString() }
Write-Output ('PA_FOCO ' + ($foco | ConvertTo-Json -Compress))
`;
}

/** Salida de `focoScript()` → foco, o null si no hay o no se puede probar. */
export function parseFoco(stdout: string): VentanaFoco | null {
  const linea = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith('PA_FOCO '));
  if (!linea) return null;
  const resto = linea.slice('PA_FOCO '.length).trim();
  if (resto === 'null') return null;
  let datos: unknown;
  try {
    datos = JSON.parse(resto);
  } catch {
    return null;
  }
  if (!datos || typeof datos !== 'object') return null;
  const d = datos as Record<string, unknown>;
  const hwnd = typeof d.hwnd === 'string' ? d.hwnd : '';
  const pid = typeof d.pid === 'number' ? d.pid : Number.NaN;
  const proceso = typeof d.proceso === 'string' ? d.proceso.trim().toLowerCase() : '';
  const titulo = typeof d.titulo === 'string' ? d.titulo.slice(0, 200) : '';
  if (!/^-?\d+$/.test(hwnd) || hwnd === '0') return null;
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!proceso || proceso.includes('/') || proceso.includes('\\')) return null;
  return { hwnd, pid, proceso, titulo };
}
