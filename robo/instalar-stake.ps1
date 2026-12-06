# Instala a leitura pelo Chrome da Stake, Duel, Weiss, Betrebels, MyStake e 1win (fases 4 e 5 do docs/monitor.md).
# Essas casas são lidas por uma extensão no SEU Chrome (a Stake barra navegador controlado por programa; a Duel tem
# antifraude que percebe robô; a Weiss entra pelo Google): quando você abre a página de apostas da casa, ela copia as
# apostas que a página já recebeu e passa para um programa deste PC, que grava no app (igual ao coletor da Cloudbet:
# casa com as fichas que você já tem, "conferir" na dúvida, avisos no Telegram).
# A extensão não faz nenhum pedido às casas: não aposta, não saca, não muda nada. A senha das casas não passa por ela.
#  1. copia o programa e a extensão para %LOCALAPPDATA%\GestaoApostas;
#  2. login do app e Telegram (os mesmos do coletor da Cloudbet; só pergunta se ainda não estiverem guardados);
#  3. registra o programa no Chrome (só a extensão "Leitor de apostas" pode chamá-lo);
#  4. tira o robô antigo da Stake (tarefa agendada, atalho e navegador próprio), se existir;
#  5. confere o login e as contas das casas no app e abre a página de extensões do Chrome para você carregar a extensão.
# Rodar de novo só atualiza os arquivos. -TrocarChaves pede o login do app de novo; -TrocarTelegram troca o bot.
# Para tirar do PC: desinstalar-stake.ps1.
param([switch]$TrocarChaves, [switch]$TrocarTelegram)

$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
$destMonitor = Join-Path $base 'monitor'
$destRobo = Join-Path $base 'robo'
$destExtensao = Join-Path $base 'extensao-stake'
$origem = Split-Path $PSScriptRoot -Parent
$hostNome = 'br.gestaoapostas.stake'
$extensaoId = 'jfjflagnjhkogndikbgfcodcfemgpdfb' # fixo pela chave pública do manifest.json da extensão

Write-Host ''
Write-Host '1/5  Copiando o programa e a extensão...'
New-Item -ItemType Directory -Force $destMonitor, $destRobo, $destExtensao | Out-Null
if ((Resolve-Path $origem).Path -ne (Resolve-Path $base).Path) {
    Copy-Item (Join-Path $origem 'monitor\*.mjs'), (Join-Path $origem 'monitor\package.json') $destMonitor -Force
    Copy-Item (Join-Path $PSScriptRoot '*.ps1') $destRobo -Force
    Copy-Item (Join-Path $PSScriptRoot 'extensao\*') $destExtensao -Recurse -Force
}
# Sobras do bot do PC e do aviso pelo GitHub (saíram em 6/dez/2026: agora é a Central no Cloudflare).
foreach ($sobra in 'bot.mjs', 'copia.mjs', 'resumo.mjs', 'firestore.mjs') { Remove-Item (Join-Path $destMonitor $sobra) -Force -ErrorAction SilentlyContinue }
foreach ($sobra in 'instalar-bot.ps1', 'desinstalar-bot.ps1') { Remove-Item (Join-Path $destRobo $sobra) -Force -ErrorAction SilentlyContinue }
# Sobras: extensão 1.x (janela "Leitura de apostas"; a 2.0 só lê quando o Lucas pede), Melbet (saiu na 2.4.3) e
# aprendizado da Marathonbet (saiu na 2.5.0: conta restrita a saques).
foreach ($sobra in 'leitura.html', 'melbet.js', 'melbet-pagina.js', 'aprender.js', 'aprender-pagina.js') {
    Remove-Item (Join-Path $destExtensao $sobra) -Force -ErrorAction SilentlyContinue
}
# O que o aprendizado guardou no PC (formato das páginas da Marathonbet e da MyStake, que já tem leitor).
foreach ($sobra in 'aprender-marathonbet.json', 'aprender-mystake.json') {
    Remove-Item (Join-Path $base $sobra) -Force -ErrorAction SilentlyContinue
}
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
if (-not (Test-Path $node)) { throw 'Node.js não encontrado. Instale a versão LTS em nodejs.org e rode de novo.' }
$versao = [int](((& $node --version) -replace '^v', '') -split '[.]')[0]
if ($versao -lt 22) { throw "O Node.js deste PC é a versão $versao; precisa da 22 ou mais nova." }

Write-Host '2/5  Login do app e Telegram (ficam só neste PC, no Gerenciador de Credenciais do Windows)...'
. (Join-Path $destRobo 'credenciais.ps1')
function Read-Escondido([string]$pergunta) {
    do { $s = Read-Host $pergunta -AsSecureString } while ($s.Length -eq 0)
    return $s
}
if ($TrocarChaves -or -not (Read-GestaoSegredo 'app')) {
    do { $email = (Read-Host '     E-mail que você usa para entrar no app').Trim() } while (-not $email)
    Save-GestaoSegredo 'app' $email (Read-Escondido '     Senha do app (não aparece na tela)')
    Write-Host '     Login do app guardado.'
} else { Write-Host '     Login do app já estava guardado.' }
. (Join-Path $destRobo 'telegram.ps1')
if ($TrocarTelegram -or -not (Read-GestaoSegredo 'telegram')) {
    if (-not (Connect-GestaoTelegram)) { Write-Host '     Avisos no Telegram desligados por enquanto (para ligar: rode de novo com -TrocarTelegram).' }
} else { Write-Host '     Telegram já estava ligado.' }

Write-Host '3/5  Registrando o programa no Chrome...'
$bat = Join-Path $base 'stake-host.bat'
$manifesto = Join-Path $base 'stake-host.json'
# O Chrome abre este .bat a cada página lida; ele só passa a conversa para o Node.
Set-Content -Path $bat -Encoding ASCII -Value "@echo off`r`n`"$node`" `"%~dp0monitor\stake.mjs`" %*`r`n"
$json = [ordered]@{
    name = $hostNome
    description = 'Gestão de Apostas: recebe as apostas das casas lidas pela extensão e grava no app'
    path = $bat
    type = 'stdio'
    allowed_origins = @("chrome-extension://$extensaoId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($manifesto, $json, (New-Object Text.UTF8Encoding $false))
foreach ($chave in "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostNome", "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostNome") {
    New-Item -Path $chave -Value $manifesto -Force | Out-Null
}

Write-Host '4/5  Tirando o robô antigo da Stake (se existir)...'
$tirou = 0
try { Unregister-ScheduledTask -TaskName 'GestaoApostas - Robo' -Confirm:$false -ErrorAction Stop; $tirou++ } catch { }
$atalho = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Entrar na Stake.lnk'
foreach ($item in @($atalho) + (@('navegador', 'node_modules', 'capturas', 'package.json', 'package-lock.json', 'navegador.trava', 'robo.log', 'robo.log.antigo') | ForEach-Object { Join-Path $base $_ }) +
        (@('instalar-robo.ps1', 'rodar-robo.ps1', 'entrar-stake.ps1', 'desinstalar-robo.ps1') | ForEach-Object { Join-Path $destRobo $_ }) +
        (@('navegador.mjs', 'guarda.mjs') | ForEach-Object { Join-Path $destMonitor $_ })) {
    if (Test-Path $item) { Remove-Item $item -Recurse -Force; $tirou++ }
}
Write-Host ($(if ($tirou) { '     Robô antigo removido.' } else { '     Nada para tirar.' }))

Write-Host '5/5  Conferindo o login e as contas das casas no app...'
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
& $node (Join-Path $destMonitor 'stake.mjs') --testar
$testeOk = $LASTEXITCODE -eq 0

$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
Set-Clipboard -Value $destExtensao
Write-Host ''
Write-Host 'Agora, no Chrome (só na primeira vez):' -ForegroundColor Cyan
Write-Host '  1. Na página de extensões que vai abrir, ligue "Modo do desenvolvedor" (canto superior direito).'
Write-Host '  2. Clique em "Carregar sem compactação" e escolha a pasta abaixo (o caminho já está copiado:'
Write-Host '     cole com Ctrl+V na barra de endereço da janela e aperte Enter, depois "Selecionar pasta"):'
Write-Host "     $destExtensao" -ForegroundColor Yellow
Write-Host '  3. Fixe a extensão na barra: ícone de quebra-cabeça → alfinete ao lado de "Leitor de apostas".'
Write-Host '  Se a extensão já estava carregada, só clique no botão de recarregar (seta redonda) dela.'
Write-Host ''
Write-Host 'A extensão só lê quando você pede: quando você abre Minhas apostas de uma casa, ou no botão'
Write-Host '"Ler todas as casas agora" (abre as casas numa aba no fundo que fecha sozinha no fim).'
Write-Host 'Para ler na hora: ícone da extensão → "Ler todas as casas agora".'
Write-Host 'Na primeira vez de cada casa ela só mostra uma simulação (o ícone fica com "?"); confira e clique em'
Write-Host '"Está certo: gravar no app". Se o ícone mostrar "!", abra a extensão para ver o que houve (ex.: falta entrar na casa).'
if ($chrome) { Start-Process $chrome 'chrome://extensions' } else { Write-Host 'Abra o Chrome e digite chrome://extensions na barra de endereço.' }
if (-not $testeOk) { Write-Host ''; Write-Host 'Atenção: a conferência acima falhou. Resolva o que ela pediu e rode o instalador de novo.' -ForegroundColor Yellow }
