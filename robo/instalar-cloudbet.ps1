# Instala o coletor da Cloudbet neste PC (plano B da fase 2 do docs/monitor.md: a Cloudbet bloqueia o GitHub).
#  1. copia o coletor para %LOCALAPPDATA%\GestaoApostas;
#  2. pede a chave de API da Cloudbet e o e-mail e a senha do app (você digita; a chave e a senha não aparecem na tela)
#     e guarda no Gerenciador de Credenciais do Windows;
#  3. liga os avisos no Telegram (fase 3): pede o token do bot, acha o seu chat quando você manda "oi" ao bot,
#     manda uma mensagem de teste e guarda token e chat no Gerenciador de Credenciais (só Enter pula);
#  4. cria a tarefa "GestaoApostas - Coletor Cloudbet" no Agendador de Tarefas: escondida, a cada 30 min
#     e ao entrar no Windows, só enquanto você está logado;
#  5. roda uma vez e mostra o resultado.
# Rodar de novo só atualiza os arquivos (as chaves continuam guardadas). Para trocar as chaves da Cloudbet e do app:
# -TrocarChaves. Para trocar o bot ou o chat do Telegram: -TrocarTelegram.
# Para tirar tudo do PC: desinstalar-cloudbet.ps1.
param([switch]$TrocarChaves, [switch]$TrocarTelegram)

$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
$destMonitor = Join-Path $base 'monitor'
$destRobo = Join-Path $base 'robo'
$log = Join-Path $base 'cloudbet.log'
$tarefa = 'GestaoApostas - Coletor Cloudbet'
$origem = Split-Path $PSScriptRoot -Parent

Write-Host ''
Write-Host '1/5  Copiando o coletor...'
New-Item -ItemType Directory -Force $destMonitor, $destRobo | Out-Null
if ((Resolve-Path $origem).Path -ne (Resolve-Path $base).Path) {
    Copy-Item (Join-Path $origem 'monitor\*.mjs'), (Join-Path $origem 'monitor\package.json') $destMonitor -Force
    Copy-Item (Join-Path $PSScriptRoot '*.ps1') $destRobo -Force
}
# Sobras do bot do PC e do aviso pelo GitHub (saíram em 6/dez/2026: agora é a Central no Cloudflare).
foreach ($sobra in 'bot.mjs', 'copia.mjs', 'resumo.mjs', 'firestore.mjs') { Remove-Item (Join-Path $destMonitor $sobra) -Force -ErrorAction SilentlyContinue }
foreach ($sobra in 'instalar-bot.ps1', 'desinstalar-bot.ps1') { Remove-Item (Join-Path $destRobo $sobra) -Force -ErrorAction SilentlyContinue }
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
if (-not (Test-Path $node)) { throw 'Node.js não encontrado. Instale a versão LTS em nodejs.org e rode de novo.' }
$versao = [int](((& $node --version) -replace '^v', '') -split '[.]')[0]
if ($versao -lt 22) { throw "O Node.js deste PC é a versão $versao; precisa da 22 ou mais nova." }

Write-Host '2/5  Chaves (ficam só neste PC, no Gerenciador de Credenciais do Windows)...'
. (Join-Path $destRobo 'credenciais.ps1')
function Read-Escondido([string]$pergunta) {
    do { $s = Read-Host $pergunta -AsSecureString } while ($s.Length -eq 0)
    return $s
}
if ($TrocarChaves -or -not (Read-GestaoSegredo 'cloudbet')) {
    Save-GestaoSegredo 'cloudbet' 'chave' (Read-Escondido '     Cole a chave de API da Cloudbet (não aparece na tela) e aperte Enter')
    Write-Host '     Chave da Cloudbet guardada.'
} else { Write-Host '     Chave da Cloudbet já estava guardada.' }
if ($TrocarChaves -or -not (Read-GestaoSegredo 'app')) {
    do { $email = (Read-Host '     E-mail que você usa para entrar no app').Trim() } while (-not $email)
    Save-GestaoSegredo 'app' $email (Read-Escondido '     Senha do app (não aparece na tela)')
    Write-Host '     Login do app guardado.'
} else { Write-Host '     Login do app já estava guardado.' }

Write-Host '3/5  Avisos no Telegram...'
. (Join-Path $destRobo 'telegram.ps1')
if ($TrocarTelegram -or -not (Read-GestaoSegredo 'telegram')) {
    if (-not (Connect-GestaoTelegram)) { Write-Host '     Avisos no Telegram desligados por enquanto (para ligar: rode de novo com -TrocarTelegram).' }
} else { Write-Host '     Telegram já estava ligado.' }

Write-Host '4/5  Agendando a coleta a cada 30 minutos...'
$usuario = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$powershell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
# conhost --headless: roda sem abrir janela.
$acao = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32\conhost.exe') `
    -Argument "--headless `"$powershell`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$destRobo\rodar-cloudbet.ps1`""
$aCada30 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(30) -RepetitionInterval (New-TimeSpan -Minutes 30)
$aoEntrar = New-ScheduledTaskTrigger -AtLogOn -User $usuario
$config = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew
$quem = New-ScheduledTaskPrincipal -UserId $usuario -LogonType Interactive -RunLevel Limited
$descricao = 'Gestão de Apostas: lê o histórico e o saldo da Cloudbet, atualiza o app e manda os avisos no Telegram. Registro: %LOCALAPPDATA%\GestaoApostas\cloudbet.log'
try {
    Register-ScheduledTask -TaskName $tarefa -Action $acao -Trigger $aCada30, $aoEntrar -Settings $config -Principal $quem -Description $descricao -Force | Out-Null
} catch {
    # Alguns Windows só deixam criar o gatilho "ao entrar" como administrador; a cada 30 min já basta.
    Register-ScheduledTask -TaskName $tarefa -Action $acao -Trigger $aCada30 -Settings $config -Principal $quem -Description $descricao -Force | Out-Null
}

Write-Host '5/5  Rodando agora uma vez (a primeira vez lê todo o histórico e pode levar alguns minutos)...'
$antes = if (Test-Path $log) { @(Get-Content $log -Encoding utf8).Count } else { 0 }
Start-ScheduledTask -TaskName $tarefa
$limite = (Get-Date).AddMinutes(5)
do {
    Start-Sleep -Seconds 3
    $linhas = if (Test-Path $log) { @(Get-Content $log -Encoding utf8).Count } else { 0 }
    $rodando = (Get-ScheduledTask -TaskName $tarefa).State -eq 'Running'
} while (($rodando -or $linhas -le $antes) -and (Get-Date) -lt $limite)

Write-Host ''
if ($linhas -gt $antes) {
    Get-Content $log -Encoding utf8 | Select-Object -Skip $antes | ForEach-Object { Write-Host "     $_" }
} else {
    Write-Host '     Ainda rodando. O resultado vai aparecer no registro:' $log
}
Write-Host ''
Write-Host 'Pronto. O coletor roda escondido a cada 30 min enquanto o PC estiver ligado e você logado.'
