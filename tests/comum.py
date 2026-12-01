"""Partes comuns dos testes: caminho do app, navegador do sistema e conferências simples."""
import os, pathlib

HERE = os.path.dirname(os.path.abspath(__file__))
APP = pathlib.Path(HERE).parent.joinpath('index.html').as_uri()

def chrome():
    """Chrome/Edge do sistema. Dá para forçar outro com a variável CHROME."""
    opts = [os.environ.get('CHROME'), '/usr/bin/google-chrome',
            r'C:\Program Files\Google\Chrome\Application\chrome.exe',
            r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe']
    for c in opts:
        if c and os.path.exists(c):
            return c
    raise SystemExit('Não achei o Chrome nem o Edge. Informe o caminho na variável CHROME.')

def xlsx_js():
    return open(os.path.join(HERE, 'node_modules/xlsx/dist/xlsx.full.min.js'), encoding='utf-8').read()

falhas = []
def confere(nome, ok, detalhe=''):
    print(('OK    ' if ok else 'FALHA ') + nome + (('  -> ' + str(detalhe)) if detalhe and not ok else ''))
    if not ok:
        falhas.append(nome)
