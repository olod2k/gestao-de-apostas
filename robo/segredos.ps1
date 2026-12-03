# Usado só pelo programa que recebe as apostas da extensão da Stake (monitor/stake.mjs, aberto pelo Chrome).
# Lê o login do app e o Telegram do Gerenciador de Credenciais e entrega em JSON pela saída padrão, direto para o
# processo do Node que chamou (fica só na memória dele; nada vai para arquivo nem para o registro).
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'credenciais.ps1')
$app = Read-GestaoSegredo 'app'
$telegram = Read-GestaoSegredo 'telegram'
$saida = @{
    email = if ($app) { $app.Usuario } else { '' }
    senha = if ($app) { $app.Segredo } else { '' }
    telegramToken = if ($telegram) { $telegram.Segredo } else { '' }
    telegramChat = if ($telegram) { $telegram.Usuario } else { '' }
}
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
[Console]::Out.Write(($saida | ConvertTo-Json -Compress))
