# Tira o coletor da Cloudbet deste PC: a tarefa agendada, a chave da Cloudbet e os arquivos dele.
# Se a leitura pelo Chrome, o coletor da 4casters ou a Central no Cloudflare estiverem instalados, o login do app, o Telegram e a pasta
# %LOCALAPPDATA%\GestaoApostas ficam (eles usam); senão sai tudo. As apostas que ele já levou para o app continuam lá.
. (Join-Path $PSScriptRoot 'credenciais.ps1')
try { Unregister-ScheduledTask -TaskName 'GestaoApostas - Coletor Cloudbet' -Confirm:$false -ErrorAction Stop } catch { }
Remove-GestaoSegredo 'cloudbet'
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
Set-Location $env:USERPROFILE
$quatro = $null
try { $quatro = Get-ScheduledTask -TaskName 'GestaoApostas - Coletor 4casters' -ErrorAction SilentlyContinue } catch { }
if ($quatro -or (Test-Path (Join-Path $base 'central.json')) -or (Test-Path 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\br.gestaoapostas.stake')) {
    foreach ($nome in 'cloudbet.log', 'cloudbet.log.antigo', 'avisos-cloudbet.json') {
        $p = Join-Path $base $nome
        if (Test-Path $p) { Remove-Item $p -Force }
    }
    Write-Host 'Coletor da Cloudbet removido deste PC (os outros coletores continuam).'
} else {
    Remove-GestaoSegredo 'app'
    Remove-GestaoSegredo 'telegram'
    if (Test-Path $base) { Remove-Item $base -Recurse -Force }
    Write-Host 'Coletor da Cloudbet removido deste PC.'
}
