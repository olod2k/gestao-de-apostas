# Tira o bot do Telegram (/historico) deste PC: a tarefa agendada, o comando no menu do Telegram e os arquivos dele.
# Se algum coletor (Cloudbet, 4casters) ou a leitura pelo Chrome estiver instalado, o login do app, o Telegram e a
# pasta %LOCALAPPDATA%\GestaoApostas ficam (eles usam); senão sai tudo. Os avisos dos coletores continuam chegando.
. (Join-Path $PSScriptRoot 'credenciais.ps1')
. (Join-Path $PSScriptRoot 'telegram.ps1')
Stop-GestaoBot
try { Unregister-ScheduledTask -TaskName 'GestaoApostas - Bot do Telegram' -Confirm:$false -ErrorAction Stop } catch { }
# Tira o /historico do menu "/" da sua conversa com o bot.
$telegram = Read-GestaoSegredo 'telegram'
if ($telegram) {
    try { $null = Invoke-GestaoTelegram $telegram.Segredo 'deleteMyCommands' @{ scope = @{ type = 'chat'; chat_id = $telegram.Usuario } } } catch { }
}
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
Set-Location $env:USERPROFILE
$outros = $null
try { $outros = Get-ScheduledTask -TaskName 'GestaoApostas - Coletor Cloudbet', 'GestaoApostas - Coletor 4casters' -ErrorAction SilentlyContinue } catch { }
if ($outros -or (Test-Path 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\br.gestaoapostas.stake')) {
    foreach ($nome in 'bot.log', 'bot.log.antigo', 'bot.trava', 'fichas-bot.json', 'fichas-bot.json.novo') {
        $p = Join-Path $base $nome
        if (Test-Path $p) { Remove-Item $p -Force }
    }
    Write-Host 'Bot do Telegram removido deste PC (os coletores continuam, e os avisos deles também).'
} else {
    Remove-GestaoSegredo 'app'
    Remove-GestaoSegredo 'telegram'
    if (Test-Path $base) { Remove-Item $base -Recurse -Force }
    Write-Host 'Bot do Telegram removido deste PC.'
}
