# Limpeza única (5/dez/2026): o app não tem mais lixeira; as fichas que estavam nela são apagadas de vez do Firestore.
# Sem -Aplicar só mostra quantas são. Com -Aplicar apaga (sem backup, pedido do Lucas). Ver monitor/esvaziar-lixeira.mjs.
# Usa o login do app guardado pelo instalador (só neste processo; some quando ele termina).
param([switch]$Aplicar)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'credenciais.ps1')
$app = Read-GestaoSegredo 'app'
if (-not $app) { throw 'Login do app não guardado neste PC: rode o instalar-cloudbet.ps1 ou o instalar-stake.ps1.' }
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }

$env:FIREBASE_EMAIL = $app.Usuario
$env:FIREBASE_PASSWORD = $app.Segredo
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

$argumentos = @(Join-Path $PSScriptRoot '..\monitor\esvaziar-lixeira.mjs')
if ($Aplicar) { $argumentos += '--aplicar' }
& $node @argumentos
exit $LASTEXITCODE
