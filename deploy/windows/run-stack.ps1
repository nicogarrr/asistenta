# Task Scheduler owns this process; dependencies warm up before serve. Optional failures degrade, not abort.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$RepoDir,[Parameter(Mandatory=$true)][string]$NodeExe,[Parameter(Mandatory=$true)][string]$StateDir,[bool]$EnableLocalLlm=$true,[bool]$EnableOrbit=($env:PA_ORBIT_AUTOSTART -eq '1'))
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'autostart-core.ps1')
# Docker/OpenCode local solo con PA_PROVIDER_PRESET=opencode-local; con la nube, ni se abre Docker.
$llm=Start-OptionalOpenCode $EnableLocalLlm (Get-ProviderPreset $RepoDir $NodeExe)
# Orbit es opcional: un fallo al lanzarlo solo avisa y nunca aborta el arranque del daemon.
if($EnableOrbit){
  try{
    $orbitCli=Join-Path $RepoDir 'dist\cli.js'
    if(Test-Path -LiteralPath $orbitCli){
      $orbitArg="`"$orbitCli`" orbit"
      Start-Process -FilePath $NodeExe -ArgumentList $orbitArg -WorkingDirectory $RepoDir -WindowStyle Hidden | Out-Null
    }else{
      Write-Warning "PA_ORBIT_AUTOSTART=1 pero no existe $orbitCli; no se inicia Orbit."
    }
  }catch{
    Write-Warning "No se pudo iniciar Orbit en segundo plano: $($_.Exception.Message)"
  }
}
# A failed/missing optional dependency does not prevent Telegram, heartbeat or other daemon services.
$env:PA_AUTOSTART_LLM_STATUS=$llm
$env:PA_AUTOSTART_SUPERVISE='1'
& (Join-Path $PSScriptRoot 'run-hidden.ps1') -RepoDir $RepoDir -NodeExe $NodeExe -StateDir $StateDir
exit $LASTEXITCODE
