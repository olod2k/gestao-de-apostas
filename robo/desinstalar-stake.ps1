# Tira a leitura pelo Chrome (Stake, Duel e Weiss) deste PC: o registro do programa no Chrome, o programa e a cópia da
# extensão. Tire também a extensão no Chrome (chrome://extensions → "Gestão de Apostas - Leitor de apostas" → Remover).
# O login do app e o Telegram só saem se o coletor da Cloudbet também não estiver instalado.
# As apostas que já foram para o app continuam lá.
. (Join-Path $PSScriptRoot 'credenciais.ps1')
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
$hostNome = 'br.gestaoapostas.stake'
foreach ($chave in "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostNome", "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostNome") {
    if (Test-Path $chave) { Remove-Item $chave -Force }
}
Set-Location $env:USERPROFILE
$cloudbet = $null
try { $cloudbet = Get-ScheduledTask -TaskName 'GestaoApostas - Coletor Cloudbet' -ErrorAction Stop } catch { }
if ($cloudbet) {
    foreach ($nome in 'extensao-stake', 'stake-host.bat', 'stake-host.json', 'stake.log', 'stake.log.antigo', 'stake.trava', 'avisos-stake.json',
            'duel.trava', 'avisos-duel.json', 'weiss.trava', 'avisos-weiss.json') {
        $p = Join-Path $base $nome
        if (Test-Path $p) { Remove-Item $p -Recurse -Force }
    }
    Write-Host 'Leitura pelo Chrome (Stake, Duel e Weiss) removida deste PC (o coletor da Cloudbet continua).'
} else {
    Remove-GestaoSegredo 'app'
    Remove-GestaoSegredo 'telegram'
    if (Test-Path $base) { Remove-Item $base -Recurse -Force }
    Write-Host 'Leitura pelo Chrome (Stake, Duel e Weiss) removida deste PC.'
}
Write-Host 'Falta tirar a extensão no Chrome: chrome://extensions → "Gestão de Apostas - Leitor de apostas" → Remover.'
