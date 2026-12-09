import { beforeEach, describe, expect, it, vi } from 'vitest';

// bugs30: «dime los controles de configuracion» (sin tilde) no llegaba a la ventana
// «Configuración»: el filtro de PowerShell (-like y el nombre exacto de UIA) distingue
// tildes. Ahora la ventana se elige antes con pickWindow y se entra por su handle.
//
// Round 2: el pid de la ventana en primer plano va dentro del script de la lista y la
// escala DPI dentro del script de UIA, así que lo que antes eran 2-4 procesos ahora es
// 1-2. El runner se inyecta para leer los scripts sin lanzar PowerShell de verdad.
const scripts: string[] = [];
const reply = vi.fn((_script: string): string => '');

const { listControls, setWindowsShellRunner } = await import('../src/tools/windows.js');

setWindowsShellRunner(async (script) => {
  scripts.push(script);
  return { stdout: reply(script), stderr: '' };
});

describe('controles de una ventana sin tildes o por programa (bugs30)', () => {
  beforeEach(() => {
    scripts.length = 0;
    reply.mockImplementation((script: string) => {
      if (script.includes('MainWindowTitle -replace')) {
        return [
          'PA_FG 4321',
          'SystemSettings|111|655370|Configuración',
          'Spotify|222|655380|Rosalía - DESPECHÁ',
          'Code|4321|655390|cli.ts - asistenta',
        ].join('\n');
      }
      if (script.includes('UIAutomationClient')) return 'FOUND|Configuración|655370|96\nCOUNT|0\n';
      if (script.includes('GetForegroundWindow')) return 'PA_FG 4321';
      return '';
    });
  });

  it('«configuracion» entra por el handle de «Configuración» y la busca con su título exacto', async () => {
    const res = await listControls('configuracion');
    const uia = scripts.find((s) => s.includes('UIAutomationClient')) ?? '';
    expect(uia).toContain('$PaTargetHandle = 655370');
    expect(uia).toContain("-like ('*Configuración*')");
    expect(uia).toContain('$PA_FOREGROUND_PID = 4321');
    expect(res.window).toBe('Configuración');
  });

  it('«spotify» (la ventana se titula con la canción) entra por la de Spotify', async () => {
    await listControls('spotify');
    const uia = scripts.find((s) => s.includes('UIAutomationClient')) ?? '';
    expect(uia).toContain('$PaTargetHandle = 655380');
  });

  it('sin coincidencia, el filtro de siempre; sin match, la ventana enfocada', async () => {
    await listControls('telegram');
    let uia = scripts.find((s) => s.includes('UIAutomationClient')) ?? '';
    expect(uia).toContain('$PaTargetHandle = 0');
    expect(uia).toContain("-like ('*telegram*')");
    scripts.length = 0;
    await listControls();
    uia = scripts.find((s) => s.includes('UIAutomationClient')) ?? '';
    expect(uia).toContain('$PaTargetHandle = 0');
    // Sin match no hay script de lista: el pid en primer plano se calcula dentro de UIA.
    expect(scripts.some((s) => s.includes('MainWindowTitle -replace'))).toBe(false);
  });
});
