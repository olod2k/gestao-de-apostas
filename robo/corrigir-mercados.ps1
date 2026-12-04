# Correção única dos mercados da Cloudbet gravados em código (ex.: "Winning method: outcome=%7B%7Bhome%7D%7D%20by%20ko"):
# passam a ter o texto certo pelos times da ficha ("Winning method: Magomed Tuchalov by ko"). Sem -Aplicar só mostra
# o que mudaria. Com -Aplicar grava e, antes, guarda um backup dos mercados antigos em
# %LOCALAPPDATA%\GestaoApostas\backup-mercados-<data>.json. Usa o login do app guardado pelos instaladores (só neste
# processo; some quando ele termina).
param([switch]$Aplicar)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'credenciais.ps1')
$app = Read-GestaoSegredo 'app'
if (-not $app) { throw 'Login do app não guardado neste PC: rode o instalar-cloudbet.ps1 ou o instalar-stake.ps1.' }
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
New-Item -ItemType Directory -Force $base | Out-Null

$env:FIREBASE_EMAIL = $app.Usuario
$env:FIREBASE_PASSWORD = $app.Segredo
$env:MONITOR_BACKUP_ARQUIVO = Join-Path $base ('backup-mercados-' + (Get-Date -Format 'yyyyMMdd-HHmm') + '.json')
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

$argumentos = @(Join-Path $PSScriptRoot '..\monitor\corrigir-mercados.mjs')
if ($Aplicar) { $argumentos += '--aplicar' }
try {
    & $node @argumentos
    $codigo = $LASTEXITCODE
} finally {
    # O login só vale para este programa: não fica na janela do PowerShell depois.
    foreach ($v in 'FIREBASE_EMAIL', 'FIREBASE_PASSWORD', 'MONITOR_BACKUP_ARQUIVO') {
        Remove-Item "Env:$v" -ErrorAction SilentlyContinue
    }
}
exit $codigo
