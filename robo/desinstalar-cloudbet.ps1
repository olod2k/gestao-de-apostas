# Tira o coletor da Cloudbet deste PC: a tarefa agendada, a chave da Cloudbet e os arquivos dele.
# Se a leitura da Stake pelo Chrome estiver instalada, o login do app, o Telegram e a pasta %LOCALAPPDATA%\GestaoApostas
# ficam (ela usa); senão sai tudo. As apostas que ele já levou para o app continuam lá.
. (Join-Path $PSScriptRoot 'credenciais.ps1')
try { Unregister-ScheduledTask -TaskName 'GestaoApostas - Coletor Cloudbet' -Confirm:$false -ErrorAction Stop } catch { }
Remove-GestaoSegredo 'cloudbet'
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
Set-Location $env:USERPROFILE
if (Test-Path 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\br.gestaoapostas.stake') {
    foreach ($nome in 'cloudbet.log', 'cloudbet.log.antigo', 'avisos-cloudbet.json') {
        $p = Join-Path $base $nome
        if (Test-Path $p) { Remove-Item $p -Force }
    }
    Write-Host 'Coletor da Cloudbet removido deste PC (a leitura da Stake continua).'
} else {
    Remove-GestaoSegredo 'app'
    Remove-GestaoSegredo 'telegram'
    if (Test-Path $base) { Remove-Item $base -Recurse -Force }
    Write-Host 'Coletor da Cloudbet removido deste PC.'
}
