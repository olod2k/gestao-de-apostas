// Chamadas HTTPS que descobrem o endereço do site por um DNS público, e não pelo DNS da operadora.
// Motivo: na rede do Lucas o DNS da operadora não responde para cloudbet.com (dez/2026).
// Só troca a "lista telefônica": a conexão continua HTTPS, com o certificado do site conferido normalmente.
// Usado só no PC (MONITOR_DNS=1), só para a Cloudbet.
import https from 'node:https';
import dns from 'node:dns';

const SERVERS = ['1.1.1.1', '8.8.8.8'];

function viaUdp(host, servers) {
  const r = new dns.Resolver({ timeout: 4000, tries: 2 });
  r.setServers(servers);
  const ask = (fn) => new Promise((ok) => r[fn](host, (e, a) => ok(e ? [] : a)));
  return Promise.all([ask('resolve4'), ask('resolve6')]).then(([a4, a6]) =>
    [...a4.map((address) => ({ address, family: 4 })), ...a6.map((address) => ({ address, family: 6 }))]);
}

// Plano de reserva: DNS por HTTPS da Cloudflare (a operadora não consegue mexer na resposta).
async function viaHttps(host) {
  const out = [];
  for (const [type, family] of [['A', 4], ['AAAA', 6]]) {
    try {
      const res = await fetch(`https://1.1.1.1/dns-query?name=${encodeURIComponent(host)}&type=${type}`,
        { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const j = await res.json();
      for (const a of j.Answer || []) if (a.type === (family === 4 ? 1 : 28)) out.push({ address: a.data, family });
    } catch (e) { /* tenta o próximo */ }
  }
  return out;
}

export async function resolve(host, { servers = SERVERS, udp = viaUdp, doh = viaHttps } = {}) {
  let list = await udp(host, servers);
  if (!list.length) list = await doh(host);
  if (!list.length) throw Object.assign(new Error('DNS público sem resposta'), { code: 'ENOTFOUND' });
  return list;
}

// Função no formato do "lookup" do Node (aceita a forma com all: true, usada quando o Node testa IPv4 e IPv6).
export function makeLookup(opts) {
  const cache = new Map();
  return (host, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    const fam = typeof options === 'number' ? options : (options && options.family) || 0;
    const p = cache.get(host) || resolve(host, opts);
    cache.set(host, p);
    p.then((list) => {
      const pick = fam ? list.filter((x) => x.family === fam) : list;
      if (!pick.length) return cb(Object.assign(new Error('sem endereço'), { code: 'ENOTFOUND' }));
      if (options && options.all) cb(null, pick);
      else cb(null, pick[0].address, pick[0].family);
    }, (e) => { cache.delete(host); cb(e); });
  };
}

// Mesmo formato do fetch (ok, status, json, text), suficiente para o coletor.
export function makeFetch(opts) {
  const agent = new https.Agent({ keepAlive: true, lookup: makeLookup(opts) });
  return (url, init = {}) => new Promise((resolve, reject) => {
    const req = https.request(url, { method: init.method || 'GET', headers: init.headers, agent, signal: init.signal }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          text: async () => text,
          json: async () => JSON.parse(text),
        });
      });
    });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}
