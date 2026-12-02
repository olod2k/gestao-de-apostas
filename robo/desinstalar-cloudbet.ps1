# Tira o coletor da Cloudbet deste PC: a tarefa agendada, as chaves guardadas e a pasta %LOCALAPPDATA%\GestaoApostas.
# As apostas que ele já levou para o app continuam lá.
. (Join-Path $PSScriptRoot 'credenciais.ps1')
try { Unregister-ScheduledTask -TaskName 'GestaoApostas - Coletor Cloudbet' -Confirm:$false -ErrorAction Stop } catch { }
Remove-GestaoSegredo 'cloudbet'
Remove-GestaoSegredo 'app'
Remove-GestaoSegredo 'telegram'
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
Set-Location $env:USERPROFILE
if (Test-Path $base) { Remove-Item $base -Recurse -Force }
Write-Host 'Coletor da Cloudbet removido deste PC.'
