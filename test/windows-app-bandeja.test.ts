import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ps1 = readFileSync('scripts/windows-app/bandeja.ps1');
const tray = ps1.toString('utf8');
const vbs = readFileSync('scripts/windows-app/asistenta.vbs', 'utf8');
const nsi = readFileSync('scripts/windows-app/asistenta.nsi', 'utf8');

/** Cuerpo del clic de una opción del menú: desde su add_Click hasta la siguiente opción. */
function clic(variable: string): string {
  const i = tray.indexOf(`$${variable}.add_Click(`);
  expect(i, variable).toBeGreaterThan(0);
  return tray.slice(i, tray.indexOf('\n})', i));
}

describe('icono de la bandeja', () => {
  it('menú en castellano llano con las ocho opciones', () => {
    for (const o of [
      'Abrir panel',
      'Llamar a Asistenta',
      'Abrir Orbit',
      'Pausar / Reanudar',
      'Reiniciar',
      'Ver estado',
      'Ver registro',
      'Salir',
    ])
      expect(tray).toContain(`.Items.Add('${o}')`);
    expect(tray).toContain("'Pausar' } else { 'Reanudar' }");
    // Reanudar/Reiniciar esperan activamente al arranque (hasta 90 s) en vez de
    // un sleep fijo de 3-5 s: el punto rojo durante el arranque parecía botón roto.
    expect(tray).toContain('function Wait-Encendida');
    expect(tray).toContain('if (Wait-Encendida)');
    expect(tray).toContain('puede tardar un minuto');
  });

  it('cada opción usa solo órdenes de pa', () => {
    expect(tray).toMatch(/Estado\s+= @\('status', '--json'\)/);
    expect(tray).toMatch(/Texto\s+= @\('status'\)/);
    expect(tray).toMatch(/Pausar\s+= @\('stop'\)/);
    expect(tray).toMatch(/Encender = @\('iniciar'\)/);
    expect(clic('pausa')).toMatch(/Invoke-Pa \$Ordenes\.Pausar[\s\S]*Start-Asistenta/);
    expect(clic('reiniciar')).toMatch(/Invoke-Pa \$Ordenes\.Pausar[\s\S]*Start-Asistenta/);
    expect(clic('estado')).toContain('Invoke-Pa $Ordenes.Texto');
    expect(clic('salir')).toMatch(/Invoke-Pa \$Ordenes\.Pausar[\s\S]*Application\]::Exit/);
    expect(clic('registro')).toContain("Join-Path $stateDir 'log'");
  });

  it('verde solo si está viva, dando señales y conectada a Telegram; si no, ámbar o rojo', () => {
    expect(tray).toContain("$s.processState -eq 'alive' -and $s.heartbeatState -eq 'fresh'");
    const fn = tray.slice(
      tray.indexOf('function Get-Estado'),
      tray.indexOf('\n}\n', tray.indexOf('function Get-Estado')),
    );
    expect(fn).toMatch(/catch \{ return 'rojo' \}/);
    expect(fn).toMatch(/'fresh'\)\) \{ return 'rojo' \}/);
    expect(fn).toMatch(/\$s\.telegram -eq 'conectada'\) \{ return 'verde' \}\s*return 'ambar'/);
    expect(tray).toContain("'ambar' { 'Asistenta: en marcha, sin Telegram' }");
    expect(tray).toContain("$script:enMarcha = $script:color -ne 'rojo'");
    expect(clic('estado')).toContain('🟡 En marcha, pero sin conexión con Telegram');
  });

  it('panel: lo abre pa panel (ya con token); la bandeja no lee ni pasa el token', () => {
    expect(tray).toMatch(/Panel\s+= @\('panel'\)/);
    expect(clic('abrir')).toContain('Invoke-Pa $Ordenes.Panel');
    expect(clic('abrir')).toContain('Show-Aviso $r.Text');
    expect(tray).not.toMatch(/PA_WEB_TOKEN\s*=|token=|vault/i);
    expect(tray.match(/https?:\/\/[^\s"']+/g)).toBeNull();
  });

  it('llamar: abre la voz del panel local con pa panel voz, sin leer el token', () => {
    expect(tray).toMatch(/Llamar\s+= @\('panel', 'voz'\)/);
    expect(clic('llamar')).toContain('Invoke-Pa $Ordenes.Llamar');
    // Parada: aviso claro en vez de abrir una página muerta.
    expect(clic('llamar')).toContain('Update-Estado');
    expect(clic('llamar')).toContain('Asistenta está parada');
    // Panel apagado o sin configurar: se enseña el motivo que da pa panel.
    expect(clic('llamar')).toContain('Show-Aviso $texto');
    expect(clic('llamar')).toContain('el panel local no está configurado');
  });

  it('orbit: lo lanza oculto con --abrir y es Orbit quien abre su página', () => {
    expect(tray).toMatch(/Orbit\s+= @\('orbit', '--abrir'\)/);
    const bloque = clic('orbitItem');
    // Sin shell ni consola: node y sus argumentos, como Encender.
    expect(bloque).toContain('Start-Process -FilePath $node');
    expect(bloque).toContain('-WindowStyle Hidden -PassThru');
    expect(bloque).toContain('$Ordenes.Orbit');
    expect(bloque).not.toMatch(/cmd(\.exe)? \/[ck]|powershell|Invoke-Expression/i);
    // Segundo clic con Orbit vivo: aviso, no otro servidor peleando por el puerto.
    expect(bloque).toContain('Orbit ya está abierto');
    // Salir cierra solo el Orbit que lanzó la bandeja.
    expect(clic('salir')).toContain('$script:orbit.Kill()');
  });

  it('las órdenes van sin ventana de consola', () => {
    expect(tray).toContain('$psi.CreateNoWindow = $true');
    expect(tray).toContain('$psi.UseShellExecute = $false');
    expect(tray).toMatch(/Start-Process -FilePath \$node .* -WindowStyle Hidden/);
    expect(tray).not.toMatch(/WindowStyle (Normal|Maximized)/);
  });

  it('reutiliza la tarea del arranque automático, no crea otra', () => {
    expect(tray).toContain("$tarea = 'personal-agent-daemon'");
    expect(tray).not.toMatch(/Register-ScheduledTask|schtasks(\.exe)? \/Create/i);
  });

  it('gancho del dictado: solo mira si existe el archivo', () => {
    expect(tray).toContain("Join-Path $stateDir 'dictado.grabando'");
    expect(tray).not.toMatch(/Get-Content[^\n]*grabando/);
  });

  it('primer arranque sin .env: abre «Configurar Asistenta» (o espera al ya abierto) antes de encenderla', () => {
    const i = tray.indexOf("Join-Path $app '.env'");
    expect(i).toBeGreaterThan(0);
    const bloque = tray.slice(i, tray.indexOf('\n}\n', i));
    expect(bloque).toContain("-like '*configurar.mjs*'");
    expect(bloque).toContain(
      'Start-Process -FilePath $node -ArgumentList "`"$configurar`"" -WorkingDirectory $app -PassThru',
    );
    expect(bloque).toContain('-not $p.HasExited');
    expect(tray).toContain("$configurar = Join-Path $app 'scripts\\windows-app\\configurar.mjs'");
    // Va antes de encenderla: si no, la primera vez solo se vería el punto rojo.
    expect(i).toBeLessThan(tray.lastIndexOf('Start-Asistenta;'));
    expect(i).toBeGreaterThan(tray.indexOf('function Show-Aviso'));
    // Sin secretos: no lee ni pasa claves, solo abre el asistente.
    expect(bloque).not.toMatch(/vault|token|Get-Content/i);
  });

  it('lleva BOM UTF-8 (PowerShell 5.1)', () => {
    expect([...ps1.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });
});

describe('lanzador oculto', () => {
  it('abre el icono sin consola: ventana oculta y sin esperar', () => {
    expect(vbs).toMatch(
      /sh\.Run "powershell\.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File .*bandeja\.ps1""", 0, False/,
    );
    expect(vbs).not.toMatch(/cmd(\.exe)? \/[ck]|pause/i);
  });

  it('el menú Inicio lo abre con wscript (sin consola)', () => {
    expect(nsi).toContain(
      `CreateShortcut "$SMPROGRAMS\\Asistenta\\Asistenta.lnk" "$SYSDIR\\wscript.exe" '"$INSTDIR\\app\\scripts\\windows-app\\asistenta.vbs"'`,
    );
  });
});
