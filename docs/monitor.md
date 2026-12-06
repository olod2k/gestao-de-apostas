# Plano: Monitor de apostas (Gestão de Apostas)

Dec 1, 2026 · @lucas

## Objetivo e regra de custo zero

O monitor registra sozinho, no Gestão de Apostas, cada aposta feita em qualquer casa e conta, acompanha o resultado e avisa no Telegram. Custo mensal: zero.

Regras que valem para todas as fases:

- **Firebase continua no plano Spark.** Nada de Cloud Functions, que só existem no plano Blaze, e nada de Cloud Storage para imagens. No Spark, se uma cota estoura, o Firebase desliga aquele produto em vez de cobrar.
- **Toda automação roda em lugar gratuito:** o próprio PC do Lucas (coletores e extensão) ou a Central no Cloudflare (Workers, Cron Triggers e KV no plano grátis: o bot e o que precisa funcionar com o PC desligado). O GitHub Actions só publica o site.
- **Nenhum serviço que peça cartão.** IA, bot e APIs entram só nas faixas gratuitas.
- **Nenhum coletor aposta.** Todos só leem histórico e saldo. A única exceção é o módulo opcional de apostas automáticas, só na Cloudbet e pela API oficial. O robô do PC usa a sessão salva de cada casa e só usa a senha para entrar de novo quando a sessão cai.
- **O robô nunca é disfarçado.** Se uma casa barra navegador controlado por programa, ela passa para a extensão no Chrome do Lucas, como a Stake.

## Arquitetura

Três coletores gratuitos gravam no mesmo Firestore, e tudo o que o monitor mostra sai de lá. O monitor não depende de nenhuma ferramenta de fora: não há servidor pago, Cloud Functions nem bot de terceiros. As casas sem API são lidas por um robô agendado no próprio PC ou, se a casa barrar robô (a Stake barra), por uma extensão no Chrome do Lucas.

&#91;embedded content: fluxo do monitor · 4 fontes, 4 coletores, 1 banco\]

O app já escuta o Firestore em tempo real, então a ficha gravada por qualquer coletor aparece sozinha. Os alertas das leituras saem do próprio coletor no PC, logo depois de cada verificação. O que precisa funcionar com o PC desligado fica na **Central no Cloudflare** (desde 6/dez/2026): o bot (/historico, /abertas, /saldo, /resumo e os botões dos avisos de saldo), o aviso de coletor parado e o relatório semanal de saldo. Antes disso o bot rodava no PC e o aviso de parado no GitHub Actions, chamado pelo cron-job.org; os dois saíram.

## Modelo de dados no Firestore

Nenhum campo atual de `users/{uid}/bets/{id}` muda: o monitor só acrescenta campos opcionais, então as fichas que já estão lá continuam valendo sem migração. Datas, `createdAt` e `updatedAt` seguem o padrão do app (`YYYY-MM-DD` e milissegundos).

| Campo novo na ficha | Exemplo | Para quê |
| --- | --- | --- |
| `account` | "Stake principal" | separar contas da mesma casa |
| `source` | `api`, `robo`, `print`, `manual` | de onde a ficha veio |
| `extId` | "123456" | ID da aposta na casa; chave contra duplicata |
| `orig` | `{currency: "USDT", stake: 9.8, payout: 18.1, rate: 5.4321}` | valores na moeda da casa e a cotação em R$ usada na conversão, só para conferência |
| `review` | "conferir" | ficha que o coletor não conseguiu casar sozinho |

Documentos novos, todos dentro de `users/{uid}/` (as regras de segurança cobrem tudo de uma vez):

- `settings/monitor`: contas monitoradas (`{id, house, name, bankId, currency, collector}`) e o `chatId` do Telegram. O token do bot não fica aqui.
- `monitor/state`: o que cada coletor já viu (ID e status das apostas pendentes e dos últimos 7 dias), para gravar só o que mudou.
- `balances/{accountId}`: último saldo lido na casa (`{amount, currency, at, source}`).

Regras de gravação:

- **ID fixo por aposta:** ficha criada por coletor usa o ID `ext-<casa>-<extId>` (ex.: `ext-cloudbet-123456`). A mesma aposta gravada duas vezes sobrescreve a si mesma, sem leitura antes.
- **Casar com ficha existente:** antes de criar, o coletor procura ficha sem `extId` da mesma casa, com data a até 1 dia, odd parecida e mesmo evento (vinda do print ou feita à mão). Uma só candidata: preenche `extId` nela. Mais de uma: grava com `review: "conferir"` e o app mostra um aviso.
- **Stake exata em R$, sem arredondar:** `stake` continua em R$. Nas casas cripto (Cloudbet, Duel, Weiss), o coletor converte o valor exato da aposta para R$ pela cotação do momento em que ela foi feita (o minuto da aposta) e grava o resultado como está, sem arredondar para unidades nem para centavos.
  - **Unidades:** são o equivalente exato. Elas não são gravadas: o app divide a stake pela unidade da banca na hora da aposta (`unitValueAt`). Por isso a ficha do coletor leva `createdAt` = hora da aposta na casa, e vale a unidade daquele momento mesmo quando a ficha entra depois (importação do passado).
  - **Mesma cotação para tudo:** retorno, lucro e cashout em R$ usam a cotação da hora da aposta. A variação da moeda depois disso não mexe no resultado da ficha.
  - **Conferência:** o valor na moeda da casa e a cotação usada ficam em `orig` (`currency`, `stake`, `payout`, `rate`).
  - **Ficha casada:** ao casar com uma ficha feita à mão ou pelo print, o coletor também troca a stake dela pelo valor exato convertido.
  - **Fonte da cotação:** preços públicos da Binance (`data-api.binance.vision`, sem chave e sem custo), vela de 1 minuto do par da moeda com BRL. Se não houver par direto, passa pelo USDT. Sem cotação, a ficha entra com `review: "conferir"`.
- **Banca:** cada conta em `settings/monitor` aponta para um `bankId`; ficha de coletor sempre leva o `bankId` da conta.
- **Observação é só do Lucas:** nenhum coletor, robô, skill ou IA escreve em `notes`, nem ao criar nem ao atualizar a ficha. Ficha de coletor entra com a observação vazia.

### Sem lixeira e juntar duplicadas (5/dez/2026, pedido do Lucas)

- **O app não tem mais lixeira.** Toda exclusão é de vez e sempre com uma confirmação que diz o que sai e que não dá para desfazer (ícone da lista, botão "Excluir" da ficha, "Excluir" da seleção em lote e "Excluir todo o histórico", que continua pedindo EXCLUIR e baixando o backup antes). Na nuvem, a ficha é apagada e ganha um registro de exclusão (`tombstones/{id}`), para os outros aparelhos apagarem também. O campo `deletedAt` não é mais usado: ficha com ele (lixeira antiga num aparelho, ou marcada por um aparelho com o app antigo) é tratada como excluída e, se estiver na nuvem, o app apaga de vez.
- **Lixeira antiga apagada:** as 4.139 fichas que estavam na lixeira do Firestore (4.123 do histórico antigo excluído em novembro e 16 de dezembro, entre elas as 10 `ext-stake-*` duplicadas de 30/nov) foram apagadas de vez em 5/dez/2026, com o OK do Lucas e sem backup (pedido dele), pelo `robo/esvaziar-lixeira.ps1 -Aplicar` (`monitor/esvaziar-lixeira.mjs`; sem `-Aplicar` só conta, por casa e por mês). Sem registro de exclusão: os aparelhos tiram a lixeira guardada neles ao abrir o app novo, e os coletores já sabiam dessas apostas pelo `monitor/state` (as duplicadas da Stake apontam para as fichas do Lucas; as outras viram "apagada" na próxima mudança de status). Ficaram **202 fichas**: o histórico inteiro passou de ~4,3 mil para ~200 leituras.
- **Juntar duplicadas:** continua só com o OK do Lucas, mas a ficha que sai é **excluída de vez**. Ferramenta: `robo/juntar-duplicadas.ps1 -Apagar <id>,<id> -Manter <id>,<id>` (pares na ordem). Sem `-Aplicar` mostra a prévia (as duas fichas, o que a que fica recebe e o estado que muda); mostrar ao Lucas e só rodar com `-Aplicar` depois do OK. Em cada par (`monitor/juntar-duplicadas.mjs`):
  - se a que sai é a ligada à casa (`extId`) e a que fica não é, a que fica recebe `extId`, `account`, `orig`, stake exata, odd, resultado (casa ainda pendente e o Lucas já com resultado: fica o dele) e cashout, com o lucro refeito; evento, mercado, data, banca, tipster, origem e observação continuam os dela;
  - duas cópias sem ligação (ou a que fica já é a ligada): a que fica não muda;
  - a que fica perde o "conferir"; a que sai vai embora com registro de exclusão (`store.deleteBet`, nas duas lojas);
  - o `monitor/state` passa a apontar a aposta da casa para a ficha que ficou (a próxima leitura atualiza ela e não recria a outra);
  - recusa o par, sem gravar nada, se uma ficha não existe, se é a mesma, se aparece em dois pares, se as casas são diferentes ou se as duas estão ligadas a apostas diferentes na casa;
  - lê só as fichas dos pares e o `monitor/state`. Rodar fora de uma leitura (a leitura grava o estado da conta inteiro no fim).
- **Registros de exclusão limpos depois de 30 dias.** Pergunta do Lucas: dá para apagar os `tombstones` depois que todos os aparelhos sincronizarem? Sim, e não precisa saber quais aparelhos existem: (1) o app só pede "o que mudou" até 7 dias depois do último download completo (passou disso, inclusive ao voltar para um app aberto há semanas, ele baixa tudo), e o download completo não usa registros de exclusão (compara com a lista do que já estava na nuvem); (2) a cópia das fichas do bot do PC relia tudo a cada 7 dias (o bot do PC saiu em 6/dez/2026; a Central não guarda cópia); (3) os coletores lembram as apostas pelo `monitor/state` (`|-` = ficha apagada) e só dependeriam do registro se esse estado se perdesse (aí as casas da extensão e a 4casters começam por simulação). Então, a cada download completo, o app apaga até 400 registros com mais de 30 dias (`cb.pruneTombstones`, `TOMBSTONE_KEEP_MS`). Em 5/dez/2026 havia 22 registros, 16 com mais de 30 dias. Registro velho não gasta leitura (as consultas só pedem os recentes): a limpeza é arrumação, não economia.
- Testes: `tests/e2e.py` (confirmação, cancelar não apaga, exclusão de vez pela ficha, pela lista e em lote, lixeira antiga some ao abrir), `tests/sincronizacao.py` (lixeira da nuvem apagada lá, excluída em outro aparelho sai, ficha que nunca subiu sobe, limpeza dos registros, volta depois de 8 dias baixa tudo), `monitor/test/juntar.test.mjs` e os testes do emulador (`deleteBet`, `trashedBets`).

## Coletores por casa

Cada casa a que você der acesso vira uma conta em `settings/monitor`, com o seu coletor. A regra é a mesma para todas: API oficial, se a casa tiver; senão, o robô agendado no PC; se a casa barrar o robô, a extensão no Chrome do Lucas. Todos os coletores gravam no formato da seção anterior.

**Regra para as próximas casas:** primeiro tentar o robô. Se a casa barrar navegador automático (página de bloqueio, "acesso negado", captcha que não carrega), usar a extensão, como na Stake. O robô **nunca** é disfarçado para passar pela proteção da casa: isso seria burlar o anti-robô e arriscaria a conta.

| Casa | Coletor | Roda onde e quando | Pega apostas feitas no celular? |
| --- | --- | --- | --- |
| Cloudbet | API oficial | PC, a cada 30 min enquanto ligado (escolha do Lucas, 3/dez/2026; a Cloudbet bloqueia servidores fora do Brasil) | Sim |
| Stake | Extensão no Chrome do Lucas (a Stake barra robô) | PC, **só quando o Lucas pede** (extensão 2.0, 3/dez/2026): quando ele abre Minhas apostas ou toca em "Ler todas as casas agora" | Sim, na próxima leitura que ele pedir |
| Duel, Weiss | Extensão no Chrome do Lucas, a mesma da Stake (Duel: escolha do Lucas, por causa do antifraude; Weiss: o login é pelo Google) | PC, só quando o Lucas pede (como a Stake) | Sim, na próxima leitura que ele pedir |
| 4casters (exchange) | API oficial (chave criada pelo Lucas em My Account → Security → API Keys) | PC, a cada 30 min enquanto ligado (escolha do Lucas, 3/dez/2026) | Sim |
| Betrebels | Extensão no Chrome do Lucas (mesmo sistema da Weiss, Altenar) | PC, só quando o Lucas pede | Sim, na próxima leitura que ele pedir |
| ~~Melbet~~ | **Saiu na extensão 2.4.3 (5/dez/2026): o Lucas não vai usar.** Era extensão no Chrome (sem API de conta; o endereço muda) | — | — |
| MyStake | Extensão no Chrome do Lucas (2.2.0, `mystake-pagina.js` no quadro de esportes copia a resposta do `gethistory`; `mystake.js` na janela principal; `monitor/mystake-leitor.mjs`) | Sim (topo da página) | Sim (3/dez/2026) |
| 1win | Extensão no Chrome do Lucas (2.3.0, `onewin-pagina.js` copia a lista do servidor de esportes `api-gateway.top-parser.com` e o saldo do próprio site; `monitor/onewin-leitor.mjs`). Sem API oficial | Sim (resposta do saldo) | Sim (4/dez/2026) |
| ~~Marathonbet~~ | **Saiu do monitor em 5/dez/2026** (conta restrita a saques): sem aprendizado nem permissão do site; fichas antigas mantidas | — | — |
| Qualquer casa nova | API, se houver; senão, robô; se barrar robô, extensão | PC | Sim |
| Casa ainda sem coletor | Print do bilhete + IA | App (celular ou PC) | Sim |

### Cloudbet: API oficial, pelo PC

- A chave de Trading da Cloudbet dá acesso ao status e ao histórico das apostas. Ela só sai para conta com depósito (o equivalente a 10 EUR), o que quem já aposta lá cumpre. [Fonte](https://sportsapis.dev/apis/cloudbet)
- `monitor/cloudbet.mjs` (Node) roda **no PC do Lucas**, pela tarefa "GestaoApostas - Coletor Cloudbet" (a cada 30 min e ao entrar no Windows): busca o histórico recente e o saldo, compara com `monitor/state` e grava só o que mudou.
- Começou no GitHub Actions (a cada 15 min), mas a Cloudbet recusa os servidores do GitHub (HTTP 403). O job `cloudbet` saiu do `monitor.yml` em 3/dez/2026 (o `monitor.yml` inteiro saiu em 6/dez/2026); o segredo `CLOUDBET_API_KEY` não existe mais no GitHub. O coletor só entra pelo login do app (o caminho pela conta de serviço saiu em 6/dez/2026).
- **Nome do mercado em "molde" (4/dez/2026, pedido do Lucas):** em alguns mercados (ex.: MMA, "Winning method") a Cloudbet manda o nome da seleção como modelo, com o time por preencher: `outcome=%7B%7Bhome%7D%7D%20by%20ko` (= "{{home}} by ko"). O leitor agora monta o texto (`nomeDaSelecao()` no `cloudbet.mjs`): tira o `outcome=`, decodifica e troca `{{home}}`/`{{away}}` pelos times do jogo (e outras chaves pelos parâmetros do mercado). Não deu para montar → usa o nome do mercado pela chave (`marketLabel()`), como antes. Ficha que já entrou assim: `robo/corrigir-mercados.ps1` (sem `-Aplicar` só mostra; com `-Aplicar` guarda o backup `{id: mercado antigo}` em `%LOCALAPPDATA%\GestaoApostas\backup-mercados-<data>.json` e grava só `market` e `updatedAt`), pelo `monitor/corrigir-mercados.mjs` (`consertarMercado()` com os times da própria ficha; só fichas da Cloudbet sem `deletedAt`, lidas pelo nome da casa, sem ler o histórico inteiro). Na prévia de 4/dez/2026 havia 1 ficha (Magomed Tuchalov x Ion Cutelaba: "Winning method: Magomed Tuchalov by ko"); o Lucas autorizou; o primeiro `-Aplicar` esbarrou na cota de leituras do dia (abaixo, "Custos") e ele rodou de novo às 18h05, já funcionando: 1 mercado corrigido, backup `backup-mercados-20261204-1805.json`. Testes em `monitor/test/coletor.test.mjs`.

### Stake: extensão no Chrome do Lucas

- A Stake tem um sistema anti-robô (Kasada) que reconhece navegador controlado por programa, visível ou invisível, e recusa tudo a partir daí (a página de "ip-blocked" é só a tela que ela mostra). O robô agendado não funciona nela, e disfarçar o robô para passar pelo anti-robô está fora de questão: seria burlar a proteção da casa e arriscaria a conta.
- Por isso a Stake é lida por uma extensão no Chrome do próprio Lucas (`robo/extensao`). A stake.com monta a página "Minhas apostas" no servidor e deixa no HTML as respostas que buscou (`<script data-sveltekit-fetched>`). A extensão só copia dali as listas de apostas esportivas e o saldo; não faz nenhum pedido à Stake, não clica e não muda a página.
- A leitura abre as em aberto e depois as encerradas (20 por página; se todas forem novas, ela oferece ler a página seguinte). Abrir essas páginas à mão também funciona.
- A extensão passa o que leu a um programa do PC (native messaging do Chrome, `monitor/stake.mjs`), que grava no Firestore com o login do app, pelo mesmo `runCollector` da Cloudbet, e manda os avisos no Telegram.
- Na primeira leitura nada é gravado: a extensão mostra a simulação (fichas `imp_` reconhecidas, fichas novas, "conferir") e o Lucas confirma. Depois disso, cada leitura grava sozinha (abaixo, "Gravação sozinha depois da primeira leitura").
- Limite: uma aposta feita no celular só entra quando o Lucas pede a leitura no Chrome do PC (abaixo). Não existe "Stake parada" no resumo, porque a leitura depende dele.

### Extensão 2.0: só lê quando o Lucas pede (3/dez/2026)

Pedido do Lucas: a extensão não lê mais sozinha e a janela "Leitura de apostas" acabou. Ela lê só em dois casos:

- **Quando ele abre "Minhas apostas" de uma casa**, em silêncio e sem clicar em nada: lê o que a página mostrar (Duel, Weiss, Betrebels e Melbet: as respostas que a própria página recebeu; Stake carregada inteira: o HTML).
  - **Stake pelo menu do site:** a página não recarrega e o HTML não traz as apostas. O vigia (`stake-abriu.js`, só olha o endereço) avisa e a extensão **recarrega a aba dele uma vez**, como um F5 (escolha do Lucas; a mesma página no máximo a cada 2 minutos, para nunca ficar recarregando). Copiar as respostas de dentro da página da Stake continua descartado (o Kasada mexe nessas chamadas).
  - Página aberta por ele sem apostas (fora da conta, sem login) não muda nada, não acende o "!" e não manda aviso.
- **Botão "Ler todas as casas agora"** (janelinha da extensão): abre **uma aba no fundo** (o Lucas continua onde estava), lê as casas uma de cada vez (Stake: em aberto e depois encerradas; Duel; Weiss; Betrebels; Melbet, se o endereço já foi escolhido), no máximo 1,5 min por casa, e **fecha a aba no fim**. "Abrir só a ..." abre a casa numa aba na frente e deixa aberta (para rolar a lista, mudar as datas, abrir apostas: o que chegar é lido também).
- **Atualizando da 1.x:** ao instalar a 2.0 a extensão apaga os alarmes antigos (`leitura`, `leitura-abrir`, `leitura-22h45`), a opção "Ler sozinha" e fecha a janela "Leitura de apostas". Permissões novas: `activeTab` e `scripting` (só para a Melbet, abaixo) e o acesso opcional a sites (o Chrome pergunta, só para o endereço da Melbet que ele escolher).
- **"Coletor parado" não vale para as casas da extensão:** o aviso (hoje da Central; `EXTENSAO` no `monitor/relatorios.mjs`) ignora o estado `stake:`, `duel:`, `weiss:`, `betrebels:`, `melbet:`, `mystake:` e `onewin:` (a `marathonbet:` saiu em 5/dez/2026), mesmo em conta antiga com coletor "robo". Só a Cloudbet e a 4casters (API, a cada 30 min) contam.
- **Login caído:** numa leitura que ele pediu (botão ou "Abrir só a ..."), se a casa estiver sem login, além do "!" no ícone a extensão pede ao programa do PC um aviso no Telegram, **no máximo um por dia e casa** (`login-avisos.json`): "🔑 Betrebels: entre de novo no Chrome…". Página aberta por ele mesmo não avisa (ele já está vendo).
- O programa do PC é o mesmo (`monitor/stake.mjs`, versão 4); a primeira leitura de cada casa continua sendo simulação.
- **Betrebels: entrar sozinha (extensão 2.1.0, 3/dez/2026, pedido do Lucas, em teste).** O Chrome dele guarda o usuário e a senha da Betrebels e preenche o formulário de login. Numa leitura que ele pediu, se a Betrebels estiver sem login, a extensão abre o formulário da própria página ("Login" do topo) e aperta o "Login" dele **uma vez por dia no máximo** (`chrome.storage.local.entrouBetrebels`), só se o Chrome já tiver preenchido usuário e senha. Ela nunca digita nada, nunca lê a senha (só confere se o campo não está vazio) e não aperta se houver captcha. Se não der (campos vazios, já tentou hoje, captcha ou continuou sem login 20 s depois), vem o aviso de sempre. Só na Betrebels.
  - **Resultado do teste real (3/dez/2026):** o Chrome **não entrega** a senha preenchida à página antes de o Lucas mexer nela (proteção do Chrome contra programas que pegam senhas; não contornar). Então a extensão abre a janela de login já preenchida, não aperta, e o Lucas só clica em Login. Ele pediu para deixar assim. O aviso do Telegram da Betrebels diz para tocar em "Abrir só a Betrebels" e apertar Login.

### Gravação sozinha depois da primeira leitura (4/dez/2026, extensão 2.4.0)

Pedido do Lucas: não precisar confirmar cada leitura. É assim que o programa do PC (`monitor/stake.mjs`) já funcionava desde a fase 4; agora está escrito na janelinha, nos comentários e nos testes:

- **Só a primeira leitura de cada casa é simulação.** "Primeira" = a conta da casa ainda não tem estado no monitor (`monitor/state.<casa>:<conta>`). Nada é gravado; a janelinha mostra o plano e o Lucas toca em "Está certo: gravar no app". Vale para a casa nova que entrar depois (por exemplo, uma casa nova na extensão) e para conta nova criada em Contas monitoradas.
- **Depois disso, toda leitura grava sozinha** (página aberta por ele, "Ler todas as casas agora" ou "Abrir só a ..."), sem perguntar. A janelinha mostra "Gravado no app: …" e o Telegram manda a mensagem da leitura (abaixo, "Resumo por casa na mensagem da leitura"). A 4casters segue a mesma regra (simulação só no instalador, na primeira vez).
- **Fichas em dúvida continuam com o selo "conferir":** várias fichas parecidas com a mesma aposta (a aposta é ligada à mais parecida e as outras ficam como estavam), aposta sem cotação, retorno que não bate.
- **Nenhuma leitura apaga ficha nem junta duas fichas numa.** O coletor só cria ficha nova, liga a aposta da casa a uma ficha que já existe (preenche ID, conta, stake exata e resultado) e atualiza o resultado. Apagar ou juntar fichas duplicadas continua sendo só com o OK do Lucas, por fora, e desde 5/dez/2026 a ficha que sai é excluída de vez (não há lixeira): ver "Sem lixeira e juntar duplicadas".
- Teste: `monitor/test/stake.test.mjs` ("depois da primeira leitura grava sozinho; dúvida vira conferir, nada é apagado nem juntado").

### Resumo por casa na mensagem da leitura (4/dez/2026)

Pedido do Lucas: a mensagem do Telegram de cada leitura começa com um resumo da casa e só depois vêm os detalhes de sempre (aposta nova, green/red, conferir, limites, lucro de hoje).

```
📥 Stake principal
20 apostas lidas · 3 novas · 2 liquidadas · saldo R$ 812,50

✅ Green +R$ 55,00 (+5,50u)
Flamengo x Palmeiras
…
```

- **Apostas lidas:** quantas a casa mostrou nesta leitura (na Cloudbet, as do histórico que o coletor leu). **Novas:** fichas criadas agora. **Liquidadas:** fichas que ganharam resultado nesta leitura (as que a casa liquidou agora e as novas que já vieram liquidadas).
- **Saldo da conta:** o lido nesta leitura, na moeda da casa; fora de reais, também o valor em reais pela cotação de agora ("120,50 USDT (≈ R$ 650,70)"; sem cotação, só a moeda da casa). Se a casa não mostrou o saldo agora, vai o último guardado com a hora ("lido em 03/12 às 18:15"); se nunca leu, "saldo não lido".
- Uma mensagem por leitura de casa, como antes, e **só quando algo mudou** (leitura sem nada novo não manda nada; a Cloudbet e a 4casters rodam a cada 30 min). No "Ler todas as casas agora", cada casa com novidade manda a sua. Na primeira importação o resumo vem antes de "Primeira leitura do histórico concluída: …".
- Código: `resumoCasa()`, `saldoTexto()` e `moedaS()` no `monitor/avisos.mjs`; `runCollector()` devolve `n.lidas` e `n.balance`. Os coletores (`stake.mjs`, `cloudbet.mjs`, `4casters.mjs`) passam a conta, as lidas e a cotação ao `avisosDaColeta()`. O registro no PC continua só com contagens. Testes: `monitor/test/avisos.test.mjs`.

### Leitura sozinha (extensão 1.3 a 1.6, histórico; desligada na 2.0)

- Pedido do Lucas (2/dez/2026): menos cliques. Primeiro a cada 30 minutos; no mesmo dia ele pediu outro horário (extensão 1.4.0). Com o Chrome aberto, a extensão lia as três casas sozinha:
  - **1 minuto depois de o Chrome abrir** (e de a extensão ser instalada ou recarregada);
  - **a cada 3 horas** a partir daí;
  - **todo dia às 22h45** (horário do PC), para o dia fechar completo (o resumo das 23h, que motivou o horário, saiu do agendamento em 3/dez/2026; o /historico pega o que já foi lido).
  A de abrir e a de 3 em 3 h pulam se uma leitura completa terminou há menos de 20 minutos; a das 22h45 lê sempre. Se o PC estiver dormindo às 22h45, ela roda quando ele acordar. Chrome fechado: nada roda, e ao abrir ele lê em 1 minuto.
- Cada leitura abre as páginas de apostas, uma casa de cada vez, numa **única janela da leitura**, minimizada e sem foco (o Lucas continua no que estava fazendo), criada quando o Chrome abre e reaproveitada em todas as leituras (versão 1.6.0, para nada piscar na tela; no máximo 1,5 min por casa). Entre as leituras ela fica parada numa página da extensão e fecha sozinha quando o Lucas fecha o Chrome. É o próprio Chrome do Lucas, com o login dele, abrindo a página como ele abriria: nenhum robô, nenhum disfarce.
- **Quando o Lucas abre "Minhas apostas" de uma casa**, a extensão lê sozinha o que a página mostrar, sem clicar em nada:
  - **Duel e Weiss:** o trecho de dentro da página copia as listas que a página recebe (a aba aberta, a data escolhida, a aposta aberta) e manda. Na Duel ele roda no site todo, porque da página inicial para Esportes a Duel não recarrega.
  - **Stake carregada inteira** (endereço digitado, favorito, F5): o leitor lê do HTML, como antes.
  - **Stake pelo menu do site:** a página não recarrega e o HTML não traz as apostas. Um vigia (`stake-abriu.js`) só olha o endereço da aba; quando ele vira Minhas apostas, a extensão lê a Stake na janela minimizada (no máximo uma vez a cada 2 minutos), sem tocar na aba dele. Copiar as respostas de dentro da página, como na Duel e na Weiss, foi descartado na Stake: o anti-robô dela (Kasada) também mexe nessas chamadas, e não vale o risco para a conta.
  - Página aberta pelo Lucas que não trouxe apostas (por exemplo, fora da conta) não mexe em nada nem acende o "!".
- Botão "Ler todas as casas agora" e a opção "Ler sozinha ao abrir o Chrome, a cada 3 horas e às 22h45" (ligada de fábrica) na janelinha da extensão. Desligada, as casas só são lidas pelo botão e quando o Lucas abre Minhas apostas. Os botões de cada casa ("Abrir só a ...") continuam para a primeira importação (rolar a lista da Duel, mudar as datas da Weiss).
- **Sem login:** a Duel mostra "Log in to see your bets" e a Weiss mostra "Entrar" no topo (e não abre o histórico); a extensão percebe (duas olhadas seguidas, para não confundir com a página carregando) e avisa "Você não está logado na ... neste Chrome". A Stake sem login volta para a página inicial; aí o aviso é "não respondeu a tempo" com a mesma dica. O login é feito uma vez pelo Lucas no Chrome dele; a casa lembra.
- Selo no ícone: "?" = simulação esperando confirmação, "!" = alguma casa com problema, número = fichas mexidas na última leitura.
- A primeira leitura de cada casa continua sendo simulação: a leitura sozinha não grava nada até o Lucas confirmar na janelinha.

### Duel e Weiss: a mesma extensão no Chrome do Lucas

- **Teste do robô (2/dez/2026):** as duas casas abriram normalmente num navegador controlado por programa, sem disfarce (páginas públicas, sem bloqueio). Mesmo assim:
  - **Duel:** o Lucas escolheu a extensão. A Duel carrega um antifraude (SEON) que percebe navegador controlado e poderia marcar a conta.
  - **Weiss:** a conta do Lucas entra pelo Google. Na janela do robô, o botão do Google abre a página de login do Google normalmente, mas o Google costuma recusar o login em navegador controlado por programa, e isso só aparece depois de digitar o e-mail (o Claude não digita). Até o Lucas testar, a Weiss fica na extensão, que funciona com certeza. Se o Google aceitar, a Weiss pode ir para o robô agendado (automático, sem clicar).
- A parte de esportes das duas é de outras empresas, embutida na página: BetBy na Duel (`*.sptpub.com`) e Altenar na Weiss (`*.biahosted.com`). A lista de apostas não vem no HTML (como na Stake): a página pede depois de abrir. Por isso a extensão tem, nessas duas casas, um trecho que roda dentro da página (`duel-pagina.js`, `weiss-pagina.js`, "mundo" da página) e só copia as respostas que a própria página recebeu: a lista "My Bets" (`/my_bets/list`) na Duel; o histórico (`widgetBetHistory`), o detalhe de uma aposta (`WidgetGetBetDetails`) e o menu de esportes na Weiss. Não faz pedido nenhum e a página recebe exatamente a resposta original.
- **Duel:** o botão abre `duel.com/sports?bt-path=/bets` (lista "Open"); a extensão clica **uma vez** no filtro "All" da própria lista para virem também as liquidadas. Para apostas mais antigas, o Lucas rola a lista até o fim (cada 15 a mais vão num novo envio). Moeda das apostas: dólar ("$").
- **Weiss:** o botão abre `weiss.bet/pt-br/sport/betHistory` (a Weiss lembra a última aba aberta, e clicar na aba que já está aberta não faz nada); a extensão clica em **"Processado"** e depois em **"Aberto"** da própria lista. A lista mostra os últimos 10 dias: para apostas mais antigas, o Lucas muda a data inicial na própria lista e passa as páginas. O mercado só vem quando a aposta é aberta na lista (detalhe); ficha criada sem mercado é completada numa leitura seguinte em que o Lucas abrir a aposta (se ele ainda não tiver escrito um). Moeda: USDT (a Altenar escreve "UST").
- Conta em Contas monitoradas: se ainda não existir, o programa do PC cria na confirmação da primeira leitura ("Duel principal" em USD, "Weiss principal" em USDT, coletor "Extensão do Chrome", na banca das outras contas monitoradas). A simulação mostra antes qual conta vai ser criada.
- Os mesmos cuidados da Stake: só leitura, nenhuma senha guardada (usa o login que já está no Chrome), primeira leitura em simulação, cassino nunca entra (não vem nessas listas), turfe contado e ignorado.

### 4casters, Betrebels e MyStake (3/dez/2026)

Pedido do Lucas: as três com os mesmos cuidados das outras (só leitura, sem guardar senha, primeira leitura em simulação, cassino fora, mesmos horários da extensão com janela minimizada e sem foco). A internet do Lucas abre os três sites e os servidores deles: o DNS público da Cloudbet não foi preciso.

- **4casters: API oficial, pelo PC.** A conta do Lucas tem chave de API (ele criou em 3/dez/2026; a 4casters não tem chave "só leitura": a chave também deixaria apostar, mas o coletor só usa os endereços de leitura). `monitor/4casters.mjs` lê o saldo (`/user/getMe`), as apostas casadas em aberto (`/user/getMatchedBets`) e as liquidadas (`/user/v2/getGradedSince`, a partir da última leitura menos 3 dias). Instalador `robo/instalar-4casters.ps1`: guarda a chave no Gerenciador de Credenciais, mostra a **simulação** da primeira leitura na tela e só grava se o Lucas disser "S"; depois cria a tarefa "GestaoApostas - Coletor 4casters" (a cada 30 min). A conta "4casters principal" (dólar) é criada sozinha ao confirmar.
  - Exchange: uma ordem pode casar aos pedaços, com várias pessoas. A ficha é por ordem (soma dos pedaços) e cresce enquanto ela está em aberto. Odds americanas. A comissão (1% de quem pega a ordem) entra na stake e sai do ganho: a ficha usa stake = valor arriscado com a comissão e a odd que dá o lucro exato (green = ganho líquido da casa; red = tudo o que foi arriscado). Por isso, ao casar com uma ficha feita à mão, a odd dela vira essa odd exata.
- **Betrebels: extensão.** A parte de esportes é a mesma da Weiss (Altenar), com o mesmo histórico (`widgetBetHistory`) e a conta em **reais**. A extensão (1.5.0) abre `www.betrebels.com/sports?page=betHistory` e clica em "Settled" e depois "Open". O link "Bet History" do menu da conta da Betrebels está quebrado (aponta para um servidor antigo da Altenar que não existe mais); não é bloqueio da internet.
- **MyStake: extensão (leitor feito na 2.2.0; ver "MyStake" abaixo).**
- "MyStake" não é a "Stake": o casamento de fichas (`sameHouse`) e a conta da Stake no programa do PC passaram a separar as duas.

### Melbet, Marathonbet e MyStake (3/dez/2026, extensão 2.0)

> **Melbet tirada na extensão 2.4.3 (5/dez/2026, pedido do Lucas: não vai usar).** Saíram `melbet.js`, `melbet-pagina.js`, o botão "Usar esta aba como Melbet" e as permissões `activeTab`/`optional_host_permissions`. Ao atualizar, a extensão tira os leitores que tinha registrado no espelho, devolve a permissão dele e apaga o endereço guardado; o instalador apaga os dois arquivos da cópia do PC. O leitor do PC (`monitor/melbet-leitor.mjs`) ficou, sem uso. O texto abaixo é o histórico.

- **Melbet: extensão.** Pesquisa de 3/dez/2026: nenhuma API oficial para o apostador ler as próprias apostas (só APIs de odds de terceiros). A Marathonbet também não mostrou nenhuma. A página "Histórico de apostas" (`/en/office/history`) pede a lista ao próprio site, `POST /bethistory-api/Web/GetBetInfoHistoryWithSummaryByDates` (`{BetInfos:[…]}`), e o saldo, `GET /account-api/user/balance`. `melbet-pagina.js` (dentro da página) só copia essas duas respostas, do próprio endereço; `melbet.js` junta e manda; leitor `monitor/melbet-leitor.mjs` (aposta = `BetId`, odd `Coef`, stake `BetSum`, retorno `PayoutSum`/`WinSum`, status 2 = red, 4 = green, 1 = em aberto, 5 = vendida; o que não bater com o retorno fica "conferir"; múltipla no formato do app; sistema "conferir"; turfe ignorado). Conta "Melbet principal" em reais, criada ao confirmar a simulação. Nenhum clique: lê o período que a página mostra (para apostas mais antigas, o Lucas muda as datas na lista e o que chegar é lido).
  - **O endereço muda (espelhos, ex.: `melbet-03787.pro`).** Em vez de fixar no código, o Lucas abre a Melbet numa aba e toca em **"Usar esta aba como Melbet"** na janelinha: o Chrome pergunta se a extensão pode acessar aquele endereço, e ela registra os dois leitores só nele (`chrome.scripting.registerContentScripts`). Quando o espelho mudar, é só repetir na aba nova; a permissão do endereço antigo é devolvida.
- **MyStake: extensão 2.2.0 (3/dez/2026).** O Lucas entrou na MyStake no Chrome e o Claude olhou, só observando, como a página "My Bets" (`mystake.com/sportsbook/mybets`; com `/en/` dá "Page Not Found", visto em 4/dez/2026) recebe a lista. A parte de esportes fica num quadro do próprio site (`/sportsbookv4/index.html`), que pede ao site `POST /api/game/p/messagetosport` com o pedido `gethistory` e recebe `{Error, Tickets, Count}`. Cada bilhete traz ID, hora da aposta, stake (`Amount`), odd (`Koef`), retorno (`WinAmount`), moeda (`BRL`), resultado (`Result`: 2 = green, 3 = red; o filtro "Active" pede 0, então 0/1 são tratados como em aberto, a confirmar quando houver uma aposta aberta) e as pernas (jogo, times, horário do jogo, mercado e seleção). Em 3/dez/2026 eram 11 bilhetes, todos múltiplas já liquidadas. `SystemBet` traz a stake em toda aposta (não indica sistema; só `IsSystem`). Primeiro uso real em 4/dez/2026 (extensão 2.3.1): 11 lidas, 8 casadas, 3 novas.
  - `mystake-pagina.js` roda dentro da página, em todos os quadros da mystake.com, e só copia a resposta desse pedido (não pede nada, não muda pedido nem resposta), entregando à janela principal. `mystake.js` (janela principal) junta, **tira o campo `Player`** (dados da conta), lê o saldo do topo (`.header-balance`, em reais) e manda ao programa do PC. Leitor `monitor/mystake-leitor.mjs` (múltipla quando as pernas são de jogos diferentes; mesmo jogo = simples com " + "; sistema e aposta de bônus = "conferir"; retorno que não bate = "conferir"; turfe ignorado). Conta "MyStake principal" em reais, criada ao confirmar a simulação.
  - **Login caído:** a MyStake pede login de vez em quando (como a Betrebels). Numa leitura pedida, sem login, a extensão só **abre** o formulário de login da própria casa (clica em "Log in"); nunca digita nem aperta o botão de entrar. O Telegram avisa uma vez por dia: "toque em Abrir só a MyStake… é só entrar".
- **1win: extensão 2.3.0 (4/dez/2026, pedido do Lucas).** Pesquisa: nenhuma API oficial para o apostador ler as próprias apostas. O Claude olhou no Chrome do Lucas (logado, conta em reais), só observando, a página "Bet history" (`1win.com/betting/bets-history`, aberta pelo menu da conta). A parte de esportes é de um fornecedor: a página pede `POST https://api-gateway.top-parser.com/bets/history/get-many` (`{"limit":150,"offset":0,"sportType":"sport"}` no filtro "All", que é o que abre) e recebe `{result:{items:[{bet, selections}], meta:{total}}}`; ela repete o pedido só com as em aberto (`betIds`) para atualizar o cash out. `bet` = `{id, betType ("ordinary" = simples), createdAt, currencyCode, status, amount, cf, profitAmount (retorno; em aberto = o possível), freebetAmount, bonusAmount, wallet}`. Códigos de status achados no código público da página: 0 = em aberto, 1 = perdida, 2 = ganhou, 3 = devolvida, 4 = cash out. Cada seleção traz o jogo (`homeTeam`/`awayTeam`, `startAt`), o mercado (`oddGroup.name`), a seleção (`odd.name`), a odd, o esporte e o torneio. Saldo: `GET /api/USER-SERVICE-API/api-v1-balances-get-activated` (uma linha por moeda; vale a de reais). Em 4/dez/2026 eram 17 apostas, 16 em aberto e 1 com cash out.
  - `onewin-pagina.js` (dentro da página) só copia essas duas respostas, sem pedir nada; `onewin.js` junta e manda. **Nenhum clique**: a página tem botões de cash out ao lado de cada aposta. Leitor `monitor/onewin-leitor.mjs` (múltipla por jogos diferentes; sistema, aposta grátis ou com bônus = "conferir"; retorno que não bate = "conferir"; turfe ignorado). Conta "1win principal" em reais, criada ao confirmar a simulação. Fichas novas com o ID `ext-1win-<id>`.
  - **Extensão 2.4.1 (5/dez/2026):** o "Ler todas as casas agora" nunca lia a 1win (a página aberta pelo Lucas lia). Causa, vista no Chrome do Lucas: com `#ler-apostas` no endereço, a 1win joga a página para `/betting` (tela inicial de esportes) e o histórico não é pedido. A leitura pedida agora abre `https://1win.com/betting/bets-history?ler-apostas=1` (com esse marcador a página fica no histórico e pede a lista) e o `onewin.js` reconhece o marcador no `?` (e ainda no `#`).
  - **Extensão 2.4.2 (5/dez/2026):** com a aba da 1win aberta, a página pede a lista de novo a cada 10 s e cada resposta virava uma leitura no PC (~4 leituras e 1 gravação no Firebase cada; uma aba esquecida o dia todo daria ~17 mil leituras e ~4 mil gravações). Agora, para página aberta pelo Lucas: a mesma lista só vai de novo depois de 30 min, e no máximo um envio por casa a cada 2 min (o que chegar no meio vai junto no fim do intervalo). Leitura pedida pelo botão não muda. Uso real de 5/dez/2026 até 9h25 (console do Firebase, período da cota): 252 leituras e 48 gravações.
- **Marathonbet: aprendizado (saiu em 5/dez/2026, ver "Ajustes da fase 6").** A Marathonbet não abriu nos navegadores do Claude, então ainda não deu para ver como a lista de apostas chega. Enquanto isso, a extensão roda nela em **modo aprendizado** (`aprender-pagina.js`/`aprender.js`, também nos quadros da página, porque a parte de esportes da MyStake fica num quadro): guarda **só no PC** (`%LOCALAPPDATA%\GestaoApostas\aprender-<casa>.json`, até 8 MB) as respostas em JSON que a página recebe de endereços que parecem de apostas/saldo, e uma cópia do texto da página de apostas (sem scripts, imagens, campos de formulário nem links). Tira antes os campos de cadastro e de acesso (e-mail, telefone, documento, endereço, tokens). Nada vai para o app. Próximo passo: o Lucas entra na Marathonbet no Chrome, abre a página do histórico de apostas e avisa; o Claude lê o arquivo e escreve o leitor. (A MyStake passou por esse modo até ganhar leitor; nas 2.0 e 2.1 o aprendizado dela guardou só banners e perfil, porque o pedido `messagetosport` não tem cara de apostas no endereço.)

### Datas das fichas (3/dez/2026, todas as casas)

- **Data da ficha = data do jogo** (na múltipla, a do último jogo); sem data do jogo, a da aposta. O `createdAt` continua sendo a hora da aposta (unidade da banca e limites). Cada leitor manda `eventAt` (Cloudbet: `startTime` do feed; 4casters: início do jogo; Stake: `startTime` do jogo; Duel: `scheduled`; Weiss/Betrebels: data do evento no detalhe; Melbet: `StartDate`).
- Weiss/Betrebels sem o detalhe da aposta: a ficha entra com a data da aposta e espera (`monitor/state.<chave>.faltaData`); quando uma leitura trouxer a data do jogo, a ficha muda, **se o Lucas não mexeu na data**.
- **Casamento:** aceita ficha com a data da aposta **ou** com a do jogo (±1 dia de qualquer uma).
- **Limites (stop do dia/semana):** contam pelo dia da aposta. No app (`limitDay`) e nos avisos (`diaDoLimite`): o menor entre a data da ficha e o dia do `createdAt` (ficha feita depois, à mão ou importada, fica com a data dela).
- **Fichas antigas dos coletores:** não mudam sozinhas. `robo/corrigir-datas.ps1` (sem `-Aplicar`) mostra quais datas mudariam; só com a confirmação do Lucas roda com `-Aplicar`, que guarda antes um backup `{id: data antiga}` e grava só `date` e `updatedAt`. Datas: Cloudbet e 4casters lidas de novo inteiras na hora; casas da extensão pelo `datas-jogos.json` que cada leitura vai enchendo no PC (aposta que a página não mostra mais fica como está). Ficha do Lucas (sem `ext-`) nunca muda.

### Saldo de todas as casas (para a fase 6)

Toda leitura grava `balances/{conta}` quando o saldo muda: Cloudbet e 4casters pela API; Stake pelo `balances` da página; Melbet pela resposta do saldo; Duel (USDT), Weiss (moeda da conta) e Betrebels (reais) pelo número do topo da página (`saldo: {valor, moeda}` na mensagem). Moeda diferente da conta não entra (dólar e USDT valem o mesmo).

### Conciliação de saldo (fase 6, 4/dez/2026)

Pedido do Lucas: comparar a variação do saldo de cada conta com as apostas e avisar no Telegram quando sobrar diferença (depósito, saque ou aposta que ficou fora), em todas as casas, sem gastar a cota do Firebase. Ele joga só esportes (sem cassino), então qualquer diferença é depósito, saque, bônus/cashout parcial ou aposta que não entrou no app.

- **A conta:** a cada leitura que traz o saldo, `saldo agora − saldo da leitura anterior` é comparado com o que as apostas explicam, **na moeda da casa** (sem cotação): a stake das apostas feitas no intervalo sai, o retorno das que liquidaram entra (devolvida = a stake de volta; cashout = o valor recebido). Cloudbet e 4casters comparam a cada 30 min; as casas da extensão, entre uma leitura pedida e a próxima. Leitura sem saldo também soma as apostas; a comparação vem na próxima com saldo.
- **Aviso:** diferença maior que **meia unidade** da banca da conta (convertida pela cotação de agora nas contas em cripto). Vai junto com a mensagem da leitura (depois das apostas e dos limites) ou sozinha, se a leitura não trouxe mais nada:
  ```
  📥 Stake principal
  1 aposta lida · 0 novas · 0 liquidadas · saldo R$ 1.312,50

  💸 Saldo não bate: sobrou +R$ 500,00 (+50,00u)
  Saldo em 03/12 às 18:15: R$ 812,50 → agora R$ 1.312,50 (+R$ 500,00)
  Apostas explicam +R$ 0,00 (0 apostas feitas, 0 liquidadas)
  Foi depósito, bônus, cashout parcial ou prêmio de aposta que não está no app? Se foi depósito, registre em Banca e dados → Saldo por casa.
  ```
  Faltou dinheiro: "Foi saque ou aposta que ficou fora do app?" (desde 5/dez/2026 as múltiplas da Cloudbet viram ficha, e turfe e cassino entram na conta: ver "Ajustes da fase 6"). Fora de reais, a diferença vem também em R$ ("sobrou +US$ 2,00 (≈ +R$ 10,00, +1,00u)"). Depois do aviso, o saldo de agora vira o novo ponto de partida (a mesma diferença não volta).
- **Depósitos e saques registrados no app** (Banca e dados → Saldo por casa, `settings/houses.txs`) da mesma casa, do dia do ponto de partida até hoje, descontam a diferença: se bater, não avisa; se sobrar, a mensagem mostra o que já estava registrado. O app guarda só a data (sem hora), então vale o jeito que deixa a diferença menor (com ou sem os do dia do ponto de partida).
- **Leitura que não mostra tudo: espera em vez de alarme falso.** A conta continua somando desde o mesmo ponto de partida e compara na leitura seguinte quando:
  - sobrou dinheiro e há apostas em aberto que esta leitura (e nenhuma dos últimos 15 min) não mostrou, cujo retorno (até stake × odd) pode explicar. Ex.: a Stake manda as em aberto e as encerradas em duas leituras; a primeira não mostra a aposta que acabou de dar green;
  - faltou dinheiro e nenhuma leitura dos últimos 15 min mostrou a lista das em aberto (a aposta nova pode não ter aparecido). Ex.: só a página das encerradas da Stake. O leitor diz se a página trouxe essa lista (`abertas`: Stake = listas `active*`; Duel = filtro All/Open); nas outras casas a página abre numa lista que traz as apostas novas (Weiss/Betrebels lembram a aba "Aberto", a última que a extensão clica; Melbet, o período até hoje; MyStake e 1win, todas).
  - **7 dias** sem fechar a conta: avisa assim mesmo, com o motivo ("as leituras não mostraram a lista das apostas em aberto" ou "N apostas em aberto não apareceram").
  - Sobrou mais do que essas apostas poderiam pagar: avisa já, dizendo que parte pode ser o retorno delas ("1 aposta em aberto não apareceu nesta leitura; se já liquidou, o retorno (até R$ 20,00) é parte disso"). Elas ficam "em dúvida": quando liquidarem, o retorno vale dentro ou fora do saldo avisado (sem um "faltou" na leitura seguinte).
  - Aposta em aberto que nenhuma leitura mostra há 14 dias sai da lista.
  - **Aposta feita segundos antes da leitura** (5/dez/2026, MyStake: múltipla feita 7 s antes de uma leitura que chegou com a lista vazia, gerando um "faltou" e depois um "sobrou" falsos): página da extensão que chega sem nenhuma aposta não vale como "lista das em aberto" (`abertasCompletas: leitura.abertas ?? (leitura.lidas > 0)`), então o "faltou" espera; e o ponto de partida guarda o anterior (`desde`): aposta feita entre os dois que aparece já liquidada tinha a stake no saldo de partida e o retorno vai para "talvez". As apostas já contadas (`feitas`, até 300) atravessam o recomeço.
- **Cota do Firestore:** a conta usa só as apostas que o coletor acabou de ler da casa (as mesmas que viram fichas) e um resumo guardado no estado da conta (`monitor/state.<casa>:<conta>.conc`): saldo e hora do ponto de partida, quanto as apostas explicam desde então, as apostas em aberto (stake e retorno máximo) e as já contadas. **Não lê ficha nenhuma.** Só quando sobra diferença lê `settings/banks` (meia unidade; guardada por 24 h) e `settings/houses`. Na primeira vez de cada conta, se o estado tinha apostas em aberto que a leitura não mostrou, lê só as fichas delas, pelo ID (ficha já com resultado = liquidada antes; sem ficha = stake desconhecida, que segura só a "sobra" até a aposta aparecer ou 7 dias).
- **Ponto de partida:** a primeira leitura com saldo de cada conta depois da atualização só guarda o saldo (sem comparar). Conta que muda de moeda recomeça.
- Código: `monitor/conciliacao.mjs` (`conciliar`, `aplicar`, `textoConciliacao`); `runCollector({ conciliar, abertasCompletas })` no `comum.mjs` (resultado em `n.conciliacao`; falha na conferência nunca para a leitura e mantém o resumo anterior); `blocoSaldo()` e `avisosDaColeta()` no `avisos.mjs`; `cloudbet.mjs`, `4casters.mjs` e `stake.mjs` passam a função. O registro do PC ganha só palavras ("saldo confere", "diferença no saldo", "conferência do saldo espera a próxima leitura"), nunca valores; a resposta do `stake.mjs` à extensão leva `conciliacao` (estado). A extensão não mudou.
- Testes: `monitor/test/conciliacao.test.mjs` (aposta feita e liquidada confere sem ler nada; depósito; depósito/saque registrado; saque; leitura sem saldo; Stake em duas leituras com e sem depósito; só encerradas; 7 dias; exchange com ordem que cresce e conta em dólar; "$" = USDT; devolvida e cashout; primeira vez lendo só as fichas sumidas; leitores; mensagem; coletor e programa da extensão de ponta a ponta; ida e volta pela API REST).

### Ajustes da fase 6 (5/dez/2026, extensão 2.5.0, programa do PC versão 7)

Pedido do Lucas, em quatro partes. Nada a fazer fora do código além de recarregar a extensão (o instalador da Stake copia os arquivos) e estar logado nas casas no Chrome.

- **Cloudbet: múltiplas viram ficha.** O coletor ignorava tudo que não fosse simples. Agora (`mapBet` no `cloudbet.mjs`): `MULTIPLE` (jogos diferentes) = ficha múltipla no formato do app (`kind: 'multipla'`, evento "Múltipla", mercado "seleção (jogo) + seleção (jogo)", `legs`), data = o último jogo; `SAME_GAME_PARLAY` (criar aposta, mesmo jogo) = simples com as seleções unidas por " + ". O nome de cada jogo vem do feed (uma consulta por jogo, só para aposta que o coletor ainda não conhece). Casamento igual ao das outras casas (`fichaMultipla`/`pareceMultipla`): a ficha múltipla que o Lucas já tem ganha o `extId` em vez de virar outra. As múltiplas antigas (que eram puladas) nunca entraram no `seen`, então a próxima leitura as encontra nos 90 dias do histórico.
- **Turfe e cassino só para o saldo.** Continuam fora das fichas, mas o valor entra na conferência do saldo:
  - Turfe: os leitores (Stake `RacingBet`, Duel, MyStake, 1win, Weiss/Betrebels) devolvem a aposta com `semFicha: 'turfe'` e `extId` `turfe-<id>`. O `runCollector` não cria ficha, não guarda no `seen` e passa só para o `conciliar`, que conta a stake e o retorno como qualquer aposta.
  - Cassino e "outros" (prêmios, gorjetas): lidos na página de transações da casa (abaixo) como movimentos `{id, tipo, em, valor (com sinal), moeda}`; cada um conta uma vez (`conc.movs`), só se for depois do ponto de partida e na moeda da conta.
  - Mensagem: "Fora das fichas (já na conta acima): turfe +R$ …, cassino −R$ …". Se a casa não mostra o cassino para a leitura (`cassinoVisivel` falso), o aviso termina com "Pode ser também turfe ou cassino: esta casa não mostra isso para a leitura." A 4casters não tem cassino (`cassinoVisivel: true`).
- **Depósitos e saques lidos da casa** (`monitor/transacoes.mjs`). Na leitura que o Lucas pede ("Ler todas as casas agora" ou "Abrir só a ..."), a extensão abre **antes das apostas** as páginas de transações de cada casa (marcador `ler-transacoes` no endereço): `transacoes-pagina.js` (dentro da página) copia só as respostas de transações; `transacoes.js` tira dados de carteira e cadastro (endereço, hash, e-mail, telefone, documento…) e manda ao fundo, que junta e envia com a primeira página de apostas (`paginas[].extras`). Página aberta pelo Lucas não lê transações.
  - Stake: tabelas de Depósitos e Saques (`/pt/transactions/deposits|withdrawals/banking`) e Minhas apostas → Cassino. Duel: `/transactions/deposits|withdrawals|bets-casino|other` (`/api/vN/user/transactions`). Weiss: caixa → histórico (`api.pay-socket.services`; o valor vem em unidades inteiras e é dividido por `10^currency.units`; conferido na primeira leitura real, 5/dez/2026). Betrebels: aba de pagamentos (clica `#tabbankinghistory`; **em teste**, o Lucas estava deslogado). MyStake: `/user/transactions` (operação 1 depósito, 2 saque; cassino = jogo fora do SportsBook). 1win: perfil → "Transaction history" (dois cliques: `sidebar-profile-button` e `profile-transactionHistoryButton`; a lista de apostas tem botões de cash out e continua sem clique). Cloudbet: a API não tem depósitos; a extensão abre `www.cloudbet.com/en/account/history` (só transações, `soTransacoes`; o resultado fica em `monitor/state.fora:cloudbet:<conta>` = `{em, cassino, movs dos últimos 30 dias}` e o coletor da API usa na conferência por 24 h).
  - Concluído = entra em Banca e dados → Saldo por casa (`settings/houses.txs`) **sem perguntar**: `{id: 'ext-<casa>-<id>', house, type: 'dep'|'saq', amount (R$), date, extId, account, source, orig: {currency, amount, rate}}`. Cripto/dólar convertido pela cotação da hora da transação (sem cotação agora: fica para a próxima leitura). Pendente ou cancelado não entra.
  - **Sem duplicar:** lançamento feito à mão (mesma casa, mesmo tipo, valor até 3% ou R$ 1, data até 1 dia) só ganha o `extId`. Lançamento lido da casa que o Lucas apaga no app vai para `settings/houses.apagadas` (o ID e "casa|ID da casa", até 500) e não volta; o app avisa isso na confirmação e mostra "lido da casa" na lista.
  - **Cotação dos depósitos em cripto/dólar:** a do dia da transação (Binance). Na primeira leitura real (5/dez/2026) o Lucas pediu 5,84, o preço em que comprou todo o USDT: os 5 depósitos (Duel 1, Cloudbet 4) foram corrigidos à mão (`orig.rate` 5,84, `orig.rateDoDia` = a do dia). O monitor nunca regrava um lançamento que já existe, então a correção fica; para outro valor num depósito futuro, apagar no app (não volta) e lançar à mão.
  - Primeira leitura de casa nova (simulação): só conta ("N depósitos/saques lidos (registrados ao confirmar)").
  - Telegram: "🏦 Stake principal: depósito +R$ 500,00 (03/12) registrado em Saldo por casa" junto da mensagem da leitura (ou sozinha). Registro do PC e resposta à extensão: só contagens.
  - A conciliação já descontava os depósitos/saques de `settings/houses`; agora eles chegam sozinhos, então o "sobrou/faltou" só aparece para o que a casa não mostra.
- **Marathonbet saiu do monitor** (conta restrita a saques): sem modo de aprendizado (`aprender-pagina.js`/`aprender.js` apagados; o `instalar-stake.ps1` apaga as cópias e os `aprender-*.json` do PC), sem `marathonbet.com` no manifest, fora da lista do app e do `EXTENSAO` (hoje no `relatorios.mjs`). Não havia conta dela em Contas monitoradas. As fichas antigas da Marathonbet ficaram como estavam.
- **Cota do Firestore:** por leitura pedida, 1 leitura de `settings/houses` (só se veio transação concluída) e 1 gravação (só o campo `txs`, só quando há lançamento novo); a Cloudbet pelo site grava 1 vez `monitor/state`. Nenhuma ficha lida. Turfe e cassino não leem nada.
- Testes: `monitor/test/transacoes.test.mjs` (leitores de transações de cada casa, registro sem duplicar, apagado não volta, conferência com turfe e cassino, programa do PC, simulação, Cloudbet pelo site, múltipla da Cloudbet casando, mensagem, `transacoes.js` num documento falso) e as listas de turfe nos testes de cada casa.

### Robô agendado no PC (casas que aceitarem)

- Programa em Node com Playwright, na pasta `robo/` do repositório. Um instalador cria a tarefa no Agendador de Tarefas do Windows: roda quando o PC liga e a cada 30 min enquanto ele estiver ligado. O Lucas não precisa abrir o Chrome nem os sites.
- Usa um navegador próprio, invisível e separado do Chrome do Lucas, com as sessões das casas salvas no PC. Entra em uma casa por vez, abre o histórico e o saldo e lê as respostas que o site recebe. Grava no Firestore só o que mudou.
- Nada se perde com o PC desligado: o histórico traz tudo, então uma aposta feita no celular entra na próxima verificação, já com o resultado se tiver liquidado.
- O acesso sai da internet de casa, com IP brasileiro. Por isso as casas sem API ficam no PC (robô ou extensão), e não no Actions.
- O robô não se disfarça de navegador comum. Se a casa recusar o robô, ela vai para a extensão no Chrome, como a Stake.
- **Modo configuração:** abre uma janela visível para o Lucas entrar na casa uma vez (a sessão fica salva). Na mesma janela, grava as respostas da casa num arquivo, que vai para o Claude Code escrever o leitor de uma casa nova. O Lucas não edita código.
- **Sessão caída ou código pedido:** se a senha da casa estiver salva, o robô tenta entrar de novo sozinho. Se a casa pedir código ou captcha, ele marca isso no Firestore e avisa no Telegram.
- Login no Firebase pela API REST, com o e-mail e a senha do app. A cada verificação, o robô grava a hora em `monitor/state`, para o alerta de robô parado.

### Print do bilhete: o que já existe, mais o menu Compartilhar

- A leitura por IA já está no app (Firebase AI Logic com o Gemini no plano gratuito).
- Novo: `share_target` no `manifest.webmanifest` e o tratamento no `sw.js`. No Android, o app aparece no menu Compartilhar e abre a tela Nova já com o print. A imagem não é salva em lugar nenhum.

### Casa nova: como dar acesso

Todo coletor segue o mesmo contrato: recebe os dados da casa e devolve apostas no formato padrão (`extId`, data, evento, mercado, odd, stake e retorno na moeda da casa, status) mais o saldo. Por isso, adicionar uma casa é só escrever o leitor dela.

1. No app, em Banca e dados → Contas monitoradas → Adicionar: casa, nome da conta, banca e moeda.
2. Se a casa tem API oficial de apostas: gerar a chave na casa e salvar como segredo no GitHub (`<CASA>_API_KEY`). O Claude Code escreve o coletor no mesmo padrão do da Cloudbet.
3. Se não tem: rodar o robô em modo configuração para essa casa, entrar uma vez, abrir o histórico e fazer uma aposta. O arquivo vai para o Claude Code, que escreve o leitor e acrescenta a casa à lista do robô. Se a casa barrar robô, como a Stake, o caminho é uma extensão no Chrome, como a da Stake.
4. Até o coletor ficar pronto, as apostas dessa casa entram pelo print.

**Importa o passado:** na primeira verificação de cada casa, o coletor lê todo o histórico que a casa mostrar e cria as fichas que faltam no app. O casamento evita duplicar o que já foi registrado à mão; fichas em dúvida ficam com o selo "conferir". Assim, casas que ainda não estão no histórico entram completas de uma vez.

## O que o monitor faz

Com as apostas chegando sozinhas, o monitor faz três coisas:

1. **Liquida sozinho.** Quando a casa liquida, o coletor troca `result` (win, loss, void, cashout e, quando a casa informa, halfwin/halfloss) e recalcula `profit` com a mesma regra do app (`calcProfit`). Isso cobre, de graça, o que a conferência por IA (`AI_CHECK_ON`) não faz no plano gratuito.
2. **Confere o saldo de cada conta (fase 6, feita em 4/dez/2026).** A cada leitura de saldo, a variação real (na moeda da casa) é comparada com a variação explicada pelas apostas feitas e liquidadas no período (stake e retorno na moeda da casa, os mesmos de `orig`). Se sobrar diferença acima de meia unidade, sai um alerta de depósito, saque ou aposta sem ficha. Funciona igual em reais e em cripto, sem cotação. Detalhes em "Conciliação de saldo (fase 6)".
3. **Avisa no Telegram.** Bot próprio criado no @BotFather, só para mandar os avisos. O próprio coletor, no PC, manda logo depois de cada verificação: aposta nova registrada pelo coletor, green ou red, ficha para conferir, diferença de saldo, sessão caída. O resumo de um período (hoje, 7 dias, 30 dias ou tudo), as apostas em aberto e o saldo saem quando o Lucas pede ao bot, mesmo com o PC desligado, e o aviso de coletor parado há mais de 36 h sai sozinho: tudo isso pela Central no Cloudflare (abaixo). Os limites que o app já tem (`settings/limits`: stopDay, stopWeek, maxStake) valem aqui também: aposta registrada pelo coletor que passa de um limite gera aviso.

## Histórico pelo Telegram (/historico, 3/dez/2026)

Pedido do Lucas: em vez do resumo automático das 23h, pedir o resumo quando quiser.

- **Como usa:** manda `/historico` ao bot (@BetinhoGDABot). O bot responde com os botões **Hoje**, **Semana**, **30 dias** e **Tudo**. Cada toque manda o resumo do período, já com os quatro botões embaixo para pedir outro.
- **Períodos** (fuso de Brasília, iguais à Análise do app): Hoje; Semana = **últimos 7 dias** (igual ao "7 dias" da Análise, para os números baterem); 30 dias = últimos 30 dias; Tudo = desde a primeira ficha.
- **O que vem:** número de apostas (green, red, devolvida, cashout, em aberto), lucro em R$ e u, ROI (lucro ÷ stake das liquidadas), acerto (greens ÷ greens + reds, meio green conta como green; devolvida e cashout ficam fora, como no app), em aberto (quantas e quanto está em jogo, R$ e u) e fichas para conferir. Depois, **por casa**: apostas, lucro R$ e u, ROI, acerto, em aberto e para conferir, da casa com mais apostas para a com menos. Ficha com `deletedAt` (lixeira antiga) não entra. Se houver fichas para conferir fora do período, um rodapé diz quantas há no app inteiro. Com mais de uma banca, cada banca vem separada (cada uma tem a sua unidade). Mensagem grande é cortada em "… (continua no app)".
- **Quem responde:** desde 6/dez/2026, a **Central no Cloudflare** (abaixo), pelo webhook do bot, mesmo com o PC desligado. De 3 a 6/dez/2026 respondia o PC (`monitor/bot.mjs`, tarefa "GestaoApostas - Bot do Telegram", `getUpdates` em laço), só com o PC ligado; saiu quando o bot passou para a Central.
- **Só para o Lucas:** só atende mensagem e toque vindos do chat dele (conversa privada, mesmo remetente, `TELEGRAM_CHAT_ID`). Qualquer outra pessoa é ignorada, sem resposta. `setMyCommands` com `scope: chat` põe os comandos no menu "/" só na conversa dele.
- **Mensagem atrasada:** comando com mais de 5 min não é respondido, para não chegar resposta fora de hora.
- **Dados:** só lê. Hoje/Semana/30 dias: `settings/banks` (unidades pela regra do app, `unitValueAt`), as fichas do período (`betsBetweenDates`) e `betsToReview`. "Tudo" sai das somas e contagens do Firestore, sem ler o histórico (ver "Central no Cloudflare").
- Mensagens em `monitor/relatorios.mjs` (o mesmo texto do bot do PC); testes em `central/test/central.test.mjs`.

### Apostas em aberto (/abertas, 4/dez/2026)

Pedido do Lucas: ver as apostas pendentes e quanto está em jogo.

- **Como usa:** manda `/abertas` ao bot, ou toca no botão **Em aberto**, que agora fica embaixo dos botões do /historico (e embaixo de cada resumo). O comando aparece no menu "/" da conversa dele.
- **O que vem:** quantas apostas estão em aberto, o total **em jogo** (R$ e u) e o **retorno possível** (stake × odd, R$ e u). Depois, **por casa** (a com mais apostas primeiro; quanto está em jogo nela) e, em cada casa, cada aposta pela data do jogo: data ("Hoje", "Amanhã" ou dd/mm), jogo, mercado @ odd e as **unidades apostadas** (na mesma tarde o Lucas pediu para tirar da linha de cada aposta a stake e o retorno em reais; os totais do topo e de cada casa continuam). Ficha com o selo "conferir" leva ⚠️. Com mais de uma banca, cada banca tem os seus totais (cada uma tem a sua unidade) e o topo mostra o total geral em R$. Ficha com `deletedAt` (lixeira antiga) não entra.
- **Lista grande:** vai em várias mensagens (até 5, sem partir uma aposta ao meio); os botões vão na última. Se nem 5 bastarem, a última termina em "… e mais N apostas em aberto: veja no app".
- **Só para o Lucas** e **só lê**, como o /historico. Lê `settings/banks` e as fichas com `result = pendente` (`openBets()`, uma consulta), com o cache de 10 min da Central.
- Testes: `central/test/central.test.mjs` e `monitor/test/emulador-rest.test.mjs` (a consulta das pendentes com as regras do Firestore).

## Aviso de coletor parado: cron-job.org (3 a 6/dez/2026, histórico)

- **Saiu em 6/dez/2026:** o aviso passou para a Central no Cloudflare (Cron Triggers). O `monitor.yml` foi apagado do repositório e o Lucas apagou a tarefa do cron-job.org, a chave do GitHub que ela usava e os segredos do monitor no GitHub. O resto desta seção fica só como registro.

- **O que aconteceu:** o agendamento do GitHub (`schedule` no `monitor.yml`) **nunca disparou** neste repositório. De 1/dez (workflow criado) a 3/dez/2026 a lista de execuções tem só as 2 rodadas à mão: nenhuma das ~40 do coletor de 15 min (antes de ser desligado), nenhum resumo das 23h, nenhuma checagem de parado. O workflow está ativo, o repositório é público e não é fork, os commits são do Lucas e o disparo à mão funciona. O GitHub não garante o agendamento e não mostra erro; não há conserto confiável do nosso lado.
- **Solução:** o **cron-job.org** (gratuito) chama a API do GitHub nos horários, como o botão "Run workflow":
  - `POST https://api.github.com/repos/olod2k/gestao-de-apostas/actions/workflows/monitor.yml/dispatches`
  - cabeçalhos `Accept: application/vnd.github+json`, `Authorization: Bearer <chave>`, `X-GitHub-Api-Version: 2022-11-28`, `Content-Type: application/json`
  - corpo `{"ref":"main","inputs":{"tarefa":"parado"}}`; resposta certa: **204**
  - todos os dias às **9h41, 15h41 e 21h41** (fuso America/Sao_Paulo); aviso por e-mail de falha ligado.
  - Chave: fine-grained token do GitHub, só deste repositório, só "Actions: Read and write", com a validade mais longa permitida (quando vencer, o cron-job.org avisa por e-mail).
- O `schedule` do GitHub continua no workflow como reserva (se um dia disparar junto, a fila do workflow e o `monitor/state.parados` evitam aviso repetido). O resumo das 23h saiu do agendamento; o botão "Run workflow" agora começa em `parado` e ainda tem `resumo` para rodar à mão.

## Central no Cloudflare: bot, agendamentos e conector

**Situação: em produção desde 6/dez/2026.** O bot de verdade (@BetinhoGDABot) responde pela Central, depois do modo de
teste com um segundo bot (@betinhoteste_bot, hoje sem webhook: desligado). Passo a passo de instalação, teste e
manutenção: `central/LEIA-ME.md`.

- **Por quê:** com o PC desligado o bot não respondia (o /historico rodava no PC), e o agendamento do GitHub nunca
  disparou (por isso o cron-job.org). Um Worker do Cloudflare no plano grátis faz tudo o que não depende do PC, num lugar só.
- **Fica no PC:** coletores da Cloudbet e da 4casters, a extensão do Chrome e o programa que grava as leituras, e os
  avisos imediatos das leituras (aposta nova, green/red, conferir, "Saldo não bate").
- **Vai para o Cloudflare** (`central/`): os comandos do bot por webhook (/historico com Hoje/Semana/30 dias/Tudo,
  /abertas e o botão "Em aberto", /saldo, /resumo, /semanal, /parado), os botões Depósito/Saque/Bônus/Ignorar dos avisos
  de saldo, o relatório semanal de saldo (domingo 21h), o aviso de coletor parado e o resumo do dia (23h, **desligado**;
  liga e desliga pelo /resumo).
- **Saiu (6/dez/2026, com o OK do Lucas):**
  - do repositório: `.github/workflows/monitor.yml` (aviso de parado, resumo e o `manter-ativo`, que só existia para o
    agendamento dele), `monitor/bot.mjs`, `copia.mjs` (cópia das fichas do bot), `resumo.mjs`, `firestore.mjs` (acesso
    com a conta de serviço; o `monitor/` ficou sem dependências), `robo/instalar-bot.ps1` e `desinstalar-bot.ps1`
    (rodado hoje, apagaria o menu "/" que a Central pôs no bot);
  - do PC: a tarefa "GestaoApostas - Bot do Telegram" e as sobras (`bot.log`, `bot.trava`, `fichas-bot.json` e as
    cópias dos arquivos acima; os instaladores dos coletores apagam essas cópias se acharem);
  - nas contas do Lucas (feito por ele): a tarefa do cron-job.org, a chave do GitHub que ela usava, os segredos
    `FIREBASE_UID`, `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` do GitHub (`CLOUDBET_API_KEY` já não existia) e o papel
    "Usuário do Cloud Datastore" da conta de serviço `github-apostas`, que agora só publica o site.
  - Com o webhook ligado, o `getUpdates` do PC daria erro 409: o PC só manda os avisos das leituras.

### Como funciona

- **Login do Lucas, não de administrador:** o instalador (`central/instalar-central.ps1`) entra com o e-mail e a senha
  do app que já estão no Gerenciador de Credenciais (`central/token.mjs`) e manda ao Cloudflare só o **token de
  renovação** do Firebase (`FIREBASE_REFRESH_TOKEN`). A Central troca esse token por um idToken de 1 hora
  (`securetoken.googleapis.com`, `refreshLogin` no `firestore-rest.mjs`), guarda só na memória e usa a API REST do
  Firestore: as regras valem (só `users/{uid}/**`). A conta de serviço `github-apostas` fica só para publicar o site.
  Trocar a senha do app invalida o token: o bot avisa "rode o instalar-central.ps1 -TrocarLogin". **Conector do Claude
  (próxima etapa):** vai no mesmo Worker (rota `/mcp`) e reaproveita `abrirFirestore()` (`central/src/firebase.mjs`).
- **Só o Lucas:** `POST /telegram` só aceita pedido com o cabeçalho `X-Telegram-Bot-Api-Secret-Token` igual ao segredo
  `TELEGRAM_WEBHOOK_SECRET` (o `secret_token` do `setWebhook`; comparação em tempo constante); depois, só mensagem de
  conversa privada com chat e remetente = `TELEGRAM_CHAT_ID`. O resto é ignorado em silêncio. Comando com mais de 5 min
  não é respondido; a mesma atualização duas vezes não é respondida duas vezes. As rotas `/admin/ligar|desligar|estado|rodar`
  (só para o instalador) exigem o cabeçalho `x-central-chave` com o mesmo segredo, que fica no PC em
  `GestaoApostas/central`. Menu "/" com `scope: chat`.
- **Segredos** (só por `wrangler secret bulk`, pela entrada padrão; nada no repositório, nada na tela):
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, `FIREBASE_REFRESH_TOKEN`. No PC: o token do bot de
  teste em `GestaoApostas/central-teste`; endereço e modo (nada secreto) em `%LOCALAPPDATA%\GestaoApostas\central.json`.
- **Leitura econômica** (nenhum comando lê o histórico inteiro; `allBets` nem é chamado):
  - Hoje/Semana/30 dias: fichas do período por data (`betsBetweenDates`) e as fichas para conferir. Resposta guardada no
    KV por 10 min com uma "marca" (a ficha com `updatedAt` mais recente, o registro de exclusão mais recente e a banca;
    2 consultas de 1 documento com um campo só): pedir de novo sem nada ter mudado custa ~3 leituras.
  - **Tudo:** soma e contagem do próprio Firestore (`runAggregationQuery`, 1 leitura a cada 1.000 fichas, mínimo 1):
    contagem, soma de stake e de lucro, greens, reds, cashouts e em aberto; lucro em u somado por época da unidade
    (`hist` da banca: `createdAt < until`). Por casa: uma consulta por grupo de nomes (`bookie IN [...]`, "Stake" e
    "stake " juntos). A lista de casas (pulando de nome em nome no índice, 1 leitura por casa) fica no KV e é renovada
    uma vez por dia, num dos agendamentos do coletor parado. Limite do plano grátis (50 pedidos por execução): as casas menores vão
    para "Outras N casas", e o total continua exato. Acerto por casa fica para os outros períodos. Soma com filtro pede
    índice composto: `firestore.indexes.json` (bookie+profit+stake, bookie+createdAt+profit, createdAt+profit,
    bankId+profit, bankId+stake, bankId+createdAt+profit), publicado pelo instalador com
    `firebase deploy --only firestore:indexes --non-interactive` (só acrescenta). Uns 20 a 30 leituras por pedido.
  - /abertas: só as pendentes (`openBets`), com o mesmo cache. /saldo: `settings/monitor`, `monitor/state` e os saldos
    (`balances`, uma ida), ~12 leituras. Coletor parado: 2 leituras.
- **/saldo e "Saldo não bate":** o PC guarda em `monitor/state.<casa>:<conta>.conc` o resultado da última leitura com
  saldo (`ultima: {em, estado, dif, moeda}`) e o último aviso (`aviso: {id, em, sobra, moeda, sobraBRL, sobraU, taxa,
  antes, depois}`; `conciliacao.mjs`). O /saldo mostra saldo, hora da leitura, "confere"/"esperando"/"não bateu" e os
  avisos sem resposta há até 30 dias, com botões. Botões (`callback_data` `sd:<ação>:<conta>:<aviso>`, até 64 bytes):
  Depósito ou Bônus quando sobrou, Saque quando faltou, e Ignorar. **Ignorar** só anota no KV. **Depósito/Saque/Bônus**
  pedem confirmação (`sc:`/`sx:`); se já existe um lançamento parecido em Saldo por casa (mesma casa e tipo, valor até
  3% ou R$ 1, de 3 dias antes a 1 dia depois; ex.: lido da casa pelo monitor), avisa e o botão vira "Registrar mesmo
  assim". Ao confirmar: cópia da lista `settings/houses.txs` no KV (`backup:houses:<ms>`, 90 dias) e gravação só do
  campo `txs` com a precondição `updateTime` (se o app ou um coletor gravou no meio, lê de novo e tenta mais uma vez).
  Lançamento `{id:'bot-<aviso>-<ação>', house, type:'dep'|'saq'|'bonus', amount (R$ pela cotação do aviso), date,
  account, source:'bot', orig?}`. O app ganhou o tipo **Bônus** em Saldo por casa (soma com os depósitos; etiqueta
  "pelo bot"). No modo de teste nada é gravado (só "🧪 Teste: gravaria …"); `/teste_saldo` mostra um aviso de exemplo
  que vive só no KV. Os avisos "Saldo não bate" que o PC manda trazem os mesmos botões (`tecladoDaColeta` no
  `avisos.mjs`, com o `avisoId` que o `conciliar()` devolve); se o Telegram estiver fora do ar, os botões esperam na
  fila junto com a mensagem.
- **Agendamentos** (Cron Triggers, UTC; 3 dos 5 grátis): `41 0,12,18 * * *` coletor parado (9h41, 15h41, 21h41), `0 0
  * * MON` semanal (domingo 21h), `0 2 * * *` resumo do dia (23h; sai só se ligado). Coletor parado: mesma regra de
  antes (Cloudbet e 4casters sem ler há mais de 36 h; repete a cada 24 h), mas quem já foi avisado fica no KV
  (`parados:<modo>`), não mais no `monitor/state` (a Central não grava no Firestore fora dos botões de saldo). Se a
  própria Central não consegue ler o app nesse horário, avisa uma vez por dia. Semanal: saldo de cada conta, variação
  desde o domingo anterior (base no KV `semanal:saldos`), lucro das apostas da semana e depósitos/saques/bônus da
  semana por conta, situação da conferência e avisos sem resposta. No modo de teste as mensagens agendadas chegam com
  "🧪 Teste da Central". `-Rodar parado|semanal|resumo` roda na hora, sempre manda e não guarda nada.
- **KV `CENTRAL`:** `config` (`{modo, resumoDiario}`), `parados:<modo>`, `falha-parado:<dia>`, `semanal:saldos`, `casas`,
  caches `cache:hist:<período>:<dia>`/`cache:abertas:<dia>` (10 min), `sd:<aviso>` (resposta, 120 dias), `backup:houses:<ms>` (90 dias),
  `teste:aviso` (1 dia). Bem abaixo de 1.000 gravações e 100 mil leituras por dia.
- **Código:** `central/src/` (`index.mjs` rotas e agendamentos, `comandos.mjs`, `dados.mjs`, `tudo.mjs`, `saldo.mjs`,
  `agenda.mjs`, `firebase.mjs`, `kv.mjs`), sem dependências, reaproveitando do `monitor/`: `formato.mjs` (Telegram e
  formatos, saiu do `avisos.mjs`), `relatorios.mjs` (mensagens do /historico, /abertas, resumo e parado, saíram do
  `bot.mjs` e do `resumo.mjs`), `comum.mjs`, `conciliacao.mjs` (`chaveMoeda`) e `firestore-rest.mjs` (novos:
  `refreshLogin`, `aggregate`, `queryOrdered`, `docWithTime`, `setHouseTxsIfUnchanged`, `balances`). O PC usa os
  mesmos arquivos (o `avisos.mjs` reexporta o `formato.mjs`). `wrangler.toml` (o instalador escreve o id do KV; não é segredo).
- **Trocar de bot (instalador):** o Cloudflare leva alguns segundos para usar um segredo novo. O `/admin/ligar` recebe
  o nome do bot esperado e responde 409, sem mexer no webhook, se ainda estiver com o anterior; o instalador tenta de
  novo a cada 10 s. O `getMe` do instalador tenta até 4 vezes (o Telegram às vezes não responde de primeira). Na
  primeira troca para o bot de verdade (6/dez/2026), sem isso, a Central ligou de novo o bot de teste (o webhook dele
  foi tirado à mão) e o instalador parou uma vez no `getMe`.
- **No PC, com o bot na Central:** o `telegram.ps1` (`-TrocarTelegram` dos instaladores) não procura o chat de um bot
  ligado na Central (o `getUpdates` daria 409): explica e não muda nada; se trocar para outro bot, lembra de rodar
  `instalar-central.ps1 -Producao`. Os desinstaladores dos coletores mantêm o login do app e o Telegram no Gerenciador
  de Credenciais enquanto existir `%LOCALAPPDATA%\GestaoApostas\central.json` (o instalador da Central usa os dois).
- **Testes:** `central/test/central.test.mjs` (Firestore em memória que recusa soma sem o índice do
  `firestore.indexes.json`; "Tudo" igual às contas do app; limite de 50 pedidos; cache; só o chat do Lucas; webhook sem
  segredo = 401; rotas admin; botões de saldo com cópia e precondição; modo de teste sem gravar; parado; semanal; resumo
  desligado) e `central/test/emulador.test.mjs` (emuladores: token de renovação, somas e contagens de verdade, marca,
  "Tudo", gravação com precondição). `cd central && npm test`; `npm run conferir` monta sem publicar (~88 KB).

## Segurança

O repositório é público: qualquer um pode ver o código, mas os segredos e os dados ficam fora dele.

- **Segredos fora do código:** no GitHub Secrets só fica `FIREBASE_SERVICE_ACCOUNT`, para publicar o site (os do monitor foram apagados em 6/dez/2026). Na Central, segredos do Cloudflare (`wrangler secret bulk`): token do bot, chat, chave do webhook e o token de renovação do login do app. Nunca no código, no `index.html` ou em `settings/`.
- **No PC, segredos só no Gerenciador de Credenciais do Windows:** a chave da Cloudbet, o login do app do coletor no PC, o token do bot do Telegram (os alertas das leituras saem do PC) e a chave das rotas de instalação da Central. O Lucas digita no instalador; os registros locais (`cloudbet.log`, `stake.log`…) também só têm contagens.
- **O bot só responde ao Lucas.** A Central só aceita pedido do Telegram com o cabeçalho secreto do webhook e só atende mensagem do chat do Lucas (conversa privada, mesmo remetente); o resto é ignorado sem resposta. Os comandos só leem; só os botões de saldo gravam, depois de confirmar e com cópia antes. Os comandos aparecem no menu "/" só na conversa dele.
- **Registros sem valores.** Os logs do Actions (publicação do site) são públicos; os registros dos coletores e da Central também só têm contagens ("2 novas, 1 liquidada"), nunca valores, eventos, saldos ou IDs.
- **O workflow do site dispara só por push na `main` ou à mão**, nunca por pull request. Assim, um fork não chega aos segredos.
- **Conta de serviço só com o necessário.** A `github-apostas` foi criada só para o GitHub e, desde 6/dez/2026, tem 2 papéis: Administrador do Firebase Hosting e Leitor de chaves de API (publicar o site a cada mudança na `main`). O papel Usuário do Cloud Datastore (gravar no Firestore) saiu junto com o aviso pelo GitHub: nenhuma automação entra no Firestore com chave de administrador. O JSON fica só no GitHub Secrets e a cópia baixada é apagada. Se vazar, revogar a chave no console e gerar outra.
- **Regras do Firestore primeiro** (pendência 3 do CLAUDE.md): cada usuário só lê e grava `users/{uid}/**`. Todas as automações (PC e Central) entram com o login do Lucas, então as regras valem para elas.
- **App Check:** se a exigência for aplicada no Firestore, o PC e a Central param de ler e gravar. A exigência fica só no AI Logic.
- **A chave de Trading da Cloudbet também permite apostar.** O coletor usa só os endpoints de leitura (histórico, status e saldo). Só o módulo opcional de apostas automáticas usa o de apostar.
- **Sessões e senhas das casas ficam só no PC.** As sessões ficam na pasta de perfil do robô; as senhas, se o Lucas quiser salvar, no Gerenciador de Credenciais do Windows. Nada disso vai para o repositório, o Firestore ou o GitHub.
- **A extensão só lê.** Ela não tem acesso fixo a sites (sem `host_permissions` nem `tabs`: não vê os endereços das abas). Permissões (2.0): `nativeMessaging`, `storage`, `alarms` (só o prazo de cada casa na leitura pedida), `activeTab` (o endereço da aba em que o Lucas tocou "Usar esta aba como Melbet") e `scripting` (só para registrar os leitores da Melbet nesse endereço; nenhum `executeScript`). O acesso a outro site é opcional e o Chrome pergunta ao Lucas: só o endereço da Melbet que ele escolher. A política dela bloqueia qualquer conexão (`connect-src 'none'`) e os leitores só rodam em `stake.com/*my-bets/sports*`, `duel.com`, `weiss.bet`, `betrebels.com`, no endereço da Melbet escolhido, em `mystake.com`, em `1win.com` e, nas páginas de transações abertas pela leitura pedida, `transacoes-pagina.js`/`transacoes.js` nessas casas e em `www.cloudbet.com` (5/dez/2026; a Marathonbet saiu); na stake.com toda roda só o vigia, que olha o endereço da aba e mais nada). Na Duel e na Weiss, o trecho de dentro da página só observa as respostas que a página recebeu (não pede nada, não muda pedido nem resposta), e os únicos cliques são nos filtros da própria lista de apostas ("All" na Duel; "Processado" e "Aberto" na Weiss; "Settled" e "Open" na Betrebels), só quando a página foi aberta pela extensão ("Ler todas as casas agora" ou "Abrir só a ..."). Na Melbet, nenhum clique. Na MyStake, nenhum clique na lista; só o "Log in" do topo, que abre o formulário, numa leitura pedida sem login. Na página aberta pelo Lucas, nenhum clique: só o que a página mostrar (na Stake pelo menu do site, a aba dele é recarregada uma vez, como um F5). Nas páginas de transações, só copiam as respostas de transações e tiram carteira e cadastro antes de mandar; cliques só na aba de pagamentos da Betrebels e no perfil → "Transaction history" da 1win. Não guarda senha nem sessão: usa o login que já está no Chrome. Só ela (ID fixo pela chave do manifest) pode chamar o programa do PC.

## Orçamento das cotas gratuitas

O monitor usa cerca de 1% das cotas diárias do Firestore. O que mais lê continua sendo a sincronização completa do próprio app, que relê o histórico inteiro uma vez por semana em cada aparelho. Até 4/dez/2026 eram ~4,3 mil fichas (contando a lixeira) e uma vez por dia; desde 5/dez/2026, sem lixeira, são ~200 fichas (ver "Sem lixeira e juntar duplicadas").

**A cota de leituras acabou em 4/dez/2026 (~13h15):** o Firestore passou a responder `HTTP 429 RESOURCE_EXHAUSTED` ("Quota exceeded") para toda leitura (o login do app continua funcionando; ler as fichas, não). No plano grátis (Spark) a cota volta à meia-noite do horário do Pacífico (**5h de Brasília**); naquele dia as leituras já voltaram por volta das 18h (a hora exata não foi medida). Enquanto isso: os coletores da Cloudbet e da 4casters falham a cada 30 min (conta como falha passageira, então o Telegram avisa só depois de 2 h e avisa quando voltar), o bot responde "Não consegui ler o app agora" e a sincronização do app não traz nada novo. Desde então o `describe()` explica esse erro como "limite de uso… se continuar, a cota grátis do dia acabou e volta às 5h de Brasília". Cada leitura do histórico inteiro gastava **~4,3 mil** das 50 mil (eram 4.322 fichas contando a lixeira, não 2,6 mil; desde 5/dez/2026, sem lixeira, ~200): sincronização completa de cada aparelho (1 vez por dia), "Tudo" do /historico, prévias das correções `corrigir-*` e scripts de conferência.
- **Investigação (4/dez/2026), pelos registros do PC e das sessões do Claude** (o console do Firebase, Firestore → Uso, daria o número exato por hora): (1) **~22 mil (≈ 43%) foram scripts de conferência das sessões do Claude** que leram o histórico inteiro 5 vezes entre 12h25 e 13h13 (1win, cashouts, MyStake duas vezes e a prévia do `corrigir-mercados`, que foi a que estourou); (2) a sincronização completa do app, ~4,3 mil por aparelho por dia; (3) as simulações da primeira leitura de casa nova: cada página que chega roda tudo de novo e relê todas as fichas do período das apostas (MyStake: 10 vezes as fichas de 20/nov a 3/dez; 1win: 4 vezes); (4) o resto (coletores a cada 30 min, bot, avisos) é pouco: só o estado e as fichas que mudaram. O PC ficou desligado até 12h07, então a manhã foi só do app nos aparelhos.
- **Daqui para frente:** sessões do Claude e scripts usam consultas filtradas (`betsOfHouse`, `openBets`, `betsBetweenDates`, `getBets`), nunca o histórico inteiro, e o `corrigir-mercados` já lê só as fichas da Cloudbet.

**Mudanças para gastar menos leituras (4/dez/2026, pedido do Lucas):**

| Onde | Antes | Agora |
| --- | --- | --- |
| App: download completo | todas as fichas (~4,3 mil) a cada 24 h em cada aparelho | a cada **7 dias** por aparelho, no primeiro uso ou pelo botão **"Baixar tudo de novo"** (Banca e dados → Sincronização na nuvem); no resto, só o que mudou, com folga de 10 min para relógios diferentes (`FULL_SYNC_INTERVAL_MS`, `SYNC_MARGIN_MS`) |
| App: ao voltar para a aba | configurações + o que mudou (~7 leituras) a cada 30 s de troca de foco | com o tempo real ligado, no máximo a cada **5 min** (sem ele, 30 s) |
| Bot do PC (até 6/dez/2026): "Tudo" e os outros botões | "Tudo" relia o histórico inteiro a cada toque | **cópia das fichas no PC** (`monitor/copia.mjs`, `fichas-bot.json`): o primeiro "Tudo" lê inteiro; depois, cada pedido busca só o que mudou (`betsUpdatedSince` e `tombstonesSince`, 2 consultas) e responde da cópia; relê inteira a cada 7 dias. Antes do primeiro "Tudo", os outros botões usam as consultas filtradas |
| Coletores: casar aposta nova | lia todas as fichas entre o dia da primeira e o da última aposta nova | só os dias das apostas (data da aposta e do jogo, ±1 dia), em faixas (`faixasDeDias`/`fichasDosDias` no `comum.mjs`) |
| Extensão: simulação da primeira leitura | cada página que chegava relia tudo (MyStake: 10 vezes) | o que a simulação leu fica no PC por 15 min (`monitor/cache.mjs`, `cache-<casa>.json`); a leitura que grava lê fresco e apaga o cache |
| Mensagem da leitura no Telegram | lia as fichas de segunda-feira em diante sempre que havia novidade | só o que a mensagem usa: stop da semana ligado → desde segunda; só o do dia → desde hoje; sem stop → só as de hoje e só se houve green/red; senão, nenhuma |

Estimativa depois disso, num dia normal: app ~1,5 mil por aparelho (o download semanal dividido pelos dias + conferências), coletores e extensão ~600, bot poucas dezenas: **uns 3 a 5 mil por dia, menos de 10% da cota grátis**. O que ainda pode estourar: scripts e sessões lendo o histórico inteiro várias vezes, ou "Baixar tudo de novo" apertado muitas vezes no mesmo dia (cada um ~4,3 mil até 4/dez/2026; ~200 desde que a lixeira foi apagada em 5/dez/2026).

**Plano pago (Blaze), se um dia precisar:** paga só o que passar da cota grátis, que continua a mesma. Leitura extra custa cerca de US$ 0,03 a 0,06 por 100 mil, conforme a região do banco ([Firebase](https://firebase.google.com/docs/firestore/pricing), [Google Cloud](https://cloud.google.com/firestore/pricing)): um dia como 4/dez/2026 (um pouco acima de 50 mil) sairia por menos de 1 centavo de dólar. Exige cartão e não tem teto de gasto (só alertas de orçamento). Também libera a conferência de resultados pelo Gemini com pesquisa Google (`AI_CHECK_ON`).

| Serviço | Cota gratuita | Uso estimado do monitor |
| --- | --- | --- |
| GitHub Actions | Sem cobrança de minutos em repositório público, nos runners padrão ([GitHub](https://docs.github.com/en/actions/reference/usage-limits-billing-and-administration)) | só a publicação do site, a cada mudança no app (o coletor da Cloudbet saiu em 3/dez/2026 e o aviso de parado em 6/dez/2026) |
| Firestore, leituras | 50 mil por dia ([Firebase](https://firebase.google.com/pricing)) | até 500 por dia (estado, casamento, alertas) |
| Firestore, gravações | 20 mil por dia ([Firebase](https://firebase.google.com/pricing)) | até 200 por dia (só o que muda) |
| Firestore, armazenamento | 1 GiB ([Firebase](https://firebase.google.com/pricing)) | alguns KB a mais |
| Gemini pelo AI Logic | faixa gratuita, com limite de chamadas | igual a hoje: uma chamada por print |
| API da Cloudbet | sem plano pago ([sportsapis.dev](https://sportsapis.dev/apis/cloudbet)) | 48 verificações por dia (a cada 30 min, com o PC ligado) |
| Telegram Bot API | gratuita | algumas mensagens por dia; os comandos chegam à Central pelo webhook |
| Cloudflare Workers, Cron Triggers e KV (Central) | plano grátis ([Cloudflare](https://developers.cloudflare.com/workers/platform/limits/)): 100 mil pedidos por dia, 5 Cron Triggers, KV com 100 mil leituras e 1 mil gravações por dia | alguns pedidos por comando, 3 dos 5 agendamentos, algumas dezenas de gravações no KV por dia |
| Firestore, leituras da Central | dentro dos 50 mil por dia | Hoje/Semana/30 dias: só o período, com cache de 10 min; "Tudo": somas e contagens (uns 20 a 30), nunca o histórico inteiro; coletor parado: 2 |
| Robô no PC (Node e Playwright) | software livre, roda no próprio PC | só a energia do PC, que já fica ligado |

No plano Spark, cota estourada desliga o produto até o período virar, em vez de gerar cobrança ([Firebase](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)).

## Fases de implementação

Sete fases e uma reserva, cada uma útil sozinha, indo da mais segura à mais trabalhosa. Uma fase por conversa no Claude Code.

1. **Base.** Regras do Firestore cobrindo `users/{uid}/**`. O app passa a ler os campos novos (conta na ficha, filtro por `source`, selo "conferir"). Tela "Contas monitoradas" em Banca e dados, para adicionar qualquer casa, gravando `settings/monitor`.
   - Pronto quando: uma ficha com `extId` e `review` aparece com o selo, e o simulador de regras nega leitura a outro usuário.
2. **Cloudbet pelo Actions.** `monitor/cloudbet.mjs`, o workflow a cada 15 min, o casamento com fichas existentes e a conversão exata para R$ pela cotação do momento da aposta. O contrato comum dos coletores nasce aqui, para as próximas casas reaproveitarem.
   - Pronto quando: uma aposta nova na Cloudbet aparece no app em até 15 min, sem duplicar ficha feita à mão ou pelo print, e vira green ou red sozinha.
   - Situação (2/dez/2026): código, workflow e testes prontos (`monitor/`, `.github/workflows/monitor.yml`). No primeiro teste, a Cloudbet recusou os servidores do GitHub (HTTP 403; de um IP do Brasil ela responde). O agendamento no Actions ficou desligado e a Cloudbet foi para o plano B: o mesmo coletor rodando no PC (`robo/instalar-cloudbet.ps1`), pelo Agendador de Tarefas do Windows enquanto o PC está ligado e o Lucas logado (a cada 15 min; a cada 30 min desde 3/dez/2026). No PC ele entra com o login do app (as regras do Firestore valem) e, como o DNS da operadora não resolve a Cloudbet, usa um DNS público só para ela.
3. **Alertas no Telegram.** Avisos enviados pelo coletor do PC (aposta nova, green ou red, conferir, limite, saldo, sessão caída). No GitHub Actions, só o resumo das 23h e o aviso de robô parado, lendo o Firestore.
   - Pronto quando: um green ou red da Cloudbet chega no Telegram minutos depois de liquidar, o resumo das 23h chega mesmo com o PC desligado, e o log do Actions não mostra nenhum valor.
   - Situação (2/dez/2026): código e testes prontos (`monitor/avisos.mjs`, `monitor/resumo.mjs`, `robo/telegram.ps1`, job `alertas` em `.github/workflows/monitor.yml`). No PC, o token do bot e o número do chat ficam no Gerenciador de Credenciais (o instalador acha o chat sozinho); no GitHub, nos segredos `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID`. A diferença de saldo entra com a conciliação (fase 6). Na Stake não há sessão de robô para cair: a extensão usa o login do próprio Chrome.
   - Mudança (3/dez/2026, pedido do Lucas): o agendamento do GitHub nunca disparou (abaixo, "Aviso de coletor parado"), então o resumo das 23h nunca chegou. O resumo saiu do agendamento e virou o /historico no bot, respondido pelo PC (abaixo, "Histórico pelo Telegram"). A checagem de coletor parado (9h41, 15h41 e 21h41) passou a ser chamada pelo cron-job.org.
   - Mudança (6/dez/2026, pedido do Lucas): o bot, o resumo e o aviso de coletor parado foram para a Central no Cloudflare (ver "Central no Cloudflare"); o `monitor.yml` e o cron-job.org saíram.
4. **Stake.** Plano original: robô no PC (Node e Playwright) a cada 30 min. Trocado pela extensão no Chrome, porque a Stake barra navegador controlado por programa.
   - Pronto quando: uma aposta feita no celular na Stake aparece no app na próxima leitura da extensão no Chrome do PC (ao abrir o Chrome, de 3 em 3 h, às 22h45 ou quando ele abre Minhas apostas), sem duplicar as fichas `imp_`.
   - Situação (2/dez/2026): extensão (`robo/extensao`), programa do PC (`monitor/stake.mjs`, `monitor/stake-leitor.mjs`), instalador (`robo/instalar-stake.ps1`) e testes prontos. O caminho todo (página, extensão, programa do PC, simulação, gravar) foi testado num Edge de teste com uma página falsa e banco falso. Primeiro uso real em 2/dez/2026: 20 apostas, 14 fichas novas e 6 ligadas às que ele já tinha.
   - Descoberto no caminho: a Stake recusa navegador controlado (invisível ou visível, com ou sem o WARP), e o captcha do login também. O WARP não muda o país (a Cloudflare continua vendo BR) e não é preciso para a Stake.
5. **Duel, Weiss e as próximas casas.** Duel (duel.com/sports) e Weiss (weiss.bet): primeiro testar se a casa aceita o robô; se barrar navegador automático, usar a extensão, como na Stake, sem nunca disfarçar o robô. O Lucas usa o modo configuração em cada casa, e o Claude Code escreve o leitor. Mesmos cuidados da Stake: só leitura, sem guardar a senha da casa, primeira leitura em simulação, cassino ignorado. O mesmo caminho vale para qualquer casa adicionada depois.
   - Pronto quando: o teste da fase 4 passa em cada casa nova.
   - Situação (2/dez/2026): Duel e Weiss pela extensão (`duel-pagina.js`/`duel.js`, `weiss-pagina.js`/`weiss.js`), leitores (`monitor/duel-leitor.mjs`, `monitor/weiss-leitor.mjs`), o mesmo programa do PC (`monitor/stake.mjs`, agora para as três casas) e testes prontos. Testado: a extensão de verdade num Edge de teste (ID fixo, a parte de dentro da página pegou uma resposta real da Altenar) e, na Weiss logada, os dois cliques nas abas trazendo as duas listas. Nenhum endereço precisou do DNS público (a internet do Lucas resolve duel.com, weiss.bet, sptpub.com e biahosted.com). Primeiro uso real em 2/dez/2026 (abaixo). Falta, se ele quiser, o teste do login do Google na janela do robô (Weiss).
   - Primeiro uso real (2/dez/2026): Stake gravou 20 apostas (14 novas, 6 ligadas às fichas que ele já tinha), Duel 3 e Weiss 5 ligadas. Mas na Duel e na Weiss a primeira leitura veio vazia ("não abriram na parte certa") e o Lucas teve de clicar nas abas: o clique automático no "All" da Duel não achava o botão (na página de verdade ele fica um nível mais fundo do que o previsto) e o da Weiss não esperava a lista, que demora ~10 s. Corrigido na versão 1.3.0, que também passou a ler sozinha e a avisar a falta de login.
   - Versão 1.4.0 (2/dez/2026): leitura sozinha ao abrir o Chrome, de 3 em 3 h e às 22h45 (em vez de a cada 30 min) e leitura quando o Lucas abre Minhas apostas. Testada num Edge de teste aberto normalmente: horários marcados certos, leitura de 1 minuto começando sozinha numa janela minimizada que nunca pegou o foco, a parte da Duel presente desde a página inicial e continuando em Esportes, e a troca de endereço da Stake para Minhas apostas disparando a leitura só da Stake. Testado num Edge de teste com a extensão de verdade (sem login): janela minimizada com as três casas do começo ao fim, "não está logado" na Duel e na Weiss, Stake fechando no limite de tempo, janela fechada no fim. O Windows cria a janela normal mesmo pedindo minimizada; a extensão minimiza de novo nos primeiros segundos.
   - Extensão 2.0 (3/dez/2026, pedido do Lucas): só lê quando ele pede (página aberta por ele ou "Ler todas as casas agora" numa aba no fundo que fecha no fim), sem a janela da leitura; aviso de login caído no Telegram (1 por dia e casa); Melbet (endereço escolhido na janelinha); MyStake e Marathonbet em aprendizado; data da ficha = data do jogo; saldo de todas as casas. Testes: `monitor/test/extensao-fundo.test.mjs`, `melbet.test.mjs`, `datas.test.mjs`.
   - Extensão 2.2.0 (3/dez/2026): leitor da MyStake (programa do PC versão 5). Teste: `monitor/test/mystake.test.mjs`. Falta o primeiro uso real no Chrome do Lucas.
   - Extensão 2.3.0 (4/dez/2026): leitor da 1win (programa do PC versão 6). Teste: `monitor/test/onewin.test.mjs`. Primeiro uso real em 4/dez/2026: 17 lidas, 17 fichas novas, conta "1win principal" criada.
   - Extensão 2.4.1 (5/dez/2026): a 1win abre com `?ler-apostas=1` em vez de `#ler-apostas` (com o `#` a 1win voltava para a tela inicial e o "Ler todas as casas" não lia a 1win). Programa do PC continua na versão 6.
   - Extensão 2.4.0 (4/dez/2026): a janelinha diz que, depois da primeira leitura, cada leitura grava sozinha ("Gravado no app: …"); o Telegram começa cada mensagem de leitura pelo resumo da casa; o bot ganhou o /abertas. Programa do PC continua na versão 6 (a conversa com a extensão não mudou).
6. **Conciliação de saldo.** Comparação da variação de saldo por conta, com alerta.
   - Pronto quando: um depósito não registrado gera alerta.
   - Ajustes (5/dez/2026, extensão 2.5.0, programa do PC versão 7): múltiplas da Cloudbet, turfe e cassino na conta do saldo, depósitos e saques lidos da casa, Marathonbet fora (ver "Ajustes da fase 6").
   - Situação (4/dez/2026): feita para todas as casas (`monitor/conciliacao.mjs`, ver "Conciliação de saldo (fase 6)"), testada com casas e banco simulados (`monitor/test/conciliacao.test.mjs`). Nada a fazer fora do código (nenhuma chave, índice ou clique no console). Arquivos copiados para o PC no mesmo dia; o ponto de partida de cada conta é a primeira leitura com saldo depois disso (Cloudbet e 4casters sozinhas; nas casas da extensão, um "Ler todas as casas agora").
7. **Menu Compartilhar.** `share_target` no manifest e no `sw.js`.
   - Pronto quando: compartilhar um print no Android abre a tela Nova já lendo o bilhete.
8. **Reserva: acordar o PC da suspensão.** Só se a verificação ao ligar não bastar. Tarefa extra no Agendador com "Executar estando o usuário conectado ou não" e "Acordar o computador para executar esta tarefa", em horários fixos (por exemplo, 12h e 18h), e o PC volta a suspender ao terminar. Se o login do Windows for por PIN, o Agendador pede a senha da conta Microsoft.
   - Pronto quando: com o PC em suspensão, a verificação das 12h roda e o PC volta a dormir.

### Como levar ao Claude Code

Exporte este doc em Markdown e salve como `docs/monitor.md` no repositório (ou cole o texto na primeira mensagem). Depois, para cada fase:

```
Leia docs/monitor.md e o CLAUDE.md. Implemente só a fase N do plano.
Regras: custo zero (Firebase Spark, sem Cloud Functions, sem Cloud Storage), nenhum campo atual do Firestore muda, segredos fora do repositório (Gerenciador de Credenciais no PC, segredos do Cloudflare na Central), registros sem valores.
Antes de programar, me explique em linguagem simples o que eu preciso fazer fora do código (chaves, segredos, cliques no console) e espere eu confirmar.
No fim, rode os testes de tests/, atualize o CLAUDE.md e me diga como testar no celular e no PC.
```

## Módulo opcional: apostas automáticas na Cloudbet

Quando um tipster liberado manda uma tip, o PC copia a aposta na Cloudbet em segundos, pela API oficial, se a odd e o saldo permitirem. Fica só na Cloudbet porque a API dela foi feita para apostar por programa; nas outras casas, robô apostando viola os termos. Vem depois das fases 1 a 4.

Como funciona, a cada mensagem:

1. **Ouve o Telegram:** um programa no PC, ligado à conta do Lucas no Telegram (Telethon ou GramJS, com `api_id` gratuito de my.telegram.org), recebe as mensagens dos grupos dos tipsters. Roda junto com o robô, enquanto o PC estiver ligado.
2. **Filtra:** só segue tipsters da lista de liberados, em `settings/autobet`.
3. **Entende a tip:** o Gemini (faixa gratuita) lê o texto e o print e devolve evento, mercado, odd, stake em unidades e um grau de certeza. Qualquer dúvida faz o módulo pular a tip.
4. **Acha o mercado:** procura o evento e o mercado no Feed da Cloudbet. Se não achar exatamente o mesmo mercado, pula.
5. **Confere antes de apostar:** saldo suficiente; odd atual pelo menos igual à do tipster menos a tolerância (ex.: 0,05); limites do app (`settings/limits`: stopDay, stopWeek, maxStake) e o teto diário do módulo; a mesma mensagem ainda não apostada.
6. **Aposta:** stake = unidades × valor da unidade, convertido para a moeda da conta, com o preço mínimo travado na própria chamada. Se a odd mudar na hora, a Cloudbet recusa e nada é apostado.
7. **Registra e avisa:** cria a ficha no app (`source: "api"`, com `extId`) e manda no Telegram o que apostou, ou por que pulou.

Regras do módulo:

- **Começa em modo simulação:** faz tudo, menos a aposta, e avisa "apostaria X". Só vira valendo quando o Lucas ligar, depois de conferir as simulações por uns dias.
- **Comandos no bot do Lucas:** /pausar para tudo na hora, /retomar, /status.
- **Tetos próprios:** stake máxima por aposta e total por dia, além dos limites do app.
- **Tip que chega com o PC desligado é perdida.** Ao ligar, o módulo não aposta em tip antiga.
- **Custo:** zero. Telegram, Gemini na faixa gratuita, API da Cloudbet e o PC.

Pronto quando: em simulação, 20 tips seguidas saem com o mercado e a odd certos; valendo, uma tip vira aposta na Cloudbet e ficha no app em menos de 1 minuto, e /pausar impede a próxima.

## Riscos e plano B

Nenhum risco abaixo gera custo; o pior caso é uma fonte parar de chegar até o leitor ser ajustado, e o print cobre o intervalo.

| Risco | Como aparece | Plano B |
| --- | --- | --- |
| A Cloudbet recusa chamadas vindas do GitHub | erro no primeiro teste da fase 2 | rodar o coletor da Cloudbet no robô do PC |
| O Cloudflare deixa de chamar um agendamento ou o webhook cai | o aviso de parado ou o semanal não chega; o bot não responde | `instalar-central.ps1 -Estado` mostra o webhook e o último erro; `-Rodar parado` roda na hora; rodar o instalador sem opções religa o webhook |
| O login guardado na Central deixa de valer (senha do app trocada) | o bot responde que o login do app guardado na Central não vale mais | `instalar-central.ps1 -TrocarLogin` |
| PC desligado | o bot continua respondendo (Central), mas Cloudbet e 4casters param de ler | o aviso de coletor parado chega depois de 36 h; ligar o PC |
| A casa muda o site e o leitor quebra | as apostas da casa param de chegar e a conciliação acusa diferença | nova captura no modo configuração, e o Claude Code atualiza o leitor; enquanto isso, print |
| A sessão cai ou a casa pede código ou captcha | aviso de sessão caída no Telegram | entrar uma vez pelo modo configuração |
| O robô para (PC não ligou, tarefa desativada, senha do Windows mudou) | aviso de robô parado há mais de 36 h | conferir a tarefa no Agendador; ligar a reserva da fase 8 |
| O casamento liga a ficha errada | odd ou stake diferente na ficha | só casa sozinho quando há uma candidata; senão, selo "conferir" |
| A casa barra navegador controlado por programa (anti-robô, como a Stake) | o site recusa o robô, o captcha não carrega | extensão no Chrome do Lucas, que só lê a página que ele mesmo abre (fase 4) |
| A Stake deixa de mandar as apostas no HTML da página | a extensão diz "Não achei apostas nesta página" com detalhes técnicos | o Claude Code ajusta a extensão (ler a lista na tela); enquanto isso, print |
| Termos de uso das casas sobre automação | aviso ou limitação na conta | o robô só lê histórico e saldo, nunca aposta, verifica no máximo a cada 30 min, uma casa por vez, da internet de casa |
| A faixa gratuita do Gemini muda | a leitura de print falha | o app já tenta os modelos reservas (`AI_MODELS`), e colar a linha de outra IA continua funcionando |

**Endereços das casas:** stake.com (saldo em reais), duel.com/sports, weiss.bet, betrebels.com (reais), mystake.com, 1win.com (lista pelo servidor de esportes api-gateway.top-parser.com) e a API da 4casters (api.4casters.io). Coletores e extensão pedem permissão só nesses sites.
