# Adaptado por Asistenta para UTF-8 y errores del cliente.
# Empareja este PC con el runner iCTRL del iPhone (una sola vez).
# Antes: runner instalado y lanzado, Remote Access activado (docs/WINDOWS.md).
# Uso: .\windows\emparejar-iphone.ps1 -Iphone 192.168.1.20:8200
param([Parameter(Mandatory = $true)][string]$Iphone)
$ErrorActionPreference = "Stop"
$raiz = Split-Path -Parent $PSScriptRoot
$cliente = "$raiz\vendor\iCTRL\Scripts\ictrl_rpc.py"

Write-Host "Comprobando que el runner responde en $Iphone ..."
try {
    $schema = Invoke-RestMethod -Uri "http://$Iphone/schema" -TimeoutSec 5
    Write-Host "Runner OK (versión $($schema.server_version))."
} catch {
    throw "No responde http://$Iphone/schema. Revisa: misma Wi-Fi, runner lanzado y Remote Access activado en su notificación."
}

Write-Host ""
Write-Host "Emparejando: en el iPhone llegará una notificación de autorización."
Write-Host "Comprueba que la huella que imprime este script coincide con la del teléfono"
Write-Host "y mantén pulsada la notificación -> Allow. Tienes 60 segundos."
python -X utf8 $cliente --host $Iphone pair --name asistenta-windows
if ($LASTEXITCODE) { throw "No se pudo emparejar." }

Write-Host ""
Write-Host "Probando device_info..."
python -X utf8 $cliente --host $Iphone call device_info
if ($LASTEXITCODE) { throw "Falló device_info." }
