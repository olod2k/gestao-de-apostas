# Liga o bot do Telegram neste PC: os comandos /historico (resumo das apostas por período, com botões) e /abertas
# (apostas em aberto e o total em jogo).
#  1. copia o programa para %LOCALAPPDATA%\GestaoApostas;
#  2. usa o login do app e o Telegram já guardados pelos outros instaladores (só pergunta se faltarem);
#  3. cria a tarefa "GestaoApostas - Bot do Telegram" no Agendador de Tarefas: escondida, ao entrar no Windows e
#     conferida a cada 5 min (se o bot tiver caído, liga de novo), só enquanto você está logado;
#  4. liga o bot e mostra o resultado.
# O bot só responde ao seu chat do Telegram e só lê o app (não grava nada). Com o PC desligado, ele não responde.
# Rodar de novo só atualiza os arquivos. -TrocarTelegram liga outro bot. Para tirar: desinstalar-bot.ps1.
param([switch]$TrocarTelegram)

$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
$destMonitor = Join-Path $base 'monitor'
$destRobo = Join-Path $base 'robo'
$log = Join-Path $base 'bot.log'
$tarefa = 'GestaoApostas - Bot do Telegram'
$origem = Split-Path $PSScriptRoot -Parent

Write-Host ''
Write-Host '1/4  Copiando o programa...'
New-Item -ItemType Directory -Force $destMonitor, $destRobo | Out-Null
. (Join-Path $PSScriptRoot 'telegram.ps1')
Stop-GestaoBot # o bot antigo para enquanto os arquivos são trocados
if ((Resolve-Path $origem).Path -ne (Resolve-Path $base).Path) {
    Copy-Item (Join-Path $origem 'monitor\*.mjs'), (Join-Path $origem 'monitor\package.json') $destMonitor -Force
    Copy-Item (Join-Path $PSScriptRoot '*.ps1') $destRobo -Force
}
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
if (-not (Test-Path $node)) { throw 'Node.js não encontrado. Instale a versão LTS em nodejs.org e rode de novo.' }
$versao = [int](((& $node --version) -replace '^v', '') -split '[.]')[0]
if ($versao -lt 22) { throw "O Node.js deste PC é a versão $versao; precisa da 22 ou mais nova." }

Write-Host '2/4  Chaves (ficam só neste PC, no Gerenciador de Credenciais do Windows)...'
. (Join-Path $destRobo 'credenciais.ps1')
. (Join-Path $destRobo 'telegram.ps1')
function Read-Escondido([string]$pergunta) {
    do { $s = Read-Host $pergunta -AsSecureString } while ($s.Length -eq 0)
    return $s
}
if (-not (Read-GestaoSegredo 'app')) {
    do { $email = (Read-Host '     E-mail que você usa para entrar no app').Trim() } while (-not $email)
    Save-GestaoSegredo 'app' $email (Read-Escondido '     Senha do app (não aparece na tela)')
    Write-Host '     Login do app guardado.'
} else { Write-Host '     Login do app já estava guardado.' }
if ($TrocarTelegram -or -not (Read-GestaoSegredo 'telegram')) {
    if (-not (Connect-GestaoTelegram)) {
        Write-Host ''
        Write-Host 'Sem o Telegram ligado o bot não tem como responder. Rode este instalador de novo quando quiser.' -ForegroundColor Yellow
        return
    }
} else { Write-Host '     Telegram já estava ligado.' }

Write-Host '3/4  Agendando o bot...'
$usuario = [Security.Principal.WindowsIdentity]::GetCurrent().Name
# conhost --headless: roda sem abrir janela. O Node lê as chaves do cofre sozinho (robo\segredos.ps1).
$acao = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32\conhost.exe') `
    -Argument "--headless `"$node`" `"$(Join-Path $destMonitor 'bot.mjs')`"" -WorkingDirectory $base
$aCada5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
$aoEntrar = New-ScheduledTaskTrigger -AtLogOn -User $usuario
# Sem limite de tempo (o bot fica ligado); se já estiver rodando, a conferência de 5 em 5 min não abre outro.
$config = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan) -MultipleInstances IgnoreNew
$quem = New-ScheduledTaskPrincipal -UserId $usuario -LogonType Interactive -RunLevel Limited
$descricao = 'Gestão de Apostas: responde o /historico e o /abertas no Telegram (só para o seu chat; só lê o app). Registro: %LOCALAPPDATA%\GestaoApostas\bot.log'
try {
    Register-ScheduledTask -TaskName $tarefa -Action $acao -Trigger $aCada5, $aoEntrar -Settings $config -Principal $quem -Description $descricao -Force | Out-Null
} catch {
    # Alguns Windows só deixam criar o gatilho "ao entrar" como administrador; a conferência de 5 em 5 min já liga.
    Register-ScheduledTask -TaskName $tarefa -Action $acao -Trigger $aCada5 -Settings $config -Principal $quem -Description $descricao -Force | Out-Null
}

Write-Host '4/4  Ligando o bot...'
$antes = if (Test-Path $log) { @(Get-Content $log -Encoding utf8).Count } else { 0 }
Start-GestaoBot
$limite = (Get-Date).AddSeconds(60)
do {
    Start-Sleep -Seconds 2
    $linhas = if (Test-Path $log) { @(Get-Content $log -Encoding utf8).Count } else { 0 }
} while ($linhas -le $antes -and (Get-Date) -lt $limite)

Write-Host ''
if ($linhas -gt $antes) {
    Get-Content $log -Encoding utf8 | Select-Object -Skip $antes | ForEach-Object { Write-Host "     $_" }
} else {
    Write-Host '     O bot ainda não respondeu. Confira daqui a pouco o registro:' $log
}
Write-Host ''
Write-Host 'Pronto. Mande /historico (ou /abertas) para o seu bot no Telegram e toque num dos botões.'
Write-Host 'O bot responde enquanto o PC estiver ligado e você logado no Windows.'
