# Correção única das datas: as fichas criadas pelos coletores antes de dez/2026 estão com a data em que a aposta foi
# feita; a regra nova é a data do jogo. Sem -Aplicar só mostra quais datas mudariam. Com -Aplicar grava e, antes,
# guarda um backup das datas antigas em %LOCALAPPDATA%\GestaoApostas\backup-datas-<data>.json.
# Usa o login do app e as chaves da Cloudbet e da 4casters guardados pelos instaladores (só neste processo; somem
# quando ele termina). As casas da extensão usam as datas que as leituras já guardaram neste PC (datas-jogos.json).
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
$cloudbet = Read-GestaoSegredo 'cloudbet'
if ($cloudbet) { $env:CLOUDBET_API_KEY = $cloudbet.Segredo; $env:MONITOR_DNS = '1' }
$quatro = Read-GestaoSegredo '4casters'
if ($quatro) { $env:FOURCASTERS_API_KEY = $quatro.Segredo }
$env:MONITOR_BACKUP_ARQUIVO = Join-Path $base ('backup-datas-' + (Get-Date -Format 'yyyyMMdd-HHmm') + '.json')
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

$argumentos = @(Join-Path $PSScriptRoot '..\monitor\corrigir-datas.mjs')
if ($Aplicar) { $argumentos += '--aplicar' }
try {
    & $node @argumentos
    $codigo = $LASTEXITCODE
} finally {
    # As chaves só valem para este programa: não ficam na janela do PowerShell depois.
    foreach ($v in 'FIREBASE_EMAIL', 'FIREBASE_PASSWORD', 'CLOUDBET_API_KEY', 'FOURCASTERS_API_KEY', 'MONITOR_DNS', 'MONITOR_BACKUP_ARQUIVO') {
        Remove-Item "Env:$v" -ErrorAction SilentlyContinue
    }
}
exit $codigo
