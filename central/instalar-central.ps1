# Instala (ou atualiza) a Central no Cloudflare: o bot do Telegram que responde com o PC desligado, o aviso de coletor
# parado, o relatório semanal de saldo e o resumo do dia (desligado). Ver docs/monitor.md, "Central no Cloudflare".
#
# Roda da pasta do repositório (precisa do Node.js 22 ou mais novo):
#   powershell -ExecutionPolicy Bypass -File central\instalar-central.ps1
#
#  1. instala o wrangler (programa do Cloudflare) só nesta pasta;
#  2. entra na sua conta do Cloudflare (abre o navegador; conta grátis, sem cartão);
#  3. cria o espaço de dados da Central (KV) e publica o Worker;
#  4. publica os índices do Firestore que o "Tudo" do /historico usa (só acrescenta; nunca apaga índice);
#  5. guarda os segredos no Cloudflare SEM mostrar nada na tela: o token do bot, o seu chat, uma chave secreta nova
#     (para o Telegram e para este instalador) e o token de renovação do login do app (tirado do e-mail e da senha que
#     já estão no Gerenciador de Credenciais; a senha não vai para o Cloudflare);
#  6. liga o bot no Worker (webhook) e manda "Central no Cloudflare ligada" no Telegram.
#
# MODO DE TESTE (o padrão): usa um SEGUNDO bot, só de teste (criado no @BotFather), para não brigar com o bot do PC.
# Os botões de saldo só simulam e as mensagens agendadas chegam com "🧪 Teste da Central".
#
# Outras opções:
#   -Producao        passa para o bot de verdade (o mesmo dos avisos). Antes, o bot do PC precisa ter sido desligado.
#   -Teste           volta para o bot de teste.
#   -TrocarBot       pede de novo o token do bot de teste.
#   -TrocarLogin     pega um token de renovação novo (ex.: depois de trocar a senha do app).
#   -SoAtualizar     só publica o código novo (não mexe em segredos nem no webhook).
#   -Estado          mostra a situação (webhook, login, modo, agendamentos), sem mudar nada.
#   -Rodar <tarefa>  roda agora um agendamento: parado, semanal ou resumo (para testar).
#   -Desligar        tira o webhook (o bot para de responder pela Central; volta atrás com instalar-bot.ps1 do PC).
param([switch]$Producao, [switch]$Teste, [switch]$TrocarBot, [switch]$TrocarLogin, [switch]$SoAtualizar, [switch]$Estado,
    [ValidateSet('parado', 'semanal', 'resumo')][string]$Rodar, [switch]$Desligar)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
# O wrangler escreve em UTF-8; sem isto o PowerShell 5.1 lê como outra codificação e os símbolos viram "Ôøà".
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
$central = $PSScriptRoot
$robo = Join-Path (Split-Path $central -Parent) 'robo'
$base = Join-Path $env:LOCALAPPDATA 'GestaoApostas'
$arquivo = Join-Path $base 'central.json' # endereço do Worker e modo (nada secreto)
$tarefaBotPc = 'GestaoApostas - Bot do Telegram'
. (Join-Path $robo 'credenciais.ps1')
. (Join-Path $robo 'telegram.ps1')

$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
if (-not (Test-Path $node)) { throw 'Node.js não encontrado. Instale a versão LTS em nodejs.org e rode de novo.' }
$versao = [int](((& $node --version) -replace '^v', '') -split '[.]')[0]
if ($versao -lt 22) { throw "O Node.js deste PC é a versão $versao; precisa da 22 ou mais nova." }
$wrangler = Join-Path $central 'node_modules\wrangler\bin\wrangler.js'

# Linha da saída de um programa (o PowerShell 5.1 embrulha cada linha de erro; linha vazia vira o nome do tipo).
function ConvertTo-Linha($x) {
    if ($x -is [Management.Automation.ErrorRecord]) { return [string]$x.Exception.Message }
    return [string]$x
}

# Roda o wrangler. -Capturar devolve o texto (sem perguntas); sem ele, o wrangler usa esta janela de verdade (para
# poder perguntar, como no login), por isso vai pelo Start-Process e não pelo "&" (que desvia a saída).
function Invoke-Wrangler([string[]]$Argumentos, [switch]$Capturar, [string]$Entrada) {
    $antes = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    Push-Location $central
    try {
        if ($Entrada) {
            $OutputEncoding = New-Object Text.UTF8Encoding $false
            $texto = ($Entrada | & $node $wrangler @Argumentos 2>&1 | ForEach-Object { ConvertTo-Linha $_ }) -join "`n"
            $codigo = $LASTEXITCODE
        } elseif ($Capturar) {
            $texto = (& $node $wrangler @Argumentos 2>&1 | ForEach-Object { ConvertTo-Linha $_ }) -join "`n"
            $codigo = $LASTEXITCODE
        } else {
            $p = Start-Process -FilePath $node -ArgumentList (@("`"$wrangler`"") + $Argumentos) -WorkingDirectory $central -NoNewWindow -Wait -PassThru
            $texto = ''; $codigo = $p.ExitCode
        }
        return @{ Codigo = $codigo; Texto = $texto }
    } finally { Pop-Location; $ErrorActionPreference = $antes }
}

function Read-Config {
    if (Test-Path $arquivo) { return (Get-Content $arquivo -Raw -Encoding UTF8 | ConvertFrom-Json) }
    return $null
}
function Save-Config($url, $modo, $bot) {
    New-Item -ItemType Directory -Force $base | Out-Null
    [IO.File]::WriteAllText($arquivo, (@{ url = $url; modo = $modo; bot = $bot } | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
}

# Chama uma rota /admin do Worker com a chave secreta (do Gerenciador de Credenciais).
function Invoke-Central([string]$Url, [string]$Rota, [hashtable]$Corpo = @{}) {
    $chave = Read-GestaoSegredo 'central'
    if (-not $chave) { throw 'A chave da Central não está neste PC. Rode o instalador sem opções primeiro.' }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Corpo | ConvertTo-Json -Compress))
    $max = 12
    for ($i = 1; $i -le $max; $i++) {
        try {
            return Invoke-RestMethod -Method Post -Uri "$Url/admin/$Rota" -Headers @{ 'x-central-chave' = $chave.Segredo } `
                -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 60
        } catch {
            $msg = $_.ErrorDetails.Message
            $codigo = 0; try { $codigo = [int]$_.Exception.Response.StatusCode } catch { }
            # Logo depois de publicar, o Cloudflare pode levar alguns segundos para usar o código e os segredos novos,
            # e um endereço *.workers.dev recém-criado pode levar um ou dois minutos para entrar no ar.
            if ($i -lt $max -and ($codigo -eq 0 -or $codigo -eq 401 -or $codigo -ge 500)) {
                if ($i -eq 2) { Write-Host '     Esperando o endereço da Central ficar no ar (pode levar até 2 minutos)...' }
                Start-Sleep -Seconds 10; continue
            }
            if ($msg) { try { $j = $msg | ConvertFrom-Json; if ($j.erro) { throw "A Central respondeu: $($j.erro)" } } catch [System.ArgumentException] { } }
            throw "A Central não respondeu (HTTP $codigo)."
        }
    }
}

function Show-Estado($r) {
    Write-Host ''
    Write-Host "     Modo: $(if ($r.config.modo -eq 'producao') { 'produção' } else { 'teste' })"
    Write-Host "     Resumo do dia às 23h: $(if ($r.config.resumoDiario) { 'ligado' } else { 'desligado' })"
    Write-Host "     Login do app: $($r.login)"
    Write-Host "     Webhook: $($r.webhook.url) (pendentes: $($r.webhook.pendentes))"
    if ($r.webhook.ultimoErro) { Write-Host "     Último erro do Telegram: $($r.webhook.ultimoErro) em $($r.webhook.ultimoErroEm)" -ForegroundColor Yellow }
}

$cfg = Read-Config

# ---- Só consultar ou rodar algo no Worker que já existe ----
if ($Estado -or $Rodar -or $Desligar) {
    if (-not $cfg -or -not $cfg.url) { throw 'A Central ainda não foi instalada neste PC. Rode o instalador sem opções primeiro.' }
    if ($Estado) { Show-Estado (Invoke-Central $cfg.url 'estado'); return }
    if ($Rodar) {
        Write-Host "Rodando '$Rodar' na Central agora..."
        $r = Invoke-Central $cfg.url 'rodar' @{ tarefa = $Rodar }
        Write-Host "     $($r.resultado). Confira o Telegram."
        return
    }
    Write-Host 'Tirando o webhook (o bot para de responder pela Central)...'
    $null = Invoke-Central $cfg.url 'desligar'
    Write-Host '     Pronto. Para o bot do PC voltar a responder: instalar-bot.ps1 (pasta robo).'
    return
}

$modo = if ($Producao) { 'producao' } elseif ($Teste) { 'teste' } elseif ($cfg -and $cfg.modo) { $cfg.modo } else { 'teste' }
if ($modo -eq 'producao' -and (Get-ScheduledTask -TaskName $tarefaBotPc -ErrorAction SilentlyContinue)) {
    Write-Host ''
    Write-Host 'O bot do PC ainda está instalado. Ele e a Central não podem ler o mesmo bot ao mesmo tempo.' -ForegroundColor Yellow
    Write-Host 'Primeiro desligue o bot do PC:'
    Write-Host "   powershell -ExecutionPolicy Bypass -File `"$base\robo\desinstalar-bot.ps1`""
    Write-Host 'e depois rode este instalador de novo com -Producao.'
    return
}

Write-Host ''
Write-Host '1/6  Instalando o wrangler (programa do Cloudflare) nesta pasta...'
if (-not (Test-Path $wrangler) -or $SoAtualizar) {
    Push-Location $central
    try {
        $antes = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        & npm.cmd ci --no-audit --no-fund --loglevel=error
        $ok = $LASTEXITCODE -eq 0
        $ErrorActionPreference = $antes
    } finally { Pop-Location }
    if (-not $ok -or -not (Test-Path $wrangler)) { throw 'A instalação do wrangler falhou (veja a mensagem acima).' }
} else { Write-Host '     Já estava instalado.' }

Write-Host '2/6  Conta do Cloudflare...'
$quem = Invoke-Wrangler @('whoami') -Capturar
if ($quem.Codigo -ne 0 -or $quem.Texto -match 'not authenticated|não autenticado|wrangler login') {
    Write-Host '     O navegador vai abrir: entre na sua conta do Cloudflare (ou crie uma grátis) e clique em "Allow".'
    $r = Invoke-Wrangler @('login')
    if ($r.Codigo -ne 0) { throw 'Não consegui entrar no Cloudflare. Rode de novo.' }
} else { Write-Host '     Conta do Cloudflare conectada.' }

Write-Host '3/6  Espaço de dados (KV) e publicação do Worker...'
$toml = Join-Path $central 'wrangler.toml'
$conteudo = [IO.File]::ReadAllText($toml)
if ($conteudo -match 'id = "PREENCHER_PELO_INSTALADOR"') {
    $lista = Invoke-Wrangler @('kv', 'namespace', 'list') -Capturar
    $json = $lista.Texto.Substring([Math]::Max(0, $lista.Texto.IndexOf('[')))
    $kv = @($json | ConvertFrom-Json) | Where-Object { $_.title -eq 'gestao-apostas-central' } | Select-Object -First 1
    if (-not $kv) {
        $r = Invoke-Wrangler @('kv', 'namespace', 'create', 'gestao-apostas-central') -Capturar
        if ($r.Codigo -ne 0) { Write-Host $r.Texto; throw 'Não consegui criar o espaço de dados (KV).' }
        $lista = Invoke-Wrangler @('kv', 'namespace', 'list') -Capturar
        $json = $lista.Texto.Substring([Math]::Max(0, $lista.Texto.IndexOf('[')))
        $kv = @($json | ConvertFrom-Json) | Where-Object { $_.title -eq 'gestao-apostas-central' } | Select-Object -First 1
    }
    if (-not $kv) { throw 'Não achei o espaço de dados (KV) da Central.' }
    $conteudo = $conteudo -replace 'id = "PREENCHER_PELO_INSTALADOR"', ('id = "' + $kv.id + '"')
    [IO.File]::WriteAllText($toml, $conteudo, (New-Object Text.UTF8Encoding $false))
    Write-Host '     Espaço de dados criado.'
}
$pub = Invoke-Wrangler @('deploy') -Capturar
# Primeira vez na conta: falta escolher o nome do endereço *.workers.dev. O próprio wrangler pergunta, nesta janela
# (o link que ele dá para o painel, ".../workers/onboarding", dá 404 no painel novo do Cloudflare).
for ($tentativa = 1; $tentativa -le 3 -and $pub.Texto -match 'register a workers\.dev subdomain'; $tentativa++) {
    Write-Host ''
    Write-Host '     Falta escolher o nome do seu endereço no Cloudflare (só desta primeira vez).' -ForegroundColor Yellow
    Write-Host '     O Cloudflare vai perguntar aqui embaixo, em inglês:'
    Write-Host '       "Would you like to register a workers.dev subdomain now?"  -> aperte Y e Enter'
    Write-Host '       "What would you like your workers.dev subdomain to be?"    -> digite um nome (ex.: lucas-apostas) e Enter'
    Write-Host '       se perguntar se pode criar/confirmar, aperte Y e Enter.'
    Write-Host ''
    $null = Invoke-Wrangler @('deploy')
    Write-Host ''
    Write-Host '     Conferindo a publicação...'
    $pub = Invoke-Wrangler @('deploy') -Capturar
}
if ($pub.Codigo -ne 0 -or $pub.Texto -notmatch '(https://[a-z0-9.-]+\.workers\.dev)') { Write-Host $pub.Texto; throw 'A publicação do Worker falhou (veja acima). Rode o instalador de novo.' }
$url = $Matches[1]
Write-Host "     Worker publicado em $url"
if ($SoAtualizar) {
    if ($cfg) { Save-Config $url $cfg.modo $cfg.bot }
    Write-Host ''
    Write-Host 'Código atualizado. Segredos e webhook continuam como estavam.'
    return
}

Write-Host '4/6  Índices do Firestore (para o "Tudo" do /historico somar no próprio Firestore)...'
# Só acrescenta os índices do firestore.indexes.json; com --non-interactive nunca apaga índice nenhum.
$firebase = (Get-Command firebase.cmd -ErrorAction SilentlyContinue).Source
if ($firebase) {
    Push-Location (Split-Path $central -Parent)
    try {
        $antes = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $saida = (& $firebase deploy --only firestore:indexes --project apostas-e3512 --non-interactive 2>&1 | ForEach-Object { "$_" }) -join "`n"
        $ok = $LASTEXITCODE -eq 0
        $ErrorActionPreference = $antes
    } finally { Pop-Location }
    if ($ok) { Write-Host '     Índices pedidos ao Firestore (ele leva alguns minutos para criar; até lá o "Tudo" avisa).' }
    else {
        Write-Host '     Não consegui publicar os índices. O resto funciona; só o "Tudo" fica esperando.' -ForegroundColor Yellow
        Write-Host '     Para tentar de novo: firebase login (se pedir) e depois, na pasta do repositório:'
        Write-Host '       firebase deploy --only firestore:indexes'
    }
} else {
    Write-Host '     O programa "firebase" não está neste PC. O resto funciona; para o "Tudo", na pasta do repositório:' -ForegroundColor Yellow
    Write-Host '       npm install -g firebase-tools; firebase login; firebase deploy --only firestore:indexes'
}

Write-Host '5/6  Segredos (vão direto para o Cloudflare; nada aparece na tela)...'
$telegram = Read-GestaoSegredo 'telegram'
if (-not $telegram) { throw 'O Telegram ainda não foi ligado neste PC (rode antes o instalar-cloudbet.ps1 ou o instalar-stake.ps1).' }
$segredos = @{ TELEGRAM_CHAT_ID = [string]$telegram.Usuario }
# Chave secreta do webhook (o Telegram manda em todo pedido) e das rotas /admin deste instalador.
if (-not (Read-GestaoSegredo 'central')) {
    $bytes = New-Object byte[] 36
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $nova = [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')
    Save-GestaoSegredo 'central' 'webhook' (ConvertTo-SecureString $nova -AsPlainText -Force)
    Write-Host '     Chave secreta nova criada.'
}
$segredos.TELEGRAM_WEBHOOK_SECRET = (Read-GestaoSegredo 'central').Segredo
# Bot: o de teste (outro bot, só para testar) ou o de verdade.
if ($modo -eq 'teste') {
    if ($TrocarBot -or -not (Read-GestaoSegredo 'central-teste')) {
        Write-Host '     Bot de TESTE: no Telegram, fale com o @BotFather, mande /newbot e crie um bot novo só para testar'
        Write-Host '     (por exemplo "Betinho Teste"). Ele responde com um token.'
        while ($true) {
            $s = Read-Host '     Cole o token do bot de TESTE (não aparece na tela)' -AsSecureString
            if ($s.Length -eq 0) { continue }
            $tok = ConvertFrom-GestaoSegura $s
            try { $me = Invoke-GestaoTelegram $tok 'getMe' } catch { Write-Host '     O Telegram não aceitou esse token. Copie de novo e cole.'; continue }
            if ($tok -eq $telegram.Segredo) { Write-Host '     Esse é o bot de verdade. Para o teste, crie outro bot no @BotFather.'; continue }
            Save-GestaoSegredo 'central-teste' $me.username $s
            break
        }
    }
    $bot = Read-GestaoSegredo 'central-teste'
    $segredos.TELEGRAM_BOT_TOKEN = $bot.Segredo
    $nomeBot = $bot.Usuario
} else {
    $segredos.TELEGRAM_BOT_TOKEN = $telegram.Segredo
    $nomeBot = (Invoke-GestaoTelegram $telegram.Segredo 'getMe').username
}
# Trocou de bot: tira o webhook do bot anterior, para ele não continuar chamando a Central.
if ($cfg -and $cfg.url -and $cfg.bot -and $cfg.bot -ne $nomeBot) {
    try { $null = Invoke-Central $cfg.url 'desligar'; Write-Host "     Webhook do bot @$($cfg.bot) tirado." } catch { }
}
# Login do app: só o token de renovação vai para o Cloudflare (a primeira vez, ou com -TrocarLogin).
$existentes = Invoke-Wrangler @('secret', 'list') -Capturar
if ($TrocarLogin -or $existentes.Texto -notmatch 'FIREBASE_REFRESH_TOKEN') {
    $app = Read-GestaoSegredo 'app'
    if (-not $app) { throw 'O login do app não está neste PC (rode antes o instalar-cloudbet.ps1 ou o instalar-stake.ps1).' }
    $env:FIREBASE_EMAIL = $app.Usuario; $env:FIREBASE_PASSWORD = $app.Segredo
    try {
        $antes = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $token = & $node (Join-Path $central 'token.mjs')
        $ok = $LASTEXITCODE -eq 0
        $ErrorActionPreference = $antes
    } finally { Remove-Item env:FIREBASE_PASSWORD, env:FIREBASE_EMAIL -ErrorAction SilentlyContinue }
    if (-not $ok -or -not $token) { throw 'Não consegui entrar no app com o login guardado neste PC.' }
    $segredos.FIREBASE_REFRESH_TOKEN = [string]$token
    Write-Host '     Login do app ligado na Central (só o token de renovação; a senha fica só neste PC).'
}
$r = Invoke-Wrangler @('secret', 'bulk') -Entrada ($segredos | ConvertTo-Json -Compress)
$segredos = $null; $token = $null
if ($r.Codigo -ne 0) { throw 'O Cloudflare não aceitou os segredos. Rode de novo.' }
Write-Host '     Segredos guardados no Cloudflare.'

Write-Host "6/6  Ligando o bot @$nomeBot na Central ($(if ($modo -eq 'producao') { 'produção' } else { 'modo de teste' }))..."
$r = Invoke-Central $url 'ligar' @{ modo = $modo }
Save-Config $url $modo $nomeBot
Write-Host ''
Write-Host "     Bot: $($r.bot)"
Write-Host "     Login do app: $($r.login)"
if ($r.chat -ne 'ok') {
    Write-Host "     Telegram: $($r.chat)" -ForegroundColor Yellow
    Write-Host "     Abra https://t.me/$nomeBot, toque em Começar e rode este instalador de novo."
} else {
    Write-Host '     Mensagem "Central no Cloudflare ligada" enviada. Confira o Telegram.'
}
Write-Host ''
Write-Host 'Pronto. Teste no Telegram: /historico, /abertas, /saldo, /resumo. Agendamentos: rode com -Rodar parado|semanal|resumo.'
