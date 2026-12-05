# Sincronização com a nuvem simulada (cota de leituras do Firestore, 4/dez/2026): download completo só no primeiro uso,
# a cada 7 dias ou pelo botão "Baixar tudo de novo"; no resto, só o que mudou, com folga de 10 min para relógios.
import asyncio, os, sys
from playwright.async_api import async_playwright
from comum import HERE, APP, chrome, xlsx_js, confere, falhas
os.chdir(HERE)
XLSX_JS = xlsx_js()
MOCK = r"""
window.__c = { load:0, since:[], deleted:0, watch:0, removidas:[], limpeza:[], salvas:[] };
const ficha = (id) => ({ id, date:'2026-12-01', bookie:'Stake', team1:'A', team2:'B', teams:'A x B', market:'', sport:'Futebol',
  kind:'simples', result:'win', stake:10, odd:2, profit:10, createdAt:1, updatedAt:1 });
// Nuvem simulada: as fichas de '__remoto' (se houver), senão a e b.
const remoto = () => { try{ return JSON.parse(localStorage.getItem('__remoto')) || null; }catch(e){ return null; } };
window.cloudBets = { configured:true, user:{ email:'teste@exemplo.test' },
  load: async () => { window.__c.load++; return remoto() || [ficha('a'), ficha('b')]; },
  loadSince: async (ms) => { window.__c.since.push(ms); return []; },
  loadDeletedSince: async () => { window.__c.deleted++; return []; },
  watch: () => { window.__c.watch++; return () => {}; },
  removeMany: async (ids) => { window.__c.removidas.push(...ids); },
  pruneTombstones: async (ms) => { window.__c.limpeza.push(ms); return 0; },
  loadSetting: async () => null, saveSetting: async () => {}, save: async (b) => { window.__c.salvas.push(b.id); },
};
"""
errs = []
DIA = 24 * 3600 * 1000

async def abrir(ctx, preparar=None):
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.goto(APP)
    if preparar:
        await pg.evaluate(preparar)
        await pg.reload()
    await pg.wait_for_timeout(800)
    return pg

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=chrome(), args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 1280, 'height': 900})
        async def route(r):
            u = r.request.url
            if 'cdnjs' in u: await r.fulfill(body=XLSX_JS, content_type='application/javascript')
            elif u.startswith('file://'): await r.continue_()
            else: await r.abort()
        await ctx.route('**/*', route)
        await ctx.add_init_script(MOCK)

        pg = await abrir(ctx, 'localStorage.clear()')
        c = await pg.evaluate('window.__c')
        confere('aparelho novo: baixa tudo uma vez', c['load'] == 1, c)
        confere('aparelho novo: liga o tempo real', c['watch'] == 1, c)
        await pg.close()

        agora = await ctx.new_page(); ms = await agora.evaluate('Date.now()'); await agora.close()
        last = ms - 3600 * 1000
        pg = await abrir(ctx, f"localStorage.setItem('apostas_last_full_sync_v1', '{ms - 2*DIA}'); localStorage.setItem('apostas_last_sync_v1', '{last}')")
        c = await pg.evaluate('window.__c')
        confere('2 dias depois: não baixa tudo', c['load'] == 0, c)
        confere('2 dias depois: só o que mudou (desde a última - 10 min)', len(c['since']) == 1 and c['since'][0] == last - 10 * 60 * 1000, c)
        await pg.close()

        pg = await abrir(ctx, f"localStorage.setItem('apostas_last_full_sync_v1', '{ms - 8*DIA}'); localStorage.setItem('apostas_last_sync_v1', '{last}')")
        c = await pg.evaluate('window.__c')
        confere('8 dias depois: baixa tudo', c['load'] == 1, c)

        await pg.evaluate("window.dispatchEvent(new CustomEvent('cloud-ready',{detail:{configured:true}}))")
        visivel = await pg.evaluate("getComputedStyle(document.getElementById('cloud-full')).display !== 'none'")
        confere('botão "Baixar tudo de novo" aparece logado', visivel)
        await pg.evaluate("document.getElementById('cloud-full').click()")
        await pg.wait_for_timeout(500)
        c = await pg.evaluate('window.__c')
        confere('botão baixa tudo de novo', c['load'] == 2, c)

        await pg.close()

        # Voltar para a aba com o tempo real ligado: não confere a nuvem de novo antes de 5 min (relógio da página avançado).
        pg = await ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.clock.install()
        await pg.goto(APP)
        agora = await pg.evaluate('Date.now()')
        await pg.evaluate(f"localStorage.setItem('apostas_last_full_sync_v1', '{agora}'); localStorage.setItem('apostas_last_sync_v1', '{agora}')")
        await pg.reload()
        await pg.clock.run_for(800)
        c = await pg.evaluate('window.__c')
        antes = len(c['since'])
        confere('abrindo: só o que mudou, tempo real ligado', antes == 1 and c['watch'] == 1 and c['load'] == 0, c)
        await pg.clock.run_for(60 * 1000)
        await pg.evaluate("window.dispatchEvent(new Event('focus'))")
        await pg.clock.run_for(500)
        c = await pg.evaluate('window.__c')
        confere('foco com tempo real ligado, 1 min depois: não lê', len(c['since']) == antes, c)
        await pg.clock.run_for(5 * 60 * 1000)
        await pg.evaluate("window.dispatchEvent(new Event('focus'))")
        await pg.clock.run_for(500)
        c = await pg.evaluate('window.__c')
        confere('foco 6 min depois: confere o que mudou', len(c['since']) == antes + 1, c)
        await pg.close()

        # Sem lixeira (5/dez/2026). Download completo: a lixeira antiga deste aparelho sai só daqui; ficha marcada como
        # lixeira na nuvem (aparelho com o app antigo) é apagada de vez lá; ficha que estava na nuvem e sumiu (excluída em
        # outro aparelho) sai daqui; ficha que nunca subiu sobe agora; e os registros de exclusão de mais de 30 dias são limpos.
        pg = await abrir(ctx, """() => {
          localStorage.clear();
          const f = (id, o) => Object.assign({ id, date:'2026-12-01', bookie:'Stake', team1:'A', team2:'B', teams:'A x B', market:'', sport:'Futebol',
            kind:'simples', result:'win', stake:10, odd:2, profit:10, createdAt:1, updatedAt:1 }, o || {});
          localStorage.setItem('__remoto', JSON.stringify([f('a'), f('lixo', { deletedAt: 5 })]));
          localStorage.setItem('bets', JSON.stringify([f('a'), f('nunca-subiu'), f('excluida-no-celular'), f('velha', { deletedAt: 5 })]));
          localStorage.setItem('apostas_synced_ids_v1', JSON.stringify(['a', 'excluida-no-celular']));
        }""")
        c = await pg.evaluate('window.__c')
        ids = sorted(await pg.evaluate("JSON.parse(localStorage.getItem('bets')).map(b => b.id)"))
        agora = await pg.evaluate('Date.now()')
        confere('download completo: fica a da nuvem e a que nunca subiu; saem a lixeira e a excluída em outro aparelho', ids == ['a', 'nunca-subiu'], ids)
        confere('ficha marcada como lixeira na nuvem é apagada de vez lá (a lixeira só deste aparelho, não)', c['removidas'] == ['lixo'], c['removidas'])
        confere('a que nunca subiu sobe agora', 'nunca-subiu' in c['salvas'], c['salvas'])
        confere('limpa os registros de exclusão de mais de 30 dias', len(c['limpeza']) == 1 and abs(agora - 30 * DIA - c['limpeza'][0]) < 60000, c['limpeza'])
        sinc = await pg.evaluate("JSON.parse(localStorage.getItem('apostas_synced_ids_v1'))")
        confere('lista do que está na nuvem: a da nuvem e a que subiu', sorted(sinc) == ['a', 'nunca-subiu'], sinc)

        # Excluir com a nuvem ligada: apaga de vez lá (com o registro de exclusão), depois da confirmação.
        await pg.evaluate("location.hash = '#historico'"); await pg.wait_for_timeout(300)
        pg.once('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.click('#ledger [data-del="nunca-subiu"]'); await pg.wait_for_timeout(300)
        c = await pg.evaluate('window.__c')
        confere('excluir manda apagar de vez na nuvem', c['removidas'] == ['lixo', 'nunca-subiu'], c['removidas'])

        # "Só o que mudou" nunca vai mais de 7 dias para trás: aberto há 8 dias sem baixar tudo, ao voltar baixa tudo.
        await pg.evaluate(f"localStorage.setItem('apostas_last_full_sync_v1', String(Date.now() - 8*{DIA}))")
        antes = (await pg.evaluate('window.__c'))['load']
        await pg.evaluate("window.dispatchEvent(new Event('online'))"); await pg.wait_for_timeout(500)
        c = await pg.evaluate('window.__c')
        confere('voltar depois de 8 dias sem download completo: baixa tudo', c['load'] == antes + 1, c)
        await b.close()
    erros = [e for e in errs if 'firebasejs' not in e and 'Firebase' not in e]
    confere('nenhum erro de JavaScript na página', not erros, erros)
    print('\n' + ('TUDO CERTO' if not falhas else f'{len(falhas)} FALHA(S): ' + '; '.join(falhas)))
    sys.exit(1 if falhas else 0)

asyncio.run(main())
