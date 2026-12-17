import { afterAll, describe, expect, it } from 'vitest';
import {
  activateWindow,
  listControls,
  listWindows,
  parseWindowList,
  setWindowsShellRunner,
} from '../src/tools/windows.js';

/**
 * Round 2 de la auditoría: el tool `windows` ya no lanza 2-4 `powershell.exe`
 * fríos por consulta. El pid en primer plano viaja dentro del script de la lista
 * y la escala DPI dentro del script de UIA, así que cada consulta cuesta 1 o 2
 * invocaciones. El runner se inyecta: aquí no se toca ningún escritorio.
 */
const scripts: string[] = [];
const reply = (script: string): string => {
  if (script.includes('MainWindowTitle -replace')) {
    return 'PA_FG 4321\nnotepad|4321|7001|Untitled - Notepad\n';
  }
  if (script.includes('UIAutomationClient')) {
    return 'FOUND|Untitled - Notepad|7001|96\nCOUNT|0\n';
  }
  if (script.includes('GetForegroundWindow')) return 'PA_FG 4321\n';
  return '';
};

setWindowsShellRunner(async (script) => {
  scripts.push(script);
  return { stdout: reply(script), stderr: '' };
});

afterAll(() => setWindowsShellRunner(null));

describe('windows tool · número de PowerShell por consulta', () => {
  it('list: un solo spawn con el pid en primer plano plegado', async () => {
    scripts.length = 0;
    const windows = await listWindows();
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('PA_FG');
    expect(windows).toEqual([
      { process: 'notepad', pid: 4321, handle: 7001, title: 'Untitled - Notepad', focused: true },
    ]);
  });

  it('controls sin match: un solo spawn (foreground + DPI dentro de UIA)', async () => {
    scripts.length = 0;
    await listControls();
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('UIAutomationClient');
    expect(scripts[0]).toContain('GetForegroundWindow');
  });

  it('controls con match: lista + UIA, dos spawns (antes cuatro)', async () => {
    scripts.length = 0;
    const res = await listControls('notepad');
    expect(scripts).toHaveLength(2);
    expect(res.window).toBe('Untitled - Notepad');
  });

  it('focus: lista + AppActivate, dos spawns (antes tres)', async () => {
    scripts.length = 0;
    const res = await activateWindow('notepad');
    expect(scripts).toHaveLength(2);
    expect(res.title).toBe('Untitled - Notepad');
  });

  it('parseWindowList separa el marcador de las filas', () => {
    expect(parseWindowList('PA_FG 99\r\na|1|2|t\r\n')).toEqual({
      fgPid: 99,
      rows: ['a|1|2|t'],
    });
    expect(parseWindowList('sin marcador')).toEqual({ fgPid: 0, rows: ['sin marcador'] });
  });
});
