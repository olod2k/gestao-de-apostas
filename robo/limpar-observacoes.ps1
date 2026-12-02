# Limpeza única: tira das observações das fichas o que automação escreveu (textos da skill do Smart Score e
# observações de conferência/importação feitas por IA). Observação sem essas marcas fica como está.
# Sem -Aplicar só mostra o que mudaria. Com -Aplicar grava e, antes, guarda um backup das observações antigas
# em %LOCALAPPDATA%\GestaoApostas\backup-observacoes-<data>.json.
# Usa o login do app guardado pelo instalar-cloudbet.ps1 (só neste processo; some quando ele termina).
param([switch]$Aplicar)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'credenciais.ps1')
$app = Read-GestaoSegredo 'app'
if (-not $app) { throw 'Login do app não guardado neste PC: rode o instalar-cloudbet.ps1.' }
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
New-Item -ItemType Directory -Force $base | Out-Null

$env:FIREBASE_EMAIL = $app.Usuario
$env:FIREBASE_PASSWORD = $app.Segredo
$env:MONITOR_BACKUP_ARQUIVO = Join-Path $base ('backup-observacoes-' + (Get-Date -Format 'yyyyMMdd-HHmm') + '.json')
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

$argumentos = @(Join-Path $PSScriptRoot '..\monitor\limpar-observacoes.mjs')
if ($Aplicar) { $argumentos += '--aplicar' }
& $node @argumentos
exit $LASTEXITCODE
