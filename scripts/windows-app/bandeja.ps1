<# Icono de Asistenta junto al reloj (bandeja del sistema). Sin consolas: lo abre
   asistenta.vbs oculto. Habla con Asistenta solo con sus propias órdenes en este PC
   (pa status, pa stop, pa iniciar); no lee claves ni el token del panel, y no pasa
   secretos en la línea de órdenes. El panel se abre solo en 127.0.0.1. #>
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$app = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$node = Join-Path (Split-Path $app -Parent) 'node\node.exe'
# Instalación con instalar.bat (sin Node dentro): el Node del PATH.
if (-not (Test-Path -LiteralPath $node)) { $node = 'node.exe' }
$stateDir = if ($env:PA_STATE_DIR) { $env:PA_STATE_DIR } else { Join-Path $env:USERPROFILE '.local\share\personal-agent' }
$tarea = 'personal-agent-daemon'
# La línea siguiente a esta ruta no puede empezar por variable: el filtro de seguridad lo tomaría por una orden escondida.
$cli = Join-Path $app 'dist\cli.js'

# Un solo icono por usuario.
$mutex = New-Object System.Threading.Mutex($false, 'Local\AsistentaBandeja')
if (-not $mutex.WaitOne(0)) { exit 0 }

# Las órdenes de cada opción del menú (siempre las de pa, nunca otras).
$Ordenes = @{
    Estado  = @('status', '--json')
    Texto   = @('status')
    Pausar  = @('stop')
    Encender = @('iniciar')
    Panel   = @('panel')
    Llamar  = @('panel', 'voz')
    Orbit   = @('orbit', '--abrir')
}

function Get-EntradaPa {
    # La entrada mínima (dist\pa.js) si existe; una versión sin pa.js usa cli.js.
    $entrada = Join-Path $app 'dist\pa.js'
    if (-not (Test-Path -LiteralPath $entrada)) { $entrada = $cli }
    return $entrada
}

function Invoke-Pa([string[]] $Orden) {
    # Por la entrada mínima: la consulta de estado de cada minuto ya no carga
    # todo Asistenta (~265 ms de CPU por vez, ahora ~35).
    $entrada = Get-EntradaPa
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $node
    $psi.Arguments = '"' + $entrada + '" ' + ($Orden -join ' ')
    $psi.WorkingDirectory = $app
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    try { $p = [Diagnostics.Process]::Start($psi) } catch { return [pscustomobject]@{ Code = 1; Text = 'No encuentro Node para hablar con Asistenta.' } }
    $out = $p.StandardOutput.ReadToEndAsync()
    $err = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit(90000)) { try { $p.Kill() } catch {}; return [pscustomobject]@{ Code = 1; Text = 'Asistenta no ha contestado a tiempo.' } }
    [pscustomobject]@{ Code = $p.ExitCode; Text = ($out.Result + $err.Result).Trim() }
}

# Atajo sin lanzar node (consumo): el daemon escribe agent.heartbeat («<ms>») y
# telegram.estado («1 <ms>») cada 15 s. Si los dos tienen menos de 45 s y el proceso de
# agent.pid vive, es verde seguro (pa status pide menos: 2 min). Cualquier otra cosa, o
# cualquier duda, devuelve $null y se pregunta a pa status como siempre. Antes era un
# node completo cada minuto, 24 h al día, también con todo bien.
$frescoMs = 45000
function Read-TextShared([string]$p) {
    $fs = [IO.FileStream]::new($p, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    try {
        $sr = [IO.StreamReader]::new($fs, [Text.Encoding]::UTF8, $true)
        try { return $sr.ReadToEnd() } finally { $sr.Dispose() }
    } finally { $fs.Dispose() }
}
function Read-VerdeSinNode {
    try {
        $ahora = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $latido = (Read-TextShared (Join-Path $stateDir 'agent.heartbeat')).Trim()
        if ($latido -notmatch '^[1-9][0-9]{0,15}$') { return $null }
        $edad = $ahora - [int64]$latido
        if ($edad -lt 0 -or $edad -ge $frescoMs) { return $null }
        $tg = (Read-TextShared (Join-Path $stateDir 'telegram.estado')).Trim()
        if ($tg -notmatch '^1 ([1-9][0-9]{0,15})$') { return $null }
        $edad = $ahora - [int64]$Matches[1]
        if ($edad -lt 0 -or $edad -ge $frescoMs) { return $null }
        $idTexto = (Read-TextShared (Join-Path $stateDir 'agent.pid')).Trim()
        if ($idTexto -notmatch '^[1-9][0-9]{0,9}$') { return $null }
        if (-not (Get-Process -Id ([int]$idTexto) -ErrorAction SilentlyContinue)) { return $null }
        return 'verde'
    } catch { return $null }
}

# Verde: en marcha y conectada a Telegram; ámbar: en marcha pero sin Telegram; rojo: parada.
function Get-Estado {
    $atajo = Read-VerdeSinNode
    if ($atajo) { return $atajo }
    $r = Invoke-Pa $Ordenes.Estado
    try { $s = $r.Text | ConvertFrom-Json } catch { return 'rojo' }
    if (-not ($s.processState -eq 'alive' -and $s.heartbeatState -eq 'fresh')) { return 'rojo' }
    if ($s.telegram -eq 'conectada') { return 'verde' }
    return 'ambar'
}

# Encender: con el arranque automático instalado, por su tarea (así la vigila); si no,
# pa iniciar oculto. Asistenta no deja que corran dos a la vez.
function Start-Asistenta {
    $t = Get-ScheduledTask -TaskName $tarea -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($t) { Start-ScheduledTask -InputObject $t; return }
    Start-Process -FilePath $node -ArgumentList (@("`"$cli`"") + $Ordenes.Encender) -WorkingDirectory $app -WindowStyle Hidden
}

# El logo de Asistenta sin su punto azul (bandeja.ico) y, en su esquina, el punto de estado
# con un aro grafito que lo separa de la «A». Al tamaño de icono pequeño de Windows (16 px al
# 100 %, 20 al 125 %, 24 al 150 %), así no se ve borroso con la escala. Sin bandeja.ico usa
# asistenta.ico; instalada con instalar.bat no hay icono y queda solo el punto.
$appIco = Join-Path (Split-Path $app -Parent) 'asistenta.ico'
$trayIco = Join-Path (Split-Path $app -Parent) 'bandeja.ico'
if (-not (Test-Path -LiteralPath $trayIco)) { $trayIco = $appIco }
$tam = [Math]::Max(16, [System.Windows.Forms.SystemInformation]::SmallIconSize.Width)
$k = [single]($tam / 16)
function New-Punto([System.Drawing.Color] $color) {
    $bmp = New-Object System.Drawing.Bitmap $tam, $tam
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    if (Test-Path -LiteralPath $trayIco) {
        $base = New-Object System.Drawing.Icon($trayIco, $tam, $tam)
        $g.DrawIcon($base, (New-Object System.Drawing.Rectangle 0, 0, $tam, $tam))
        $aro = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(17, 24, 39))
        $g.FillEllipse($aro, [single](8 * $k), [single](8 * $k), [single](9 * $k), [single](9 * $k))
        $g.FillEllipse((New-Object System.Drawing.SolidBrush $color), [single](9 * $k), [single](9 * $k), [single](7 * $k), [single](7 * $k))
    } else {
        $g.FillEllipse((New-Object System.Drawing.SolidBrush $color), $k, $k, [single](14 * $k), [single](14 * $k))
    }
    $g.Dispose()
    [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$verde = New-Punto ([System.Drawing.Color]::FromArgb(40, 167, 69))
$rojo = New-Punto ([System.Drawing.Color]::FromArgb(220, 53, 69))
$ambar = New-Punto ([System.Drawing.Color]::FromArgb(255, 193, 7))
$naranja = New-Punto ([System.Drawing.Color]::FromArgb(253, 126, 20))

$icono = New-Object System.Windows.Forms.NotifyIcon
$icono.Icon = $rojo
$icono.Text = 'Asistenta'
$icono.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$script:enMarcha = $false
$script:esperando = $false
$script:color = 'rojo'

function Update-Estado {
    # Desinstalada: el icono se va solo.
    if (-not (Test-Path -LiteralPath $cli)) { $icono.Visible = $false; [System.Windows.Forms.Application]::Exit(); return }
    $script:color = Get-Estado
    $script:enMarcha = $script:color -ne 'rojo'
    $icono.Icon = switch ($script:color) { 'verde' { $verde } 'ambar' { $ambar } default { $rojo } }
    $icono.Text = switch ($script:color) { 'verde' { 'Asistenta: en marcha' } 'ambar' { 'Asistenta: en marcha, sin Telegram' } default { 'Asistenta: parada' } }
    $pausa.Text = if ($script:enMarcha) { 'Pausar' } else { 'Reanudar' }
}

function Show-Aviso([string] $texto) {
    $icono.ShowBalloonTip(5000, 'Asistenta', $texto, 'Info')
}

$abrir = $menu.Items.Add('Abrir panel')
$abrir.add_Click({
    # pa panel abre el panel en el navegador ya con el token: la bandeja no lo lee nunca.
    $r = Invoke-Pa $Ordenes.Panel
    if ($r.Code -ne 0) { Show-Aviso $r.Text }
})
$llamar = $menu.Items.Add('Llamar a Asistenta')
$llamar.add_Click({
    # La llamada es la pantalla de voz del panel local (/voz) en el navegador de
    # este PC: pa panel voz la abre ya con el token, igual que «Abrir panel», y
    # la bandeja no lee ni pasa el token. Sin Asistenta en marcha no hay panel
    # que abrir: se dice y no se abre una página muerta.
    Update-Estado
    if (-not $script:enMarcha) {
        Show-Aviso 'Asistenta está parada: enciéndela con «Reanudar» y vuelve a llamar.'
        return
    }
    $r = Invoke-Pa $Ordenes.Llamar
    if ($r.Code -ne 0) {
        $texto = if ($r.Text) { $r.Text } else { 'No he podido abrir la llamada: el panel local no está configurado.' }
        Show-Aviso $texto
    }
})
# Orbit es su propio servidor local (pa orbit) y no tiene una dirección fija que
# la bandeja pueda abrir: se lanza oculto con --abrir y es él quien abre su
# página en el navegador, con su token de sesión. Sin shell: node y sus
# argumentos, como el resto de órdenes. Se guarda el proceso lanzado para no
# abrir dos Orbit y para cerrarlo al Salir; un pa orbit abierto a mano en una
# consola es suyo y la bandeja no lo toca.
$script:orbit = $null
$orbitItem = $menu.Items.Add('Abrir Orbit')
$orbitItem.add_Click({
    if ($script:orbit -and -not $script:orbit.HasExited) {
        Show-Aviso 'Orbit ya está abierto: busca su pestaña en el navegador.'
        return
    }
    try {
        $script:orbit = Start-Process -FilePath $node -ArgumentList (@("`"`$(Get-EntradaPa)`"") + $Ordenes.Orbit) -WorkingDirectory $app -WindowStyle Hidden -PassThru
        Show-Aviso 'Abriendo Orbit en el navegador…'
    } catch {
        $script:orbit = $null
        Show-Aviso 'No he podido abrir Orbit: no encuentro Node para lanzarlo.'
    }
})
# Tras Encender/Reiniciar, el arranque real tarda bastante más que unos pocos
# segundos (modelo, Telegram, correo…). Sin esta espera activa el punto se
# quedaba rojo un buen rato aunque el botón SÍ hubiera funcionado, y parecía
# que «Reiniciar» y «Reanudar» no hacían nada (Nico, 2-nov-2026).
# Espera sin congelar la bandeja: el clic corre en el hilo de la interfaz y un
# Start-Sleep de segundos dejaba el menú y el punto quietos hasta 90 s (no se
# podía ni Salir). Se atienden los eventos cada 200 ms, como en la espera de
# «Configurar Asistenta», y un segundo clic mientras espera no abre otra espera.
function Wait-Encendida([int] $Segundos = 90) {
    if ($script:esperando) { return $false }
    $script:esperando = $true
    try {
        $fin = (Get-Date).AddSeconds($Segundos)
        while ((Get-Date) -lt $fin -and $icono.Visible) {
            Update-Estado
            if ($script:enMarcha) { return $true }
            $paso = (Get-Date).AddSeconds(4)
            while ((Get-Date) -lt $paso -and $icono.Visible) {
                [System.Windows.Forms.Application]::DoEvents()
                Start-Sleep -Milliseconds 200
            }
        }
        return $false
    } finally { $script:esperando = $false }
}
$pausa = $menu.Items.Add('Pausar / Reanudar')
$pausa.add_Click({
    if ($script:enMarcha) { [void](Invoke-Pa $Ordenes.Pausar); Show-Aviso 'Asistenta en pausa.' }
    else {
        Start-Asistenta
        Show-Aviso 'Encendiendo Asistenta… puede tardar un minuto.'
        if (Wait-Encendida) { Show-Aviso 'Asistenta en marcha.' }
        else { Show-Aviso 'Asistenta sigue arrancando; el punto se pondrá verde solo.' }
    }
    Update-Estado
})
$reiniciar = $menu.Items.Add('Reiniciar')
$reiniciar.add_Click({
    [void](Invoke-Pa $Ordenes.Pausar)
    Start-Asistenta
    Show-Aviso 'Reiniciando Asistenta… puede tardar un minuto.'
    if (Wait-Encendida) { Show-Aviso 'Asistenta en marcha.' }
    else { Show-Aviso 'Asistenta sigue arrancando; el punto se pondrá verde solo.' }
    Update-Estado
})
$estado = $menu.Items.Add('Ver estado')
$estado.add_Click({
    Update-Estado
    $r = Invoke-Pa $Ordenes.Texto
    $tipo = if ($script:color -eq 'verde') { 'Information' } else { 'Warning' }
    $cabeza = switch ($script:color) { 'verde' { '🟢 En marcha y conectada a Telegram' } 'ambar' { '🟡 En marcha, pero sin conexión con Telegram' } default { '🔴 Parada o sin dar señales' } }
    [void][System.Windows.Forms.MessageBox]::Show("$cabeza`n`n$($r.Text)", 'Estado de Asistenta', 'OK', $tipo)
})
$registro = $menu.Items.Add('Ver registro')
$registro.add_Click({
    $log = Join-Path $stateDir 'log'
    if (Test-Path -LiteralPath $log) { Start-Process explorer.exe -ArgumentList "`"$log`"" }
    else { Show-Aviso 'Aún no hay registro: aparece cuando Asistenta arranca.' }
})
[void]$menu.Items.Add('-')
$salir = $menu.Items.Add('Salir')
$salir.add_Click({
    # Solo el Orbit que lanzó esta bandeja; el de una consola a mano no se toca.
    if ($script:orbit -and -not $script:orbit.HasExited) { try { $script:orbit.Kill() } catch {} }
    [void](Invoke-Pa $Ordenes.Pausar)
    $icono.Visible = $false
    [System.Windows.Forms.Application]::Exit()
})
$icono.ContextMenuStrip = $menu
$icono.add_DoubleClick({ $estado.PerformClick() })

# Dictado: mientras exista `dictado.grabando`, el punto se pone naranja («grabando»).
# Solo se mira si existe; no se lee nada de dentro. Consumo: el temporizador de 1 s solo
# corre mientras el dictado está encendido (`dictado.activo`, lo pone el daemon con
# PA_DICTADO=1); sin dictado la bandeja no se despierta cada segundo para nada.
$grabando = Join-Path $stateDir 'dictado.grabando'
$dictadoActivo = Join-Path $stateDir 'dictado.activo'
$rapido = New-Object System.Windows.Forms.Timer
$rapido.Interval = 1000
$rapido.add_Tick({ if (Test-Path -LiteralPath $grabando) { $icono.Icon = $naranja } elseif ($icono.Icon -eq $naranja) { Update-Estado } })
function Update-Dictado {
    if (Test-Path -LiteralPath $dictadoActivo) { if (-not $rapido.Enabled) { $rapido.Start() } }
    elseif ($rapido.Enabled) {
        $rapido.Stop()
        if ($icono.Icon -eq $naranja) { Update-Estado }
    }
}
Update-Dictado

$lento = New-Object System.Windows.Forms.Timer
$lento.Interval = 60000
$lento.add_Tick({ Update-Estado; Update-Dictado })
$lento.Start()

# Primer arranque sin configurar (aún no hay .env): encenderla solo daría un punto rojo.
# Se abre «Configurar Asistenta» (token, clave, tu ID y tu nombre, sin tocar el .env) y,
# cuando termina, se sigue como siempre. Si ya está abierto (página final del
# instalador), se espera a ese en vez de abrir otro.
$configurar = Join-Path $app 'scripts\windows-app\configurar.mjs'
if (-not (Test-Path -LiteralPath (Join-Path $app '.env')) -and (Test-Path -LiteralPath $configurar)) {
    $p = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*configurar.mjs*' } | Select-Object -First 1
    if ($p) { $p = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue }
    else {
        Show-Aviso 'Antes de empezar necesito un par de datos: te abro «Configurar Asistenta».'
        $p = Start-Process -FilePath $node -ArgumentList "`"$configurar`"" -WorkingDirectory $app -PassThru
    }
    while ($p -and -not $p.HasExited) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 500 }
}

# Al abrir: si Asistenta no está en marcha, se da un margen a la tarea de arranque
# automático (al encender el PC) y, si sigue parada, se enciende.
Update-Estado
if (-not $script:enMarcha) {
    for ($i = 0; $i -lt 6 -and -not $script:enMarcha; $i++) { Start-Sleep -Seconds 5; Update-Estado }
    if (-not $script:enMarcha) { Start-Asistenta; Start-Sleep -Seconds 5; Update-Estado }
}
[System.Windows.Forms.Application]::Run()
$icono.Dispose()
$mutex.ReleaseMutex()
