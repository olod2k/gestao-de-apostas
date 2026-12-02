# Gestão de Apostas — contexto para o Claude

Projeto pessoal do Lucas: um app web para registrar as próprias apostas esportivas, usado no celular e no PC.
Converse com ele em português (pt-BR). Ele não é programador: explique em linguagem simples e não peça para ele editar código.

## O que é

- **Um único arquivo**: `index.html` (HTML + CSS + JS puros, sem build, sem framework).
- **App instalável (PWA)**: `manifest.webmanifest`, ícones em `icons/` (gerados a partir da logo) e `sw.js` (página: internet primeiro, cópia salva sem conexão; bibliotecas com versão fixa — Firebase, SheetJS, fontes — guardadas no cache `apostas-libs-v1`; Firestore/login/IA nunca passam pelo cache). Ao mudar a versão do SDK do Firebase, troque `VERSION` no `sw.js` para limpar o cache antigo. Cartão "Aplicativo no celular" em Banca e dados (botão de instalar no Android/PC, passos no iPhone).
- Bibliotecas por CDN: SheetJS 0.18.5 (cdnjs) para Excel/CSV e Firebase JS SDK **12.1.0** (gstatic) para login, banco e IA.
- Dados: `localStorage` no aparelho + **Firestore** do projeto Firebase `apostas-e3512` quando logado (e-mail/senha).
  A config do Firebase no HTML não é segredo (é pública por design no Firebase).
- Nasceu de um HTML antigo do Lucas (mesmo projeto Firebase e mesmo formato de dados) e de ideias do Pro Stake Manager (site pago que ele usa, ~2610 apostas lá).

## Telas (navegação inferior no celular, barra lateral no PC ≥1024px)

1. **Painel** — saldo da banca (R$ e unidades), placar Geral/Por mês, limites anti-tilt, pendentes com Green/Red em um toque, gráfico de resultado por dia/mês + tabela detalhada.
2. **Histórico** — busca, filtros (casa, esporte, resultado), abas por data, troca de status direto na lista, editar; botão "Selecionar" para seleção múltipla (editar em lote resultado/data/casa/competição/esporte/tipster/banca/tipo, ou mover para a lixeira).
3. **Nova** — leitura do print do bilhete por IA, linha colada de outra IA (formato com `|`), ficha completa (simples/múltipla, R$ ou u, 7 resultados; campo único "Evento" — `splitEvent()` separa "A x B"/"A vs B" em `team1`/`team2`/`teams`; "Competição" não aparece mais na ficha, mas é guardada em `formComp` quando vem do print, da linha colada ou de ficha antiga), prévia do lucro, avisos de limite com confirmação.
4. **Análise** — períodos, KPIs (lucro, ROI, acerto, fator de lucro, lucro/aposta, stake média, maior odd batida…), curva da banca com drawdown, tabela por casa/competição/esporte/mercado/tipster com renomear em massa.
5. **Banca e dados** — várias bancas, limites, saldo por casa (depósitos/saques), leitura de print (modelo Gemini), backup JSON, exportar Excel/CSV, importar planilha antiga / Excel / CSV do Pro Stake, lixeira (30 dias), "Excluir todo o histórico" (baixa backup, pede para digitar EXCLUIR e manda as fichas da banca selecionada para a lixeira), login. (As ferramentas de EV, odd justa e surebet foram removidas a pedido do Lucas.)

## Modelo de dados (Firestore: `users/{uid}/...`)

- `bets/{id}`: `id, date (YYYY-MM-DD), competition, bookie, team1, team2, teams ("t1 x t2"), market, sport, tipster, notes, kind ('simples'|'multipla'), bankId, result, stake (R$), odd, cashout (R$, só em cashout), profit (R$), createdAt, updatedAt, deletedAt? (lixeira)`.
- `result`: `pendente | win | loss | halfwin | halfloss | void | cashout`. Lucro em `calcProfit()`.
- Unidades **não** são gravadas na ficha: `uOf()` divide o valor pelo valor da unidade **que valia quando a ficha foi registrada** (`unitValueAt(banca, createdAt)`). Cada banca guarda em `hist: [{until (ms), uv}]` os valores de unidade anteriores; ao salvar a banca com outro valor de unidade, o antigo entra no `hist` e só as fichas novas usam o novo. O saldo continua sendo `banca.amount + lucro de todas as fichas` (decisão do Lucas).
- `tombstones/{id}` `{deletedAt}`: exclusão definitiva, para outros aparelhos apagarem também.
- `settings/monitor` (ver "Monitor de apostas" abaixo). `settings/banks` `{list:[{id,name,amount,units,hist}], active}`, `settings/limits` `{stopDay, stopWeek, maxStake}` (em u, 0 = desligado), `settings/houses` `{txs:[{id,house,type:'dep'|'saq',amount,date}]}`, `settings/preferences` `{stakeMode, aiModel}`.
  O antigo `settings/bankroll` só é lido para migração.
- Sincronização: completa a cada 24 h, incremental (`updatedAt > último sync`) nas outras vezes. Ver `fullSyncFromCloud` / `incrementalSyncFromCloud`.
  Depois de carregar, fica em **tempo real**: `cb.watch` (onSnapshot em `bets` com `updatedAt > início` e em `tombstones`) → `applyRemote` (ignora o eco das próprias gravações comparando `updatedAt`). Ao voltar para o app (`visibilitychange`/`focus`/`online`, no máximo a cada 30 s) roda `refreshOnReturn` (configurações + incremental) e religa a escuta se ela caiu.
- Fichas antigas sem `bankId` pertencem à primeira banca.

## Monitor de apostas (plano em `docs/monitor.md`)

- **Fase 1 feita (dez/2026).** Campos **opcionais** que os coletores acrescentam às fichas (nenhum campo antigo muda): `account` (nome da conta, ex. "Stake principal"), `source` (`api|robo|print|manual`; fichas antigas sem `source` contam como `manual`), `extId` (ID na casa; ficha de coletor usa o ID `ext-<casa>-<extId>`), `orig` (`{currency, stake, payout}` na moeda da casa) e `review` (`"conferir"`).
- O app grava `source` nas fichas novas: `print` quando veio do print ou da linha colada (`fillForm` → `formSource`), `manual` no resto. Editar pela tela **mantém** os campos do monitor (`Object.assign` sobre a ficha antiga) e **tira** o `review` (salvar = conferida).
- Tela: selo "conferir" (`needsReview`), conta embaixo da casa, etiqueta API/Robô, filtro "Origem" no Histórico (`f-fsource`, com "Para conferir"), aviso no Painel (`review-banner`).
- `settings/monitor` `{accounts:[{id,house,name,bankId,currency,collector:'api'|'robo'|'print'}], chatId}` — cartão "Contas monitoradas" em Banca e dados (`renderAccounts`). O token do bot nunca fica aqui. O `chatId` continua no formato, mas a fase 3 **não usa**: o chat fica junto do token (Gerenciador de Credenciais no PC, `TELEGRAM_CHAT_ID` no GitHub), porque o app regrava o documento inteiro ao salvar uma conta.
- **Fase 2 feita (dez/2026).** A Cloudbet bloqueia o GitHub, então o coletor roda **no PC do Lucas** (plano B, `robo/`). Pasta `monitor/` (Node ≥ 22; `firebase-admin` só no caminho do GitHub), fora do site (`firebase.json` ignora `monitor/**` e `robo/**`):
  - `comum.mjs`: **contrato comum** dos coletores. O leitor da casa entrega `{extId, placedAt, event, market, sport, odd, currency, stake, payout, status, review?}` (valores na moeda da casa, `status` já no formato do app) e `runCollector()` faz o resto: cotação, casamento, gravação e estado. As próximas casas só escrevem o leitor.
  - `cloudbet.mjs`: leitor da Cloudbet (API oficial, header `X-API-Key`, base `https://sports-api.cloudbet.com/pub`; doc oficial em `www.cloudbet.com/api`, spec "Trading - New" = `openapi-trading-v2.yaml`). Histórico: **`GET /v4/bets?limit=50&offset=N`** → `{items, hasNext}`, do mais novo para o mais velho, últimos 90 dias (sem `from`), inclui apostas do site (`channel: WEB`). Os endereços antigos `/v3|v4/bets/history` dão 404. Pendentes que ficaram para trás vêm por `?betIds=` (até 20). `extId` = `betId`. A aposta não traz o jogo: o nome vem do feed, `GET /v2/odds/events/{eventId}?markets=<chave>` (`home.name`, `away.name`, `sport.key`, `competition.name`; funciona para jogo encerrado), uma consulta por jogo, só para aposta que o coletor ainda não conhece; sem jogo → "conferir". Mercado: `selection.marketName: outcomeName` da casa quando vem (em inglês), senão `marketLabel()`. `state` REJECTED/PENDING_ACCEPTANCE não viram ficha, CANCELLED→void; `result` PENDING→pendente, WIN, LOSS, PUSH→void, HALF_WIN/HALF_LOSS, PARTIAL (dead heat) e CASHED_OUT→cashout. **`winLoss` é o lucro líquido** (green = stake×(odd−1), red = −stake, devolvida = 0); retorno = stake + winLoss. Só simples (`betType` STRAIGHT); múltiplas são contadas e ignoradas; `CASHOUT` separado só atualiza ficha conhecida. Limite de 2 chamadas/s: 600 ms entre chamadas e uma nova tentativa no 429. Saldo em `/v1/account/currencies` e `/v1/account/currencies/{moeda}/balance`. `PLAY_*` (dinheiro de teste) é ignorado. Nunca chama `/bets/place`.
  - `firestore.mjs`: acesso pela conta de serviço (GitHub); grava em lote no fim.
  - `firestore-rest.mjs`: mesma interface pela API REST, entrando com o **e-mail e a senha do app** (`signInWithPassword` com a chave web pública). As regras valem: só enxerga `users/{uid}/**`. Sem dependências. Usado no PC (e pelo robô da fase 4).
  - `rede.mjs`: `fetch` com DNS público (1.1.1.1/8.8.8.8 por UDP; reserva: DNS por HTTPS em `1.1.1.1/dns-query`), só para a Cloudbet, ligado por `MONITOR_DNS=1`. O HTTPS e o certificado continuam conferidos normalmente.
  - `cloudbet.mjs` escolhe o acesso pelo ambiente: `FIREBASE_EMAIL` + `FIREBASE_PASSWORD` → REST (PC); senão `FIREBASE_SERVICE_ACCOUNT` + `FIREBASE_UID` (GitHub).
  - Ficha do coletor: ID `ext-<casa>-<extId>`, `createdAt` = **hora da aposta** (para `unitValueAt` usar a unidade daquele momento), `source: 'api'`, `bankId` e `account` da conta, `date` no fuso de Brasília.
  - **Stake exata em R$:** valor da casa × cotação do minuto da aposta (Binance pública, `data-api.binance.vision`, par com BRL ou via USDT), **sem arredondar**. Retorno/cashout usam a mesma cotação; `orig = {currency, stake, payout, rate}`. Sem cotação: stake 0 e "conferir"; cotação fora do ar: a aposta espera a próxima execução. O lucro segue o `calcProfit` do app (centavos).
  - Casamento: ficha sem `extId`, mesma casa, data ±1 dia, odd até 5% e mesmo evento (palavras dos times, aceita "Man" = "Manchester"). Várias candidatas (ex.: várias props no mesmo jogo): desempata pela odd igual e depois pela stake até 3% (`narrow()`). Uma candidata: recebe `extId`, `account`, `orig`, a stake exata e o resultado da casa (se a casa ainda está pendente e o Lucas já deu o resultado, fica o dele). Mais de uma: cria a ficha do coletor com `review: "conferir"`.
  - `monitor/state` → campo `cloudbet:<id da conta>` = `{at, full, seen:{extId: "status" ou "status|idDaFicha"}}` (`|-` = ficha apagada, não mexer). Guarda todas as apostas vistas (~50 bytes cada), então nunca relê o Firestore à toa; depois da primeira importação, o histórico da casa só é lido até achar as pendentes. Tombstone impede recriar ficha apagada. `balances/{conta}` = `{amount, currency, at, source}`, gravado só quando muda.
  - Logs públicos: só contagens. Erros viram frases sem valores (`describe()`).
  - No app: editar uma ficha com stake exata sem mexer no campo mantém o valor exato (o campo mostra 2 casas).
- **Coletor no PC (`robo/`, Windows PowerShell 5.1):** `instalar-cloudbet.ps1` copia `monitor/*.mjs` e os `.ps1` para `%LOCALAPPDATA%GestaoApostas`, pede a chave da Cloudbet e o login do app (o Lucas digita; nada passa pelo chat) e guarda no **Gerenciador de Credenciais do Windows** (Credenciais da Web, `GestaoApostas/cloudbet` e `GestaoApostas/app`, via `PasswordVault`; `credenciais.ps1`). Cria a tarefa **"GestaoApostas - Coletor Cloudbet"** (a cada 15 min sem fim + ao entrar no Windows; só com o usuário logado, sem admin; `conhost.exe --headless`, sem janela; limite de 10 min; não roda duas ao mesmo tempo) e roda uma vez. Rodar de novo só atualiza os arquivos; `-TrocarChaves` pede as chaves de novo. `rodar-cloudbet.ps1` lê o cofre, passa as chaves só ao processo do Node e escreve em `%LOCALAPPDATA%GestaoApostascloudbet.log` (só contagens; acima de 1 MB vira `.antigo`). `desinstalar-cloudbet.ps1` tira tarefa, chaves e pasta. Os `.ps1` ficam em UTF-8 **com BOM** (o PowerShell 5.1 lê sem BOM como ANSI e estraga os acentos).
- `.github/workflows/monitor.yml`: job `cloudbet` (aos 7, 22, 37 e 52 min de cada hora; agendamento desligado, ver o teste abaixo), job `alertas` da fase 3 (resumo às 02h03 UTC = 23h03 de Brasília; coletor parado às 00h41, 12h41 e 18h41 UTC = 21h41, 9h41 e 15h41 de Brasília) e `manter-ativo` (dia 1 de cada mês reativa o próprio workflow pela API; o GitHub desliga agendamento após 60 dias sem atividade). À mão (aba Actions → Run workflow): escolha `resumo` (padrão), `parado` ou `cloudbet`. Sem segredos ou sem conta configurada, sai sem erro. Segredos: `CLOUDBET_API_KEY`, `FIREBASE_SERVICE_ACCOUNT`, `FIREBASE_UID`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
- Conta de serviço `github-apostas@apostas-e3512.iam.gserviceaccount.com` (criada em dez/2026) com 3 papéis: Usuário do Cloud Datastore (Firestore), Administrador do Firebase Hosting e Leitor de chaves de API (publicar o site). O JSON dela fica só no segredo `FIREBASE_SERVICE_ACCOUNT`.
- **Primeiro teste real (2/dez/2026):** segredos e conta "Cloudbet principal" (UID da conta `lucas.lgvrodrigues`) conferidos; a parte do Firestore funcionou. **A Cloudbet bloqueia o GitHub:** `HTTP 403` vindo do Actions. Não é a chave: chave errada recebe `401 invalid api key`, e de um IP do Brasil a API responde normalmente. Por isso o agendamento de 15 min está **comentado** em `monitor.yml` (só roda à mão) até o plano B: rodar `monitor/cloudbet.mjs` no PC do Lucas.
  - Na rede do Lucas o DNS da operadora **não resolve** `cloudbet.com` (bloqueio de casas sem licença no Brasil); pelo DNS 1.1.1.1 resolve, e com isso a API responde do PC (chave falsa → 401). Daí o `rede.mjs`.
  - **Coletor no PC instalado em 2/dez/2026.** O histórico traz as apostas do site e vem do mais novo para o mais velho. Ensaio sem gravar antes da primeira execução: 32 apostas em 90 dias, 24 casaram com as 24 fichas da Cloudbet que o Lucas já tinha e 8 viraram fichas novas, nenhuma para conferir.
- **Fase 3 feita (dez/2026): avisos no Telegram.** Bot próprio do Lucas (criado no @BotFather). Os avisos saem do **coletor no PC**, logo depois de cada verificação; o GitHub só faz o que precisa funcionar com o PC desligado.
  - `runCollector()` devolve também `n.eventos` = `[{tipo:'nova'|'liquidada'|'casada', conferir, ficha}]` (ficha como ficou gravada). Ficha casada só vira evento se a casa liquidou agora ou se ficou "conferir".
  - `avisos.mjs`: `makeTelegram()` (só `sendMessage`, HTML, espera uma vez no 429; erros viram `TelegramError(status)` sem a URL, que leva o token), formato igual ao do app (`brlS`, `uS`, unidades por `makeBanks` = `betBankId`/`unitValueAt`), `limitAlerts()` (stake acima de `maxStake` em aposta nova do coletor; stop do dia/semana atingido **uma vez por dia/semana e banca**, guardado em `monitor/state.limites` = `{"dia:<banca>": data, "semana:<banca>": segunda}`; aposta nova com o stop já atingido avisa de novo), `avisosDaColeta()` (uma mensagem por verificação, no máximo 12 apostas + "e mais N"; na primeira importação só um resumo; só lê `settings/limits`, `settings/banks` e as fichas da semana quando há evento) e `openAvisos()` (PC: arquivo `MONITOR_AVISOS_ARQUIVO` com a fila do que o Telegram não aceitou, até 20, reenviada com "enviado com atraso", e a falha atual: falha grave — chave 401/403, login recusado, regras — avisa na hora; rede/429/5xx só depois de 2 h; avisa uma vez e avisa quando volta). `isGrave()` fica no `cloudbet.mjs`.
  - `resumo.mjs` (GitHub, conta de serviço): `resumo` = dia de Brasília de 3 h atrás (se o GitHub atrasar para depois da meia-noite, continua o dia certo): apostas, green/red/em aberto, lucro R$/u e ROI, semana, perdas x stops, fichas para conferir (`betsToReview`) e a última verificação de cada coletor; manda mesmo sem apostas. `parado` = conta com coletor `api`/`robo` cuja chave `<casa>:<conta>` no `monitor/state` tem `at` de mais de 36 h; avisa e repete a cada 24 h enquanto continuar parada (`monitor/state.parados` = `{<conta>: ms}`). Conta que nunca rodou não entra.
  - Lojas (`firestore.mjs` e `firestore-rest.mjs`): `setting(nome)` e `betsToReview()`.
  - No PC: `robo/telegram.ps1` (`Connect-GestaoTelegram`, chamado pelo instalador; `getMe` confere o token, `getUpdates` acha o chat quando o Lucas manda "oi" e pergunta "É você?", manda a mensagem de teste) guarda `GestaoApostas/telegram` (usuário = número do chat, senha = token). `rodar-cloudbet.ps1` passa `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` e `MONITOR_AVISOS_ARQUIVO=%LOCALAPPDATA%\GestaoApostas\avisos-cloudbet.json`. Instalador: passo 3/5, `-TrocarTelegram` para trocar o bot. O registro local continua só com contagens ("Telegram: 1 aviso enviado").
  - Ainda não: diferença de saldo (fase 6, conciliação) e sessão caída da Stake (fase 4). Na Cloudbet, o "parou" cobre chave recusada e login do app.
- Próximas fases: 4 (robô no PC com a Stake)… — ver o plano. **Não** aplicar a exigência do App Check no Firestore (o robô do PC deixaria de gravar); no AI Logic pode.

## Leitura do print (IA)

- `window.cloudBets.readSlip()` usa **Firebase AI Logic** com `GoogleAIBackend` (Gemini Developer API, plano gratuito Spark), importando `firebase-ai.js` sob demanda.
- Modelo padrão e reservas em `AI_MODELS` (o app tenta o próximo se o modelo não existir). O Lucas pode trocar o nome em Banca → Leitura de print.
- Prompt em `slipPrompt()` pede JSON `{"apostas":[...]}` e passa as casas/competições que ele já usa, para manter os nomes iguais. Vários bilhetes no mesmo print viram uma fila (`slipQueue`).

## Situação (novembro de 2026)

Testado em Chrome headless (modo local, Firebase bloqueado): import da planilha antiga e do CSV do Pro Stake, registro, limites, Green/Red pelo painel, cashout, lixeira, várias bancas, backup/export, e a leitura de print com resposta **simulada**. Todos os cálculos conferidos.

**Ainda não testado de verdade / pendente:**
0. **Lembrar o Lucas:** a sincronização pelo relógio do servidor (download completo só em aparelho novo, a cada 30 dias ou por botão) está pronta mas **não publicada** — ele pediu para publicar depois. Está no `git stash` ("sincronizacao pelo relogio do servidor") e no arquivo `../sincronizacao-servidor.patch`. Para retomar: `git stash pop`, testar e publicar.
1. Sincronização real com o Firestore (login, sync entre celular e PC).
2. Gemini (novembro de 2026): o AI Logic **já está ativado** — chamadas reais chegam ao Gemini. `gemini-2.5-flash` não existe mais para projetos novos (404); `gemini-3.8-flash` às vezes responde 500 por alta demanda. A leitura de print real ainda não foi testada com um print de verdade.
   **Conferência de resultados** (`cb.checkResults`, `runResultCheck`): Gemini + `googleSearch` (grounding). No plano gratuito do Gemini a pesquisa Google **não está disponível** (resposta 429); exige o plano pago do projeto (Blaze), que inclui 5 mil pesquisas grátis por mês. As sugestões ficam só no aparelho (`localStorage` `apostas_ai_sug_v1`) e o Lucas confirma cada uma (ou "Confirmar N sugestões", que ignora as de certeza baixa). **Está desligada (`AI_CHECK_ON = false`)** até o projeto ter o plano pago; para ligar, trocar para `true`. Conferência automática ao abrir: no máximo a cada 6 h (`apostas_ai_auto_v1`), desligável em Banca → Leitura de print (`settings.prefs.autoCheck`).
3. Regras de segurança do Firestore: **feito (dez/2026)**. `firestore.rules` no repositório: cada usuário logado só lê/grava `users/{uid}/**` (inclui as pastas do monitor). Testadas no simulador oficial (Rules API `:test`, 14 casos: dono acessa, outro usuário e sem login são bloqueados) e publicadas com `firebase deploy --only firestore:rules`.
4. Hospedagem: **no ar** pelo Firebase Hosting em `https://gestaodeapostas.web.app` (e também `https://apostas-e3512.web.app`, mesmo conteúdo). **Publicação automática (dez/2026):** o Lucas pediu que o site seja atualizado pelo repositório. `.github/workflows/publicar-site.yml` publica nos dois endereços a cada push na `main` que mexe no app (`index.html`, `manifest.webmanifest`, `sw.js`, `icons/`, `firebase.json`), ou à mão na aba Actions. Usa o segredo `FIREBASE_SERVICE_ACCOUNT`; sem ele, avisa e não publica. Então: **trabalhar direto na `main` e dar push** já atualiza o site. O `firebase.json` publica a raiz menos o que está em `ignore` (testes, docs, `monitor/`, arquivos ocultos). As regras do Firestore continuam com deploy manual (`firebase deploy --only firestore:rules`). Falta: testar o login no endereço novo (se reclamar de domínio, adicionar em Authentication → Settings → Domínios autorizados).
5. App Check: **ligado no site** com reCAPTCHA Enterprise (chave do site em `APPCHECK_SITE_KEY` no `index.html`, registrada no App Check do projeto). A **exigência ainda não está aplicada** em nenhum serviço: acompanhar as métricas no console (App Check) por alguns dias e só então aplicar no AI Logic e no Firestore. Os testes locais não passam pelo App Check (domínio não autorizado na chave).
6. Opcional: manifest/ícone para "Adicionar à tela inicial"; desativar o cadastro de novas contas (Authentication → Configurações → Ações do usuário).

## Como testar

`tests/` tem testes Playwright (Python) que abrem o `index.html` com a internet bloqueada e o SheetJS servido localmente. Cada um imprime `OK`/`FALHA` nas conferências e termina com `TUDO CERTO` (código de saída 0) ou a lista de falhas:

```
cd tests && npm install --no-save xlsx@0.18.5 && pip install playwright
python e2e.py        # fluxo geral (banca, import, registro, limites, lixeira, monitor fases 1 e 2, backup)
python print_ia.py   # leitura do print com o Gemini simulado
```

Coletores e avisos do monitor (`node:test`, sem internet: Cloudbet, cotação, Telegram e Firestore simulados; `test/avisos.test.mjs` é a fase 3; o teste do Firestore de verdade roda no emulador, que precisa de Java — no PC do Lucas há o JDK 21 da Microsoft e o `firebase` global):

```
cd monitor && npm ci && node --test test/
firebase emulators:exec --only firestore,auth --project demo-apostas "cd monitor && node --test test/"   # na raiz (portas em firebase.json → emulators)
```

No PC do Lucas o Python está em `%LOCALAPPDATA%ProgramsPythonPython312python.exe` (use `PYTHONIOENCODING=utf-8`). `tests/comum.py` acha o Chrome/Edge do sistema (Windows ou Linux) ou usa a variável `CHROME`.

## Cuidados

- Não mude nomes de campos nem caminhos do Firestore sem migração: as apostas dele já estão lá.
- Datas são strings `YYYY-MM-DD` no fuso local (`todayISO()` usa a data local, não UTC).
- Planilhas: datas do Excel são lidas como número de série (sem `cellDates`) para não perder um dia por causa do fuso.
- Mantenha tudo num arquivo só, a menos que o Lucas peça outra estrutura.
- Listas suspensas: no PC (mouse) cada `<select>` ganha um botão + lista própria (`csEnhance`, `#cs-pop`, via Popover API para ficar por cima das janelas); o `<select>` original continua escondido e é ele que guarda o valor e dispara `change`. No celular fica a lista nativa. `data-cs-dots` mostra a bolinha de cor dos resultados.
