# Tira a leitura pelo Chrome (Stake, Duel, Weiss, Betrebels e MyStake) deste PC: o registro do programa no Chrome, o
# programa e a cópia da extensão. Tire também a extensão no Chrome (chrome://extensions → "Gestão de Apostas - Leitor de
# apostas" → Remover).
# O login do app e o Telegram só saem se os coletores da Cloudbet e da 4casters e a Central no Cloudflare também não estiverem
# instalados (o instalar-central.ps1 usa os dois para atualizar a Central).
# As apostas que já foram para o app continuam lá.
. (Join-Path $PSScriptRoot 'credenciais.ps1')
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
$hostNome = 'br.gestaoapostas.stake'
foreach ($chave in "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostNome", "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostNome") {
    if (Test-Path $chave) { Remove-Item $chave -Force }
}
Set-Location $env:USERPROFILE
$outros = $null
try { $outros = Get-ScheduledTask -TaskName 'GestaoApostas - Coletor Cloudbet', 'GestaoApostas - Coletor 4casters' -ErrorAction SilentlyContinue } catch { }
if ($outros -or (Test-Path (Join-Path $base 'central.json'))) {
    foreach ($nome in 'extensao-stake', 'stake-host.bat', 'stake-host.json', 'stake.log', 'stake.log.antigo', 'stake.trava', 'avisos-stake.json',
            'duel.trava', 'avisos-duel.json', 'weiss.trava', 'avisos-weiss.json', 'betrebels.trava', 'avisos-betrebels.json',
            'mystake.trava', 'avisos-mystake.json', 'melbet.trava', 'avisos-melbet.json', 'onewin.trava', 'avisos-onewin.json',
            'cache-stake.json', 'cache-duel.json', 'cache-weiss.json', 'cache-betrebels.json', 'cache-melbet.json', 'cache-mystake.json', 'cache-onewin.json') {
        $p = Join-Path $base $nome
        if (Test-Path $p) { Remove-Item $p -Recurse -Force }
    }
    Write-Host 'Leitura pelo Chrome removida deste PC (os coletores e a Central continuam, se instalados).'
} else {
    Remove-GestaoSegredo 'app'
    Remove-GestaoSegredo 'telegram'
    if (Test-Path $base) { Remove-Item $base -Recurse -Force }
    Write-Host 'Leitura pelo Chrome removida deste PC.'
}
Write-Host 'Falta tirar a extensão no Chrome: chrome://extensions → "Gestão de Apostas - Leitor de apostas" → Remover.'
