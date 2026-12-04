# Roda o coletor da Cloudbet uma vez. O Agendador de Tarefas do Windows chama este arquivo a cada 30 min
# (tarefa "GestaoApostas - Coletor Cloudbet", criada pelo instalar-cloudbet.ps1).
# O registro fica em %LOCALAPPDATA%\GestaoApostas\cloudbet.log e só tem contagens (nunca chaves, valores ou eventos).

$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
$log = Join-Path $base 'cloudbet.log'

function Write-Registro([string]$texto) {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 1MB) { Move-Item $log "$log.antigo" -Force }
    "$(Get-Date -Format 'yyyy-MM-dd HH:mm')  $texto" | Out-File -FilePath $log -Append -Encoding utf8
}

try {
    . (Join-Path $PSScriptRoot 'credenciais.ps1')
    $cloudbet = Read-GestaoSegredo 'cloudbet'
    $app = Read-GestaoSegredo 'app'
    if (-not $cloudbet -or -not $app) { Write-Registro 'Chaves não guardadas neste PC: rode o instalar-cloudbet.ps1.'; exit 1 }

    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
    if (-not (Test-Path $node)) { Write-Registro 'Node.js não encontrado neste PC.'; exit 1 }

    # Só para o processo do coletor; somem quando ele termina.
    $env:CLOUDBET_API_KEY = $cloudbet.Segredo
    $env:FIREBASE_EMAIL = $app.Usuario
    $env:FIREBASE_PASSWORD = $app.Segredo
    $env:MONITOR_DNS = '1'
    # Avisos no Telegram (fase 3): token e chat guardados pelo instalador. O arquivo guarda só o que falta enviar.
    $telegram = Read-GestaoSegredo 'telegram'
    if ($telegram) { $env:TELEGRAM_BOT_TOKEN = $telegram.Segredo; $env:TELEGRAM_CHAT_ID = $telegram.Usuario }
    $env:MONITOR_AVISOS_ARQUIVO = Join-Path $base 'avisos-cloudbet.json'

    $ErrorActionPreference = 'Continue'
    # O Node escreve em UTF-8; sem isto o PowerShell lê com a página de código antiga e estraga acentos e o "·".
    try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
    $saida = & $node (Join-Path $base 'monitor\cloudbet.mjs') 2>&1 | ForEach-Object { "$_" }
    $codigo = $LASTEXITCODE
    if (-not $saida) { $saida = "terminou (código $codigo) sem mensagem" }
    $saida | ForEach-Object { Write-Registro $_ }
    exit $codigo
} catch {
    Write-Registro "Falhou antes de rodar o coletor: $($_.Exception.GetType().Name)"
    exit 1
}
