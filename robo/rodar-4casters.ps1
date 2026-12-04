# Roda o coletor da 4casters uma vez. O Agendador de Tarefas do Windows chama este arquivo a cada 30 min
# (tarefa "GestaoApostas - Coletor 4casters", criada pelo instalar-4casters.ps1).
# O registro fica em %LOCALAPPDATA%\GestaoApostas\4casters.log e só tem contagens (nunca chaves, valores ou eventos).
#  -Simular: mostra na tela o que faria, sem gravar nada (o instalador usa na primeira vez).
#  -Confirmar: você conferiu a simulação; grava (primeira importação).
param([switch]$Simular, [switch]$Confirmar)

$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
$log = Join-Path $base '4casters.log'
$naTela = $Simular -or $Confirmar

function Write-Registro([string]$texto) {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 1MB) { Move-Item $log "$log.antigo" -Force }
    "$(Get-Date -Format 'yyyy-MM-dd HH:mm')  $texto" | Out-File -FilePath $log -Append -Encoding utf8
}

try {
    . (Join-Path $PSScriptRoot 'credenciais.ps1')
    $casa = Read-GestaoSegredo '4casters'
    $app = Read-GestaoSegredo 'app'
    if (-not $casa -or -not $app) {
        $msg = 'Chaves não guardadas neste PC: rode o instalar-4casters.ps1.'
        if ($naTela) { Write-Host "     $msg" } else { Write-Registro $msg }
        exit 1
    }

    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
    if (-not (Test-Path $node)) { Write-Registro 'Node.js não encontrado neste PC.'; exit 1 }

    # Só para o processo do coletor; somem quando ele termina.
    $env:FOURCASTERS_API_KEY = $casa.Segredo
    $env:FIREBASE_EMAIL = $app.Usuario
    $env:FIREBASE_PASSWORD = $app.Segredo
    $env:MONITOR_MODO = if ($Simular) { 'simular' } elseif ($Confirmar) { 'confirmar' } else { '' }
    $telegram = Read-GestaoSegredo 'telegram'
    if ($telegram) { $env:TELEGRAM_BOT_TOKEN = $telegram.Segredo; $env:TELEGRAM_CHAT_ID = $telegram.Usuario }
    $env:MONITOR_AVISOS_ARQUIVO = Join-Path $base 'avisos-4casters.json'

    $ErrorActionPreference = 'Continue'
    # O Node escreve em UTF-8; sem isto o PowerShell lê com a página de código antiga e estraga acentos e o "·".
    try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
    $saida = & $node (Join-Path $base 'monitor\4casters.mjs') 2>&1 | ForEach-Object { "$_" }
    $codigo = $LASTEXITCODE
    if (-not $saida) { $saida = "terminou (código $codigo) sem mensagem" }
    if ($Simular) {
        # A simulação mostra eventos e valores: só na tela, nunca no registro.
        $saida | ForEach-Object { Write-Host "     $_" }
    } else {
        if ($Confirmar) { $saida | ForEach-Object { Write-Host "     $_" } }
        $saida | ForEach-Object { Write-Registro $_ }
    }
    exit $codigo
} catch {
    $msg = "Falhou antes de rodar o coletor: $($_.Exception.GetType().Name)"
    if ($naTela) { Write-Host "     $msg" } else { Write-Registro $msg }
    exit 1
}
