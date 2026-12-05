# Junta fichas duplicadas (a mesma aposta em duas fichas): a ficha que fica recebe o que veio da casa e a outra é
# EXCLUÍDA DE VEZ (não há lixeira). Só com o OK do Lucas: sem -Aplicar só mostra o que faria.
#   .\juntar-duplicadas.ps1 -Apagar 'ext-stake-sport-1','cs_abc' -Manter 'cs_xyz','cs_def'
#   .\juntar-duplicadas.ps1 -Apagar ... -Manter ... -Aplicar
# Os pares vão na ordem (1º de -Apagar com o 1º de -Manter...). Ver monitor/juntar-duplicadas.mjs.
# Usa o login do app guardado pelo instalador (só neste processo; some quando ele termina).
param([Parameter(Mandatory)][string[]]$Apagar, [Parameter(Mandatory)][string[]]$Manter, [switch]$Aplicar)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'credenciais.ps1')
$app = Read-GestaoSegredo 'app'
if (-not $app) { throw 'Login do app não guardado neste PC: rode o instalar-cloudbet.ps1 ou o instalar-stake.ps1.' }
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }

$env:FIREBASE_EMAIL = $app.Usuario
$env:FIREBASE_PASSWORD = $app.Segredo
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

$argumentos = @((Join-Path $PSScriptRoot '..\monitor\juntar-duplicadas.mjs'), '--apagar', ($Apagar -join ','), '--manter', ($Manter -join ','))
if ($Aplicar) { $argumentos += '--aplicar' }
& $node @argumentos
exit $LASTEXITCODE
