# Central no Cloudflare

Um Worker no plano grátis do Cloudflare que faz o que não depende do PC: responde ao bot do Telegram com o PC
desligado (/historico, /abertas, /saldo, /resumo e os botões dos avisos de saldo), avisa de coletor parado e manda o
relatório semanal de saldo (domingo às 21h). O resumo do dia às 23h existe, mas vem desligado (liga pelo /resumo).
Detalhes técnicos: `docs/monitor.md`, seção "Central no Cloudflare: bot, agendamentos e conector".

- Entra no app com o **seu login** (só o token de renovação fica no Cloudflare; a senha fica só no PC). As regras do
  Firestore valem para a Central como valem para o app.
- Só responde ao seu chat, e só a pedidos que trazem a chave secreta do webhook (o Telegram manda; ninguém mais sabe).
- Nenhum comando lê o histórico inteiro: "Tudo" usa soma e contagem do próprio Firestore (umas 20 leituras).
- Só grava no app quando você confirma um botão de saldo (Depósito/Saque/Bônus), e antes guarda uma cópia da lista
  de Saldo por casa no Cloudflare (90 dias).

## A. Instalar em modo de teste (uma vez)

Nada do que existe hoje muda: o bot de verdade, o bot do PC, o GitHub e o cron-job.org continuam iguais.

1. **Bot de teste.** No Telegram, abra o **@BotFather**, mande `/newbot`, dê um nome (ex.: "Betinho Teste") e um
   usuário terminado em `bot`. Ele responde com um token: **não cole no chat do Claude**; o instalador pede.
   Abra a conversa com o bot novo e toque em **Começar**.
2. **Instalar.** No PowerShell, na pasta do repositório:

   ```powershell
   powershell -ExecutionPolicy Bypass -File central\instalar-central.ps1
   ```

   - O navegador abre no Cloudflare: entre (ou crie a conta grátis, sem cartão) e clique em **Allow**.
   - Na primeira publicação o Cloudflare pede um nome para o endereço (`algo.workers.dev`): escolha qualquer um.
   - Cole o token do bot de teste quando pedir (não aparece na tela).
   - O resto (login do app, seu chat, chave secreta) sai do Gerenciador de Credenciais do PC e vai direto ao Cloudflare.
3. Chega no bot de teste: **"🟢 Central no Cloudflare ligada (modo de teste)"**.

## B. Testar (no bot de teste)

| O quê | Como | Confira |
|---|---|---|
| /historico | mande `/historico` e toque em Hoje, Semana, 30 dias e Tudo | os números com a tela Análise do app (mesmo período). "Tudo" pode pedir alguns minutos na primeira vez (o Firestore está criando os índices). |
| Em aberto | `/abertas` ou o botão "Em aberto" | a lista com as pendentes do Painel |
| Saldo | `/saldo` ou o botão "Saldo" | o saldo de cada casa e a hora da última leitura; "confere"/"esperando"/"não bateu" |
| Botões de saldo | `/teste_saldo` → toque em Depósito, Bônus ou Ignorar → Registrar | aparece "🧪 Teste: gravaria …" e **nada** muda em Banca e dados |
| Resumo do dia | `/resumo` | o resumo de hoje e o botão para ligar/desligar o das 23h |
| Relatório semanal | `/semanal` | saldo por casa, variação da semana e lucro das apostas |
| Coletores | `/parado` | a última leitura da Cloudbet e da 4casters |
| Só você | (opcional) peça a alguém para mandar `/saldo` ao bot de teste | a pessoa não recebe nada |

Agendamentos, rodando agora (a mensagem chega no bot de teste com "🧪 Teste da Central"):

```powershell
powershell -ExecutionPolicy Bypass -File central\instalar-central.ps1 -Rodar parado
```
```powershell
powershell -ExecutionPolicy Bypass -File central\instalar-central.ps1 -Rodar semanal
```
```powershell
powershell -ExecutionPolicy Bypass -File central\instalar-central.ps1 -Rodar resumo
```

Rodados assim, sempre mandam a mensagem e não guardam nada (`-Rodar parado` mostra a última leitura da Cloudbet e da
4casters; `-Rodar resumo` manda mesmo com o das 23h desligado). Os agendamentos de verdade também já rodam no modo de
teste: o de coletor parado só manda mensagem se a Cloudbet ou a 4casters estiverem sem ler há mais de 36 h, e domingo
às 21h o semanal chega no bot de teste. Situação do webhook e do login: `-Estado`.

## C. Passar para o bot de verdade (só depois do seu OK)

O Claude faz com você, mostrando antes o que sai: desligar o bot do PC (`desinstalar-bot.ps1`), rodar o instalador com
`-Producao`, tirar os comandos do programa do PC, pôr os botões Depósito/Saque/Bônus/Ignorar nos avisos de saldo e
tirar o `monitor.yml` do GitHub e a tarefa do cron-job.org. Para voltar atrás: `-Desligar` e `instalar-bot.ps1`.

## Outras opções do instalador

- `-SoAtualizar`: publica o código novo (depois de uma mudança na Central), sem mexer em segredos nem no webhook.
- `-TrocarLogin`: depois de trocar a senha do app (o token antigo deixa de valer e o bot avisa).
- `-TrocarBot`: outro bot de teste. `-Teste` / `-Producao`: troca de bot.
- O número do espaço de dados (KV) que o instalador escreve no `wrangler.toml` não é segredo; pode ir para o repositório.

## Para quem mexe no código

```powershell
cd central; npm ci; npm test
```

Teste com o Firestore de verdade (emulador; precisa de Java), na raiz do repositório:

```powershell
firebase emulators:exec --only firestore,auth --project demo-apostas "cd central && node --test test/"
```

`npm run conferir` monta o Worker sem publicar (confere que tudo cabe no Cloudflare).
