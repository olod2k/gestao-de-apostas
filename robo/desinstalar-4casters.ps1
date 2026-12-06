# Tira o coletor da 4casters deste PC: a tarefa agendada, a chave da 4casters e os arquivos dele.
# Se o coletor da Cloudbet, a leitura pelo Chrome ou a Central no Cloudflare estiverem instalados, o login do app, o Telegram e a pasta
# %LOCALAPPDATA%\GestaoApostas ficam (eles usam); senão sai tudo. As apostas que já foram para o app continuam lá.
# A chave continua valendo na 4casters: para cancelá-la, apague em 4casters.io → My Account → Security → API Keys.
. (Join-Path $PSScriptRoot 'credenciais.ps1')
try { Unregister-ScheduledTask -TaskName 'GestaoApostas - Coletor 4casters' -Confirm:$false -ErrorAction Stop } catch { }
Remove-GestaoSegredo '4casters'
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
Set-Location $env:USERPROFILE
$cloudbet = $null
try { $cloudbet = Get-ScheduledTask -TaskName 'GestaoApostas - Coletor Cloudbet' -ErrorAction SilentlyContinue } catch { }
if ($cloudbet -or (Test-Path (Join-Path $base 'central.json')) -or (Test-Path 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\br.gestaoapostas.stake')) {
    foreach ($nome in '4casters.log', '4casters.log.antigo', 'avisos-4casters.json') {
        $p = Join-Path $base $nome
        if (Test-Path $p) { Remove-Item $p -Force }
    }
    Write-Host 'Coletor da 4casters removido deste PC (os outros coletores continuam).'
} else {
    Remove-GestaoSegredo 'app'
    Remove-GestaoSegredo 'telegram'
    if (Test-Path $base) { Remove-Item $base -Recurse -Force }
    Write-Host 'Coletor da 4casters removido deste PC.'
}
Write-Host 'Para cancelar a chave na casa: 4casters.io → My Account → Security → API Keys.'
