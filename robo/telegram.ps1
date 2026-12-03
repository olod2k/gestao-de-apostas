# Liga os avisos do monitor no Telegram (fase 3 do docs/monitor.md). Usado pelos instaladores (Cloudbet, Stake, 4casters, bot).
# Pede o token do bot (criado no @BotFather), acha o número do seu chat quando você manda uma mensagem ao bot,
# manda uma mensagem de teste e guarda token e chat no Gerenciador de Credenciais do Windows ("GestaoApostas/telegram":
# usuário = número do chat, senha = token). O token não aparece na tela e não vai para arquivo nenhum.
# Precisa do credenciais.ps1 já carregado.

function ConvertFrom-GestaoSegura([securestring]$Segura) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Segura)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

# Chama a API do bot. Erros viram uma exceção sem detalhes (a mensagem original poderia trazer o endereço, com o token).
function Invoke-GestaoTelegram([string]$Token, [string]$Metodo, [hashtable]$Corpo = @{}, [int]$Espera = 0) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Corpo | ConvertTo-Json -Compress -Depth 5))
    try {
        $r = Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$Token/$Metodo" `
            -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec ($Espera + 20)
    } catch { throw 'O Telegram recusou ou não respondeu.' }
    if (-not $r.ok) { throw 'O Telegram recusou.' }
    return $r.result
}

# Bot do /historico (instalar-bot.ps1): fica lendo o bot o tempo todo. Enquanto o instalador procura o seu chat,
# ele precisa estar parado (dois programas lendo o mesmo bot brigam pelas mensagens).
$script:GestaoBotTarefa = 'GestaoApostas - Bot do Telegram'
function Stop-GestaoBot {
    try { Stop-ScheduledTask -TaskName $script:GestaoBotTarefa -ErrorAction Stop } catch { }
    # A tarefa abre o Node por dentro do conhost; o número do processo fica na trava do bot.
    $trava = Join-Path (Join-Path $env:LOCALAPPDATA 'GestaoApostas') 'bot.trava'
    if (Test-Path $trava) {
        try {
            $d = Get-Content $trava -Raw | ConvertFrom-Json
            $p = Get-Process -Id ([int]$d.pid) -ErrorAction Stop
            if ($p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force -ErrorAction Stop }
        } catch { }
        Remove-Item $trava -Force -ErrorAction SilentlyContinue
    }
}
function Start-GestaoBot {
    try { Start-ScheduledTask -TaskName $script:GestaoBotTarefa -ErrorAction Stop } catch { }
}

# Devolve $true quando ficou ligado. Para o bot do /historico durante a procura e religa no fim.
function Connect-GestaoTelegram {
    Stop-GestaoBot
    try { return (Connect-GestaoTelegramAgora) } finally { Start-GestaoBot }
}

function Connect-GestaoTelegramAgora {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    while ($true) {
        $s = Read-Host '     Cole o token do bot do Telegram (não aparece na tela; só Enter pula os avisos)' -AsSecureString
        if ($s.Length -eq 0) { return $false }
        $token = ConvertFrom-GestaoSegura $s
        try { $bot = Invoke-GestaoTelegram $token 'getMe'; break }
        catch { Write-Host '     O Telegram não aceitou esse token. Copie de novo a mensagem do @BotFather (a parte depois de "Use this token") e cole.' }
    }
    Write-Host "     Bot @$($bot.username) encontrado."
    Write-Host "     Abra a conversa com ele no Telegram (https://t.me/$($bot.username)) e mande um 'oi'."
    Write-Host '     Se você já tocou em Começar, ele acha a mensagem na hora. Esperando até 3 minutos...'

    $offset = 0; $chat = $null; $limite = (Get-Date).AddMinutes(3)
    while (-not $chat -and (Get-Date) -lt $limite) {
        try { $updates = @(Invoke-GestaoTelegram $token 'getUpdates' @{ offset = $offset; timeout = 20; allowed_updates = @('message') } 20) }
        catch { Start-Sleep -Seconds 3; continue }
        foreach ($u in $updates) {
            $offset = [long]$u.update_id + 1
            $m = $u.message
            if ($chat -or -not $m -or $m.chat.type -ne 'private') { continue }
            # Confere quem mandou: o bot é novo, mas qualquer pessoa que achar o nome dele pode escrever.
            $quem = (@($m.from.first_name, $m.from.last_name) | Where-Object { $_ }) -join ' '
            if ($m.from.username) { $quem += " (@$($m.from.username))" }
            $resposta = Read-Host "     Chegou mensagem de $quem. É você? (S/N)"
            if ($resposta -match '^\s*[sS]') { $chat = [string]$m.chat.id }
        }
    }
    # Marca as mensagens como lidas, para não aparecerem de novo numa próxima instalação.
    if ($offset) { try { $null = Invoke-GestaoTelegram $token 'getUpdates' @{ offset = $offset; timeout = 0 } } catch { } }
    if (-not $chat) { Write-Host '     Nenhuma mensagem sua chegou ao bot.'; return $false }

    try {
        $null = Invoke-GestaoTelegram $token 'sendMessage' @{ chat_id = $chat; text = 'Gestão de Apostas: avisos ligados. Os avisos do monitor vão chegar nesta conversa.' }
    } catch {
        Write-Host '     O bot não conseguiu mandar a mensagem de teste.'
        return $false
    }
    Save-GestaoSegredo 'telegram' $chat (ConvertTo-SecureString $token -AsPlainText -Force)
    Write-Host '     Telegram ligado: confira a mensagem de teste no Telegram.'
    Write-Host "     Número do seu chat: $chat   <- vai no segredo TELEGRAM_CHAT_ID do GitHub"
    return $true
}
